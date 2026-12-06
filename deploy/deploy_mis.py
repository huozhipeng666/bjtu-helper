# -*- coding: utf-8 -*-
"""
课表功能部署脚本（轻量部署：不动 vision 配置、不注入测试数据）

适用范围：MIS 一键导入课表 + 物理实验课表导入 + 课程学分。
后续功能迭代只要仍是"改代码、不动依赖/配置"，都可复用本脚本。

用法（Git Bash 或 PowerShell 均可，在本机直接运行）：
    C:/Users/16042/.workbuddy/binaries/python/envs/default/Scripts/python.exe deploy_mis.py

运行时会提示输入服务器 root 密码（getpass 读取，不落盘、不进日志）。

脚本做什么：
1. 校验本地构建产物存在（server/dist/index.cjs、web/dist/index.html），不存在则报错退出
   —— 部署前请先在项目根目录执行 `npm run build`。
2. SFTP 递归上传 server/dist + web/dist 到 /opt/bjtu-helper/，并清理远端"有而本地无"的
   旧文件（含 web/dist/assets/ 内部的历史 hash 残留）。
3. chown -R bjtu:bjtu /opt/bjtu-helper && systemctl restart bjtu-helper
   （后端依赖已打进自包含 bundle，无需在服务器装依赖，重启即可）。
4. 校验：
   - /api/health 返回 {"ok":true}
   - **数据库迁移已生效**：lab_courses 表存在、courses 表有 credits 列
     （迁移是服务启动时自动执行的，必须验证，否则接口会 500）
   - 服务器 server/dist/index.cjs 的 MD5 == 本地（确认上传完整）
   - nginx 首页引用的 JS 文件名 == 本地 web/dist/assets 里的 JS（确认前端是新的）
   - /api/mis/session、/api/lab-courses 未带 token 均返回 401（新路由已注册、鉴权挂载正确）
5. 任何一步失败立即停止并给出排查指引。

说明：此部署只上传代码，不动 /etc/systemd drop-in、不动 nginx conf。
数据库结构由服务启动时自动迁移（幂等），本脚本只负责验证迁移结果。
"""

import hashlib
import io
import json
import posixpath
import stat as stat_module
import sys
import time
from pathlib import Path

import paramiko

# ---------------- 配置 ----------------
# 评审 D1（2026-10-23）：服务器地址 / 账号收敛到 deploy/deploy.local.json（已 gitignore，
# 仓库里不再出现公网 IP 与 root 直登约定）。首次使用：
#   cp deploy/deploy.local.example.json deploy/deploy.local.json  然后填真实值。
# 已知主机指纹（knownHosts）用于 StrictHostKey 校验：首次接入新机器先
#   ssh-keyscan -p <port> <host> >> ~/.ssh/known_hosts
import os


def load_local_config() -> dict:
    path = Path(__file__).with_name("deploy.local.json")
    if not path.is_file():
        print(
            "[失败] 缺少 deploy/deploy.local.json（评审 D1 起服务器地址不入库）。\n"
            "  cp deploy/deploy.local.example.json deploy/deploy.local.json 并填入真实 host/user。"
        )
        sys.exit(1)
    cfg = json.loads(path.read_text(encoding="utf-8"))
    for k in ("host", "user"):
        if not cfg.get(k):
            print(f"[失败] deploy.local.json 缺少 {k}")
            sys.exit(1)
    return cfg


_CFG = load_local_config()
HOST = os.environ.get("DEPLOY_HOST", _CFG["host"])
USER = os.environ.get("DEPLOY_USER", _CFG["user"])
PORT = int(os.environ.get("DEPLOY_PORT", str(int(_CFG.get("port", 22)))))
KNOWN_HOSTS = os.environ.get("DEPLOY_KNOWN_HOSTS", _CFG.get("knownHosts", "~/.ssh/known_hosts"))
# 非 root 部署账号时，特权命令自动加 sudo -n（sudoers 白名单见 example 文件）
IS_ROOT = USER == "root"
SUDO = "" if IS_ROOT else "sudo -n "

# 本地项目（Windows 路径，paramiko sftp.put 只认这种）
LOCAL_ROOT = Path(r"D:\workbuddy_workspace\bjtuuuyyy")
SERVER_ROOT = "/opt/bjtu-helper"

