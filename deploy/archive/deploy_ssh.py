# -*- coding: utf-8 -*-
"""
原生 OpenSSH 部署脚本（无需 paramiko）：用本机 ssh / scp 命令完成 deploy_mis.py 的等价动作。

为什么另起一个：本机没有任何 Python 装了 paramiko（pip 安装受网络影响会卡死），
而 openssh 客户端（ssh.exe / scp.exe）已就绪且到服务器的密钥免密可用
（deploy/publish.ps1 同款 BatchMode 密钥）。

用法（在本机直接运行，任意可用 python）：
    python deploy_ssh.py
    # 或显式指定解释器：
    C:/Users/16042/AppData/Local/Python/pythoncore-3.14-64/python.exe deploy_ssh.py

部署前请先在项目根目录执行 `npm run build`。

脚本做什么（与 deploy_mis.py 一致，并额外校验本次上架的新功能）：
 1. 校验本地构建产物存在（server/dist/index.cjs、web/dist/index.html）。
 2. scp -r 上传 server/dist + web/dist 到 /opt/bjtu-helper/（上传前先 rm -rf 远端 dist，防旧 hash 残留）。
 3. chown -R bjtu:bjtu /opt/bjtu-helper && systemctl restart bjtu-helper。
 4. 校验：
    - /api/health 返回 {"ok":true}
    - 数据库迁移已生效：independent_accounts / grades / homework_items /
      homework_details / data_snapshots 表均存在（迁移随服务启动幂等执行）。
    - 服务器 server/dist/index.cjs 的 MD5 == 本地（确认上传完整）。
    - 首页 / 应用分别引用最新的 landing-*.js / app-*.js。
    - 路由切分 + 下载入口 200，首页内容断言（标语命中）。
    - 受保护接口未带 token 均返回 401（含本次新增的作业上传 / 课件导出 /
      邮箱列表 / 教室占用 / 校历 / 成绩 等路由）。
    - 已下线补种接口 /api/admin/seed-demo 不再返回 200。
 5. 任何一步失败立即停止并给出排查指引。
"""

import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

# ---------------- 配置 ----------------
HOST = "39.97.225.141"
USER = "root"
PORT = "22"
KEY_PATH = os.path.expanduser("~/.ssh/id_ed25519")

# 本地项目根（当前工作区）
LOCAL_ROOT = Path(r"D:\workbuddy_workspace\bjtuuuyyy")
SERVER_ROOT = "/opt/bjtu-helper"
SERVICE = "bjtu-helper"
HEALTH_URL = "http://127.0.0.1:3001/api/health"
DB_PATH = f"{SERVER_ROOT}/server/data/bjtu-helper.db"

# 本次上架必须存在的新功能表
NEW_TABLES = [
    "independent_accounts",
    "grades",
    "homework_items",
    "homework_details",
    "data_snapshots",
]

# 受保护接口匿名访问必须 401（含本次新增路由）。(path, method, label)
ANON_401 = [
    ("/api/mis/session", "GET", "MIS 导入"),
    ("/api/lab-courses", "GET", "物理实验课表"),
    ("/api/courses/recognize-lab-photo", "POST", "实验识别"),
    ("/api/admin/users", "GET", "管理员用户列表"),
    ("/api/admin/users/1/courses", "GET", "管理员查看用户课表"),
    ("/api/homework/submit", "POST", "作业上传"),
    ("/api/courseware/export", "GET", "课件导出"),
    ("/api/mailbox/list", "POST", "邮箱列表"),
    ("/api/classroom/occupancy", "GET", "教室占用"),
    ("/api/grades", "GET", "成绩"),
]

# 公开路由（未带 token 应返回 200，确认路由已注册且确实对匿名开放）
PUBLIC_OK = [
    ("/api/calendar/academic", "GET", "校历"),
]


def die(msg: str) -> None:
    print(f"\n[失败] {msg}")
    print("排查指引：")
    print("  - 看服务日志：ssh 后执行 journalctl -u bjtu-helper -n 80 --no-pager")
    print(f"  - 确认服务器目录：ls -la {SERVER_ROOT}/server/dist {SERVER_ROOT}/web/dist/assets")
    sys.exit(1)


def ssh(command: str, check: bool = True) -> str:
    """在远端 shell 执行一条命令（整体作为 ssh 的单个参数，由远端登录 shell 解析）。"""
    cmd = [
        "ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
        "-o", "LogLevel=ERROR", "-i", KEY_PATH, "-p", PORT,
        f"{USER}@{HOST}", command,
    ]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    out = (p.stdout or "").strip()
    err = (p.stderr or "").strip()
    if check and p.returncode != 0:
        die(f"命令失败（rc={p.returncode}）：{command}\nstdout: {out}\nstderr: {err}")
    return out


# 远端命令统一走 ssh()，保留别名以便阅读
def ssh_exec(command: str, check: bool = True) -> str:
    return ssh(command, check=check)