# 上传的目录（本地相对路径 -> 远端绝对路径）
UPLOAD_DIRS = [
    (LOCAL_ROOT / "server" / "dist", f"{SERVER_ROOT}/server/dist"),
    (LOCAL_ROOT / "web" / "dist", f"{SERVER_ROOT}/web/dist"),
]

SERVICE = "bjtu-helper"
HEALTH_URL = "http://127.0.0.1:3001/api/health"

# 前端生效检查走本机 HTTPS：2026-10-20 起 80 端口只做 301 跳转（switch-https.sh），
# 再 curl http://127.0.0.1/ 抓到的永远是 301 页面，会误报"前端未生效"。
#
# ⚠️ 不能直接 `curl -sk https://127.0.0.1/`：nginx 按 SNI 选证书，IP 访问没有 SNI
# 会在 TLS 握手阶段失败（`%{http_code}` 为 000），于是首页 JS 断言拿到空串而误报
# 「首页未生效」（2026-12-02 实际踩到，产物其实已经传对了）。
# 解法：用 --resolve 把域名解析到本机，既带上 SNI、又不依赖公网 DNS。
SITE_HOST = os.environ.get("DEPLOY_SITE_HOST", _CFG.get("siteHost", "bjtuhelper.bond"))
SITE_URL = f"https://{SITE_HOST}"
SITE_CURL = f"curl -sk --resolve {SITE_HOST}:443:127.0.0.1"

# 数据库路径：systemd 未设 DATA_DIR，故为 WorkingDirectory(/opt/bjtu-helper) + server/data
DB_PATH = f"{SERVER_ROOT}/server/data/bjtu-helper.db"

# 远端执行的迁移校验脚本（上传为临时文件再跑，避免三层引号转义出错）
SCHEMA_CHECK_PY = r'''
import json, sqlite3
DB = "__DB_PATH__"
out = {"labTable": False, "creditsCol": False, "courseCols": [], "error": None}
try:
    # 优先只读连接，避免与服务进程的写锁冲突
    try:
        c = sqlite3.connect("file:%s?mode=ro" % DB, uri=True)
    except Exception:
        c = sqlite3.connect(DB)
    try:
        t = c.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='lab_courses'"
        ).fetchall()
        out["labTable"] = len(t) == 1
        cols = [r[1] for r in c.execute("PRAGMA table_info(courses)")]
        out["courseCols"] = cols
        out["creditsCol"] = "credits" in cols
    finally:
        c.close()
except Exception as e:
    out["error"] = "%s: %s" % (type(e).__name__, e)
print(json.dumps(out, ensure_ascii=False))
'''


def die(msg: str) -> None:
    print(f"\n[失败] {msg}")
    print("排查指引：")
    print("  - 看服务日志：ssh 后执行 journalctl -u bjtu-helper -n 80 --no-pager")
    print("  - 确认服务器目录：ls -la /opt/bjtu-helper/server/dist /opt/bjtu-helper/web/dist/assets")
    sys.exit(1)


def md5_local(p: Path) -> str:
    return hashlib.md5(p.read_bytes()).hexdigest()


def ssh_connect() -> paramiko.SSHClient:
    import getpass

    client = paramiko.SSHClient()
    # 评审 D1（2026-10-23）：AutoAddPolicy 换成系统 known_hosts 严格校验 ——
    # 发布链路是"能把任意代码写上生产"的最高权限通道，不校验主机指纹意味着
    # 一次 DNS/ARP 劫持就能把产物送进攻击者机器（还会把 root 密码一起送出去）。
    # 首次接入新机器先：ssh-keyscan -p <port> <host> >> <knownHosts>
    host_keys_path = Path(KNOWN_HOSTS).expanduser()
    if host_keys_path.is_file():
        client.load_system_host_keys(str(host_keys_path))
    else:
        print(f"[失败] 已知主机文件不存在：{host_keys_path}\n"
              f"  先执行：ssh-keyscan -p {PORT} {HOST} >> {host_keys_path}")
        sys.exit(1)
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    print(f"连接 {USER}@{HOST} ...")
    # 优先 SSH 密钥认证（~/.ssh/id_ed25519 等，paramiko 自动尝试）；失败再回退密码输入，
    # 这样配好免密的机器可以无人值守部署，没配密钥的机器行为不变。
    try:
        client.connect(HOST, port=PORT, username=USER, timeout=20)
        print("[OK] 已连接（SSH 密钥认证，主机指纹已通过 known_hosts 校验）")
        return client
    except paramiko.AuthenticationException:
        print("密钥认证未通过，回退到密码登录 ...")
    except paramiko.SSHException as e:
        # 认证之外、还没建立起传输的连接类错误不该被吞掉换成密码重试
        if "No existing session" not in str(e) and "not open" not in str(e):
            print(f"[失败] SSH 连接失败：{e}\n"
                  f"  若服务器重装过：ssh-keygen -R [{HOST}]:{PORT} 后重新 keyscan")
            sys.exit(1)
    password = getpass.getpass(f"服务器 {USER} 密码: ")
    try:
        client.connect(HOST, port=PORT, username=USER, password=password, timeout=20)
    except paramiko.SSHException as e:
        print(f"[失败] SSH 连接失败（主机指纹不匹配也会走到这里）：{e}\n"
              f"  若服务器重装过：ssh-keygen -R [{HOST}]:{PORT} 后重新 keyscan")
        sys.exit(1)
    print("[OK] 已连接（主机指纹已通过 known_hosts 校验）")
    return client


def run(client: paramiko.SSHClient, cmd: str, check: bool = True) -> str:
    stdin, stdout, stderr = client.exec_command(cmd, timeout=60)
    out = stdout.read().decode("utf-8", "replace").strip()
    err = stderr.read().decode("utf-8", "replace").strip()
    code = stdout.channel.recv_exit_status()
    if check and code != 0:
        die(f"命令失败（exit {code}）：{cmd}\nstdout: {out}\nstderr: {err}")
    return out


def sftp_rmtree(sftp: paramiko.SFTPClient, remote_dir: str) -> None:
    """递归删除远端目录（部署前清空 dist，防旧 hash 残留）。"""
    try:
        for entry in sftp.listdir_attr(remote_dir):
            path = posixpath.join(remote_dir, entry.filename)
            if stat_module.S_ISDIR(entry.st_mode):
                sftp_rmtree(sftp, path)
            else:
                sftp.remove(path)
        sftp.rmdir(remote_dir)
    except FileNotFoundError:
        pass


def upload_and_clean(sftp: paramiko.SFTPClient, client: paramiko.SSHClient, local: Path, remote: str) -> int:
    """递归上传 + 递归清理远端多余文件。返回上传文件数。"""
    count = 0
    # 本地相对路径集合
    local_rel = set()
    for root, _dirs, files in local.walk():
        rel = root.relative_to(local).as_posix()
        rdir = remote if rel == "." else posixpath.join(remote, rel)
        run(client, f"mkdir -p '{rdir}'")
        for f in files:
            lf = root / f
            rf = posixpath.join(rdir, f)
            sftp.put(str(lf), rf)
            local_rel.add((rel, f))
            count += 1

    # 递归清理：远端有而本地无
    def clean_dir(rdir: str, rel: str) -> None:
        for entry in sftp.listdir_attr(rdir):
            epath = posixpath.join(rdir, entry.filename)
            if stat_module.S_ISDIR(entry.st_mode):
                sub_rel = entry.filename if rel == "." else posixpath.join(rel, entry.filename)
                clean_dir(epath, sub_rel)
                # 目录空了就删掉（可选，保守起见不删目录）
            else:
                if (rel, entry.filename) not in local_rel:
                    sftp.remove(epath)
                    print(f"  清理残留: {epath}")

    clean_dir(remote, ".")
    return count