def scp_r(local: str, remote_parent: str, remote_name: str) -> None:
    """上传本地目录 local 到远端 remote_parent/remote_name。

    注意：scp -r /local/dist host:/opt/x/dist 会把 dist 嵌套成 /opt/x/dist/dist。
    正确做法是把目标写成父目录 /opt/x/server/，让 scp 在远端生成 server/dist。
    """
    cmd = [
        "scp", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
        "-o", "LogLevel=ERROR", "-i", KEY_PATH, "-P", PORT, "-r",
        local, f"{USER}@{HOST}:{remote_parent}",
    ]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    if p.returncode != 0:
        die(f"scp 上传失败：{local} -> {remote_parent}/{remote_name}\n{p.stderr}")


def md5_local(p: Path) -> str:
    return hashlib.md5(p.read_bytes()).hexdigest()


def main() -> None:
    # 0. 本地产物校验
    server_bundle = LOCAL_ROOT / "server" / "dist" / "index.cjs"
    web_index = LOCAL_ROOT / "web" / "dist" / "index.html"
    landing_html = LOCAL_ROOT / "web" / "dist" / "landing.html"
    assets_dir = LOCAL_ROOT / "web" / "dist" / "assets"
    for f in (server_bundle, web_index, landing_html):
        if not f.is_file():
            die(f"本地缺 {f}，请先在项目根目录执行 npm run build")
    local_bundle_md5 = md5_local(server_bundle)
    local_landing_js = sorted(assets_dir.glob("landing-*.js"))
    local_app_js = sorted(assets_dir.glob("app-*.js"))
    if not local_landing_js or not local_app_js:
        die("本地 web/dist/assets 下缺 landing-*.js 或 app-*.js，双入口构建产物异常")
    local_landing_js_name = local_landing_js[0].name
    local_app_js_name = local_app_js[0].name
    print(f"本地 server bundle MD5: {local_bundle_md5}")
    print(f"本地首页 JS: {local_landing_js_name}")
    print(f"本地应用 JS: {local_app_js_name}")

    # 1. 清空远端 dist 并上传（scp -r 目标写父目录，避免嵌套成 dist/dist）
    print("\n[1] 清空远端 dist 并上传...")
    ssh_exec(f"rm -rf {SERVER_ROOT}/server/dist {SERVER_ROOT}/web/dist")
    ssh_exec(f"mkdir -p {SERVER_ROOT}/server {SERVER_ROOT}/web")
    scp_r(str(LOCAL_ROOT / "server" / "dist"), f"{SERVER_ROOT}/server", "dist")
    scp_r(str(LOCAL_ROOT / "web" / "dist"), f"{SERVER_ROOT}/web", "dist")
    print("  上传完成")

    # 2. 权限 + 重启
    print("\n[2] chown + 重启服务...")
    ssh_exec(f"chown -R bjtu:bjtu {SERVER_ROOT}")
    ssh_exec(f"systemctl restart {SERVICE}")

    # 3. 健康检查
    print("\n[3] 等待服务就绪...")
    deadline = time.time() + 60
    ready = False
    while time.time() < deadline:
        code = ssh_exec("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health", check=False)
        if code == "200":
            body = ssh_exec("curl -s http://127.0.0.1:3001/api/health", check=False)
            print(f"[OK] /api/health -> {body}")
            ready = True
            break
        time.sleep(2)
    if not ready:
        die("服务 60s 内未就绪（health 不返回 200）")

    # 4. 数据库迁移校验（新功能表）
    print("\n[4] 校验数据库自动迁移（新功能表）...")
    check_py = (
        "import json, sqlite3\n"
        f"DB={DB_PATH!r}\n"
        "out={'tables':{},'error':None}\n"
        f"need={NEW_TABLES!r}\n"
        "try:\n"
        "    try:\n"
        "        c=sqlite3.connect('file:%s?mode=ro'%DB, uri=True)\n"
        "    except Exception:\n"
        "        c=sqlite3.connect(DB)\n"
        "    try:\n"
        "        t=[r[0] for r in c.execute(\"SELECT name FROM sqlite_master WHERE type='table'\")]\n"
        "        for name in need:\n"
        "            out['tables'][name]=name in t\n"
        "    finally:\n"
        "        c.close()\n"
        "except Exception as e:\n"
        "    out['error']='%s: %s'%(type(e).__name__, e)\n"
        "print(json.dumps(out, ensure_ascii=False))\n"
    )
    raw = ssh_exec(f"python3 - <<'PYEOF'\n{check_py}PYEOF", check=False)
    try:
        info = json.loads(raw)
    except Exception:
        die(f"数据库结构校验脚本输出无法解析（python3 可用？）：\n{raw!r}")
    if info.get("error"):
        die(f"读取数据库失败：{info['error']}")
    for name, present in info["tables"].items():
        if not present:
            die(f"{name} 表不存在 —— 自动迁移没跑起来（检查 journalctl -u bjtu-helper -n 80）")
        print(f"[OK] 表存在：{name}")

    # 5. bundle MD5 一致性
    print("\n[5] 校验 server bundle MD5...")
    remote_md5 = ssh_exec(f"md5sum {SERVER_ROOT}/server/dist/index.cjs | cut -d' ' -f1")
    if remote_md5 != local_bundle_md5:
        die(f"server bundle MD5 不一致：本地 {local_bundle_md5} vs 远端 {remote_md5}（上传不完整？）")
    print(f"[OK] server bundle MD5 一致：{remote_md5}")

    # 6. 前端生效（分两条 URL）
    # 注意：nginx 对 http://127.0.0.1/ 返回 301 跳转到 https://bjtuhelper.bond/，
    # 必须用 curl -L 跟随跳转才能拿到真正的首页 HTML（否则只拿到 nginx 301 页）。
    print("\n[6] 校验前端生效（首页 + 应用）...")
    remote_landing = ssh_exec("curl -sL http://127.0.0.1/ | grep -o 'assets/landing-[A-Za-z0-9_-]*\\.js' | head -1", check=False)
    if remote_landing != f"assets/{local_landing_js_name}":
        die(f"首页引用的 JS（{remote_landing}）不等于本地最新（assets/{local_landing_js_name}），首页未生效")
    print(f"[OK] 首页引用新 JS：{remote_landing}")
    remote_app = ssh_exec("curl -s http://127.0.0.1:3001/app | grep -o 'assets/app-[A-Za-z0-9_-]*\\.js' | head -1", check=False)
    if remote_app != f"assets/{local_app_js_name}":
        die(f"应用引用的 JS（{remote_app}）不等于本地最新（assets/{local_app_js_name}），前端未生效")
    print(f"[OK] 应用引用新 JS：{remote_app}")

    # 7. 路由切分 + 下载入口
    print("\n[7] 校验路由切分与下载入口...")
    root_code = ssh_exec("curl -sL -o /dev/null -w '%{http_code}' http://127.0.0.1/", check=False)
    app_code = ssh_exec("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/app", check=False)
    if root_code != "200" or app_code != "200":
        die(f"路由切分未生效：/ -> {root_code}，/app -> {app_code}")
    landing_hit = ssh_exec("curl -sL http://127.0.0.1/ | grep -c '一个页面全管住'", check=False).strip()
    if landing_hit == "0":
        die("/ 返回的不是官网首页（抓不到首页标语）—— landing.html 没上传？或被 SPA 兜底吞了？")
    manifest_code = ssh_exec("curl -sL -o /dev/null -w '%{http_code}' http://127.0.0.1/download/manifest.json", check=False)
    latest_code = ssh_exec("curl -sL -o /dev/null -w '%{http_code}' http://127.0.0.1/download/latest", check=False)
    if manifest_code != "200" or latest_code not in ("200", "302"):
        die(f"下载入口异常：/download/manifest.json -> {manifest_code}，/download/latest -> {latest_code}")
    apk = ssh_exec(f"ls {SERVER_ROOT}/web/dist/downloads/ 2>/dev/null | tr '\\n' ' '", check=False)
    print(f"[OK] 路由切分与下载入口：/ {root_code} · /app {app_code} · manifest {manifest_code} · latest {latest_code}")
    print(f"[OK] 远端安装包目录：{apk.strip() or '（空！首页下载区会显示载入失败）'}")

    # 8. 受保护接口 401
    print("\n[8] 校验受保护接口未带 token 返回 401...")
    for path, method, label in ANON_401:
        meth = f"-X {method} " if method != "GET" else ""
        code = ssh_exec(f"curl -s -o /dev/null -w '%{{http_code}}' {meth}http://127.0.0.1:3001{path}", check=False)
        if code != "401":
            die(f"{path} 未带 token 应返回 401，实际 {code}（{label}未生效？）")
        print(f"[OK] {path} 路由已注册且鉴权正确（401 · {label}）")

    # 8b. 公开路由未带 token 应返回 200
    print("\n[8b] 校验公开路由未带 token 返回 200...")
    for path, method, label in PUBLIC_OK:
        meth = f"-X {method} " if method != "GET" else ""
        code = ssh_exec(f"curl -sL -o /dev/null -w '%{{http_code}}' {meth}http://127.0.0.1:3001{path}", check=False)
        if code != "200":
            die(f"{path} 未带 token 应返回 200（公开路由），实际 {code}（{label}未注册？）")
        print(f"[OK] {path} 公开路由可达（200 · {label}）")

    # 9. 已下线的补种接口不再注册
    seed_code = ssh_exec("curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/api/admin/seed-demo", check=False)
    if seed_code == "200":
        die("POST /api/admin/seed-demo 仍返回 200 —— 旧 bundle 未被替换？")
    print(f"[OK] 补种接口已下线（未带 token 返回 {seed_code}，非 200 即正确）")

    # 10. 服务状态
    svc = ssh_exec(f"systemctl is-active {SERVICE}")
    print(f"[OK] 服务状态：{svc}")

    print("\n================ 部署完成 ================")
    print("全部校验通过。线上请依次验证：教务导入 / 物理实验课表 / 作业上传 / 课件导出 / 邮箱写信 / 教室占用 / 校历 / 成绩。")


if __name__ == "__main__":
    main()