def check_schema(sftp: paramiko.SFTPClient, client: paramiko.SSHClient) -> None:
    """
    验证数据库自动迁移结果。

    为什么必须验证：建表/加列是服务启动时幂等执行的，万一服务启动到一半失败、
    或 DB 文件权限不对，接口会直接 500，而这种错误在页面上只表现为"加载失败"，
    很难定位。这里早一步把问题钉死在部署阶段。
    """
    # 先确认数据库文件存在且非空：
    # sqlite3.connect 对不存在的路径会"新建空库"，路径写错就会被误判成"迁移没跑"，
    # 更糟的是服务下次重启会用一个全新的空库（表现为数据全丢）。所以先挡一道。
    try:
        st = sftp.stat(DB_PATH)
    except FileNotFoundError:
        die(f"数据库文件不存在：{DB_PATH}\n"
            "  确认服务曾成功启动过，或检查路径配置（systemd 里的 DATA_DIR / WorkingDirectory）")
    if st.st_size == 0:
        die(f"数据库文件为空（0 字节）：{DB_PATH}\n  不要继续，先查 journalctl -u bjtu-helper -n 80")

    remote_py = "/tmp/bjtu_schema_check.py"
    sftp.putfo(io.BytesIO(SCHEMA_CHECK_PY.replace("__DB_PATH__", DB_PATH).encode("utf-8")), remote_py)
    raw = run(client, f"python3 {remote_py}", check=False)
    run(client, f"rm -f {remote_py}", check=False)

    try:
        info = json.loads(raw)
    except Exception:
        die(f"数据库结构校验脚本输出无法解析（python3 可用？）：\n{raw!r}\n"
            f"可手动检查：sqlite3 {DB_PATH} \".schema lab_courses\"")

    if info.get("error"):
        die(f"读取数据库失败：{info['error']}\n确认路径正确且文件存在：ls -la {DB_PATH}")

    if not info.get("labTable"):
        die(
            "lab_courses 表不存在 —— 自动迁移没跑起来。\n"
            f"  检查：ls -la {DB_PATH}*（含 -wal/-shm 是否可写、属主是否为 bjtu）\n"
            "  日志：journalctl -u bjtu-helper -n 80 --no-pager"
        )
    if not info.get("creditsCol"):
        die(
            f"courses 表缺 credits 列 —— 自动迁移没跑起来。现有列：{info.get('courseCols')}\n"
            "  日志：journalctl -u bjtu-helper -n 80 --no-pager"
        )
    print(f"[OK] 数据库迁移已生效：lab_courses 表存在、courses.credits 列存在"
          f"（courses 共 {len(info.get('courseCols', []))} 列）")


def check_anon_401(client: paramiko.SSHClient, path: str, label: str, method: str = "GET") -> None:
    """
    未带 token 访问受保护接口应返回 401：同时验证「路由已注册」和「鉴权已挂载」。

    method 默认 GET；对 POST-only 路由（如识别提交）必须传 method="POST"，
    否则 GET 会命中 express 的 404（无对应 GET 处理器）而被误判为路由未注册。
    """
    meth = f"-X {method} " if method != "GET" else ""
    code = run(
        client,
        f"curl -s -o /dev/null -w '%{{http_code}}' {meth}http://127.0.0.1:3001{path}",
        check=False,
    )
    if code != "401":
        die(f"{path} 未带 token 应返回 401，实际 {code}（{label}未生效？）")
    print(f"[OK] {path} 路由已注册且鉴权正确（401）")


def wait_health(client: paramiko.SSHClient, timeout_s: int = 60) -> None:
    print("等待服务就绪 ...")
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        out = run(client, f"curl -s -o /dev/null -w '%{{http_code}}' {HEALTH_URL}", check=False)
        if out == "200":
            body = run(client, f"curl -s {HEALTH_URL}", check=False)
            print(f"[OK] /api/health -> {body}")
            return
        time.sleep(2)
    die(f"服务 {timeout_s}s 内未就绪（health 不返回 200），请查 journalctl -u {SERVICE} -n 80")


def main() -> None:
    # 0. 本地产物校验
    server_bundle = LOCAL_ROOT / "server" / "dist" / "index.cjs"
    web_index = LOCAL_ROOT / "web" / "dist" / "index.html"
    if not server_bundle.is_file():
        die(f"本地缺 {server_bundle}，请先在项目根目录执行 npm run build")
    if not web_index.is_file():
        die(f"本地缺 {web_index}，请先在项目根目录执行 npm run build")
    local_bundle_md5 = md5_local(server_bundle)
    # 前端是**双入口**（2026-10-05 路由切分）：首页 landing.html + 应用 index.html，
    # 各自的 JS 分别叫 landing-*.js 与 app-*.js。**不再有 index-*.js** ——
    # 老脚本按 index-*.js 找产物会直接判"构建产物异常"而中止，这是切分后必须同步改的点。
    assets_dir = LOCAL_ROOT / "web" / "dist" / "assets"
    landing_html = LOCAL_ROOT / "web" / "dist" / "landing.html"
    local_landing_js = sorted(assets_dir.glob("landing-*.js"))
    local_app_js = sorted(assets_dir.glob("app-*.js"))
    if not landing_html.is_file():
        die("本地缺 web/dist/landing.html —— 首页入口没构建出来（vite 多入口配置丢了吗？）")
    if not local_landing_js or not local_app_js:
        die("本地 web/dist/assets 下缺 landing-*.js 或 app-*.js，双入口构建产物异常")
    local_js_name = local_app_js[0].name
    local_landing_js_name = local_landing_js[0].name
    print(f"本地 server bundle MD5: {local_bundle_md5}")
    print(f"本地首页 JS: {local_landing_js_name}")
    print(f"本地应用 JS: {local_js_name}")

    client = ssh_connect()
    sftp = client.open_sftp()

    try:
        # 1. 清空远端 dist 并上传
        for local_dir, remote_dir in UPLOAD_DIRS:
            print(f"清空远端 {remote_dir} ...")
            sftp_rmtree(sftp, remote_dir)
            print(f"上传 {local_dir} -> {remote_dir} ...")
            n = upload_and_clean(sftp, client, local_dir, remote_dir)
            print(f"  上传 {n} 个文件")

        # 2. 权限 + 重启（非 root 部署账号走 sudo -n，白名单见 deploy.local.example.json）
        print("chown + 重启服务 ...")
        run(client, f"{SUDO}chown -R bjtu:bjtu {SERVER_ROOT}")
        run(client, f"{SUDO}systemctl restart {SERVICE}")

        # 3. 健康检查
        wait_health(client)

        # 4. 校验
        check_schema(sftp, client)

        remote_md5 = run(client, f"md5sum {SERVER_ROOT}/server/dist/index.cjs | cut -d' ' -f1")
        if remote_md5 != local_bundle_md5:
            die(f"server bundle MD5 不一致：本地 {local_bundle_md5} vs 远端 {remote_md5}（上传不完整？）")
        print(f"[OK] server bundle MD5 一致：{remote_md5}")

        # ⚠️ 前端生效核对必须**分两条 URL**：`/` 是官网首页（引 landing-*.js），
        #   `/app` 才是应用本体（引 app-*.js）。只抓 `/` 里的 index-*.js 会永远抓不到，
        #   从而把"其实部署成功了"误判成"前端没生效"。
        #
        # ⚠️ 匹配必须带 `assets/` 前缀：首页 <head> 里还有一个 `/landing-redirect.js`
        #   （入口分流脚本），用 `landing-[^"]*\.js` 会先匹配到它，
        #   于是拿 landing-redirect.js 去比对构建产物名 → 每次部署都误报"首页未生效"。
        #   加上 assets/ 前缀才能锚定真正的构建产物。
        remote_landing_js = run(
            client,
            f"{SITE_CURL} {SITE_URL}/ | grep -o 'assets/landing-[A-Za-z0-9_-]*\\.js' | head -1",
            check=False,
        )
        if remote_landing_js != f"assets/{local_landing_js_name}":
            die(f"首页引用的 JS（{remote_landing_js}）不等于本地最新（assets/{local_landing_js_name}），首页未生效")
        print(f"[OK] 首页引用新 JS：{remote_landing_js}")

        remote_js = run(
            client,
            f"{SITE_CURL} {SITE_URL}/app | grep -o 'assets/app-[A-Za-z0-9_-]*\\.js' | head -1",
            check=False,
        )
        if remote_js != f"assets/{local_js_name}":
            die(f"应用引用的 JS（{remote_js}）不等于本地最新（assets/{local_js_name}），前端未生效")
        print(f"[OK] 应用引用新 JS：{remote_js}")

        # 路由切分 + 下载入口（2026-10-05 新增，都是上线必查项）
        root_code = run(client, f"{SITE_CURL} -o /dev/null -w '%{{http_code}}' {SITE_URL}/", check=False)
        app_code = run(client, f"{SITE_CURL} -o /dev/null -w '%{{http_code}}' {SITE_URL}/app", check=False)
        if root_code != "200" or app_code != "200":
            die(f"路由切分未生效：/ -> {root_code}，/app -> {app_code}")
        # 只有 200 还不够：landing.html 缺失时服务端会回退成应用外壳，同样是 200。
        # 用首页标语做一次内容断言，才能抓住这种"静默降级"。
        landing_hit = run(client, f"{SITE_CURL} {SITE_URL}/ | grep -c '一个页面全管住'", check=False)
        if landing_hit.strip() == "0":
            die("/ 返回的不是官网首页（抓不到首页标语）—— landing.html 没上传？或被 SPA 兜底吞了？")
        manifest_code = run(client, f"{SITE_CURL} -o /dev/null -w '%{{http_code}}' {SITE_URL}/download/manifest.json", check=False)
        latest_code = run(client, f"{SITE_CURL} -o /dev/null -w '%{{http_code}}' {SITE_URL}/download/latest", check=False)
        if manifest_code != "200" or latest_code not in ("200", "302"):
            die(f"下载入口异常：/download/manifest.json -> {manifest_code}，/download/latest -> {latest_code}")
        apk_in_dist = run(client, f"ls {SERVER_ROOT}/web/dist/downloads/ 2>/dev/null | tr '\\n' ' '", check=False)
        print(f"[OK] 路由切分与下载入口：/ {root_code} · /app {app_code} · manifest {manifest_code} · latest {latest_code}")
        print(f"[OK] 远端安装包目录：{apk_in_dist.strip() or '（空！首页下载区会显示载入失败）'}")

        remote_assets = run(client, f"ls {SERVER_ROOT}/web/dist/assets/")
        print(f"[OK] 远端 assets：{remote_assets.replace(chr(10), ', ')}")

        check_anon_401(client, "/api/mis/session", "MIS 导入")
        check_anon_401(client, "/api/lab-courses", "物理实验课表")
        check_anon_401(client, "/api/courses/recognize-lab-photo", "实验识别", method="POST")
        # 2026-09-05：新增管理员课表接口；同时确认已下线的补种接口不再注册（应 401/404 而非 200）
        check_anon_401(client, "/api/admin/users", "管理员用户列表")
        check_anon_401(client, "/api/admin/users/1/courses", "管理员查看用户课表")
        seed_code = run(
            client,
            "curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/api/admin/seed-demo",
            check=False,
        )
        if seed_code == "200":
            die("POST /api/admin/seed-demo 仍返回 200 —— 旧 bundle 未被替换？")
        print(f"[OK] 补种接口已下线（未带 token 返回 {seed_code}，非 200 即正确）")

        svc = run(client, f"systemctl is-active {SERVICE}")
        print(f"[OK] 服务状态：{svc}")

        print("\n================ 部署完成 ================")
        print("全部校验通过。接下来请按顺序做线上验证：")
        print()
        print("【A】教务导入课表（入口已从设置页移到课表页）")
        print("  1. 打开站点 → 课表页 → 底部「教务导入」按钮")
        print("  2. 输入学号 / 密码 / 图中算术验证码（如 3+4 填 7）")
        print("  3. 预览表核对：姓名、课程数、周次/单双周/地点，以及**学分列是否有值**")
        print("     - 整列为空 = 该校教务课表格子不含学分，属预期，可手动补填")
        print("     - 个别为空 = 把该课程格的 HTML 结构发给 AI，扩展提取正则")
        print("  4. 确认后整表覆盖导入 → 周视图课程块上应出现「X学分」徽标")
        print()
        print("【B】物理实验课表（截图识别 + 两周制）")
        print("  1. 课表页顶部切到「物理实验」→ 「拍照导入实验课表」")
        print("  2. 上传实验选课表截图 → 核对预览表与截图**是否逐行对应**")
        print("     重点看：实验名有无截断、日期年份对不对、时段号有无串行")
        print("  3. 确认导入 → 列表里每条实验应出现两次，第二次带橙色「第2周」角标、日期 +7 天")
        print("  4. 有偏差就把截图 + 识别结果发给 AI，校准识别提示词/解析规则")
        print()
        print("  注：仅支持本科（AA）教务课表；研究生请用拍照/CSV 导入")
        print("  排查日志：journalctl -u bjtu-helper -n 80 --no-pager")
    finally:
        sftp.close()
        client.close()


if __name__ == "__main__":
    main()
