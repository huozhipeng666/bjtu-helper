# ============================================================
# bjtu-helper 一键发布脚本（Windows 本地运行）
#
# 前置条件：
#   1. Windows 10/11 自带 OpenSSH 客户端（含 scp/ssh），或已安装 Git Bash
#   2. 本地已完成 npm install
#   3. 服务器 22 端口可达；已配置 SSH 密钥免密（未配则每次会提示输入密码）
#
# 免密配置（只做一次）：
#   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ""
#   ssh-copy-id <user>@<server>        # 地址见 deploy/deploy.local.json
#   验证：ssh -o BatchMode=yes <user>@<server> 'echo KEY_OK'
#
# 用法：
#   .\deploy\publish.ps1                  # 构建 + 上传 + 安装 + 启动
#   .\deploy\publish.ps1 -SkipBuild       # 只上传 + 重启（代码没改时）
#   .\deploy\publish.ps1 -Server 1.2.3.4  # 指定服务器（默认读 deploy/deploy.local.json）
#   .\deploy\publish.ps1 -ResetHostKey    # 服务器重装过导致主机密钥变更时先清旧密钥
#
# 评审 D1（2026-10-23）：默认服务器/账号不再硬编码在本脚本里，改读
# deploy/deploy.local.json（已 gitignore）。文件缺失时必须用 -Server 显式指定。
# 主机指纹走 OpenSSH 自带的 known_hosts 交互确认（首次连接输入 yes），
# 不做任何"自动信任"。
#
# ⚠️ 两条与线上现状强相关的约定（2026-10-17 起）：
#   1. **密钥不在 unit 文件里**：systemd 单元用 `EnvironmentFile=-/etc/bjtu-helper.env`，
#      该文件 600 权限、由运维创建一次（VISION_* / SMTP_* / CRED_* 等）。
#      本脚本**不会**覆盖它；但如果换了新机器，需要先手工建好，否则拍照识别会静默失效。
#   2. **产物用「暂存 + 原子切换」而不是直接 scp 覆盖**：
#      `scp -r` 覆盖旧目录会把上一版的 hash 资源一起堆在 assets/ 里（越积越多），
#      而且上传过程中页面会读到半新半旧的文件。现在先传到 .incoming/，
#      再用同文件系统的 mv（rename，毫秒级）切换；启动失败自动回滚上一版。
# ============================================================
param(
    [string]$Server = '',
    [string]$User = '',
    [string]$RemoteDir = '/opt/bjtu-helper',
    [switch]$SkipBuild,
    [switch]$ResetHostKey
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

# 评审 D1：默认值来自 deploy/deploy.local.json（gitignore，不入库）
if (-not $Server -or -not $User) {
    $localCfg = Join-Path $PSScriptRoot 'deploy.local.json'
    if (Test-Path $localCfg) {
        try { $cfg = Get-Content $localCfg -Raw | ConvertFrom-Json } catch { throw ('deploy.local.json 解析失败：' + $_.Exception.Message) }
        if (-not $Server) { $Server = $cfg.host }
        if (-not $User) { $User = $cfg.user }
        if ($cfg.port -and $cfg.port -ne 22) { Write-Host ('    （deploy.local.json 指定端口 ' + $cfg.port + '，OpenSSH 请在 ~/.ssh/config 里为该主机配置 Port）') }
    }
}
if (-not $Server -or -not $User) {
    throw '缺少服务器地址/账号：请创建 deploy/deploy.local.json（模板 deploy.local.example.json），或用 -Server/-User 显式指定。'
}

foreach ($cmd in 'scp', 'ssh') {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw '未找到 scp/ssh 命令，请先安装 OpenSSH 客户端（设置 - 应用 - 可选功能 - OpenSSH 客户端）'
    }
}

# 服务器重装/换机后 SSH 主机密钥会变化，先清掉本地旧记录
if ($ResetHostKey) {
    Write-Host ('==> 清理本地旧主机密钥：ssh-keygen -R ' + $Server)
    ssh-keygen -R $Server
    if ($LASTEXITCODE -ne 0) { throw '清理主机密钥失败' }
    Write-Host '    已清理，下次连接会要求确认新密钥，输入 yes 即可'
}

# ---------- 1. 本地构建 ----------
if (-not $SkipBuild) {
    Write-Host '==> 1/4 本地生产构建'
    Push-Location $Root
    try {
        # 找 npm：PATH 里没有就按常见安装位置兜底。
        # 为什么需要：这台开发机的 PATH 里 `D:\nodejs\` 是个**已失效**的目录
        # （node 实际装在 `D:\应用\nodejs`），于是 `npm.cmd` 会以
        # "无法将 npm.cmd 项识别为..." 直接失败，而错误信息完全指不到真正原因。
        $npmCmd = $null
        foreach ($cand in @('npm.cmd', 'npm')) {
            $c = Get-Command $cand -ErrorAction SilentlyContinue
            if ($c) { $npmCmd = $c.Source; break }
        }
        if (-not $npmCmd) {
            $nodeExe = @(
                "$env:ProgramFiles\nodejs\node.exe",
                "$env:LOCALAPPDATA\Programs\nodejs\node.exe",
                'D:\应用\nodejs\node.exe'
            ) | Where-Object { Test-Path $_ } | Select-Object -First 1
            if ($nodeExe) {
                $nodeDir = Split-Path -Parent $nodeExe
                Write-Host ('    PATH 里没有 npm，改用 ' + $nodeDir)
                $env:PATH = $nodeDir + ';' + $env:PATH
                $npmCmd = Join-Path $nodeDir 'npm.cmd'
            }
        }
        if (-not $npmCmd -or -not (Test-Path $npmCmd)) {
            throw '找不到 npm。请安装 Node.js 18+，或把 node 目录加进 PATH 后重试。'
        }
        & $npmCmd run build
        if ($LASTEXITCODE -ne 0) { throw '本地构建失败，已中止' }
        # 源码映射不发布：server/dist/index.cjs.map 有 7MB，里面是**完整的未压缩源码**
        # （含接口路径、SQL 语句、内部注释）。它本来就不该出生产环境——
        # 虽然 Express 不会主动提供 /opt 下的文件，但一旦哪天有人把 dist 挂进 nginx、
        # 或服务器被拿到文件读取，7MB 的 map 等于把整套服务端逻辑白送。
        # 生产排障靠 journalctl 日志与 sourcemap 本地复现即可，不需要把 map 带上线。
        $mapPath = Join-Path $Root 'server/dist/index.cjs.map'
        if (Test-Path $mapPath) {
            Remove-Item $mapPath -Force
            Write-Host '    已移除 server/dist/index.cjs.map（不随生产发布）'
        }
    }
    finally {
        Pop-Location
    }
} else {
    Write-Host '==> 1/4 跳过构建（-SkipBuild）'
}

$dest = $User + '@' + $Server
$stage = $RemoteDir + '/.incoming'

# ---------- 2. 上传到暂存目录 ----------
Write-Host ('==> 2/4 上传到暂存目录 ' + $dest + ':' + $stage)
Write-Host '    首次连接若提示确认主机指纹，请输入 yes 后回车'

ssh $dest ('mkdir -p ' + $stage + '/server ' + $stage + '/web ' + $RemoteDir + '/deploy' + ' && rm -rf ' + $stage + '/server/dist ' + $stage + '/web/dist')
if ($LASTEXITCODE -ne 0) { throw 'SSH 连接失败（见上方错误），请检查密码/网络' }

scp -q -r ($Root + '/server/dist') ($dest + ':' + $stage + '/server/')
if ($LASTEXITCODE -ne 0) { throw '上传 server/dist 失败，已中止' }
scp -q -r ($Root + '/web/dist') ($dest + ':' + $stage + '/web/')
if ($LASTEXITCODE -ne 0) { throw '上传 web/dist 失败，已中止' }
scp -q ($Root + '/deploy/remote-setup.sh') ($Root + '/deploy/nginx-server.conf') ($Root + '/deploy/nginx-server-http.conf') ($Root + '/deploy/nginx-transition-http.conf') ($Root + '/deploy/issue-cert.sh') ($Root + '/deploy/switch-https.sh') ($Root + '/deploy/bjtu-helper.service') ($dest + ':' + $RemoteDir + '/deploy/')
if ($LASTEXITCODE -ne 0) { throw '上传部署脚本失败，已中止' }

# 校验：产物 MD5 两侧一致才继续（网络截断不报错的情况真实存在）
Write-Host '    校验产物完整性'
$localMd5 = (Get-FileHash ($Root + '/server/dist/index.cjs') -Algorithm MD5).Hash.ToLower()
$remoteMd5 = (ssh $dest ('md5sum ' + $stage + '/server/dist/index.cjs') | ForEach-Object { ($_ -split '\s+')[0] })
if ($LASTEXITCODE -ne 0) { throw '远端 md5sum 执行失败' }
if ($localMd5 -ne $remoteMd5) { throw ('server/dist 校验不一致：本地 ' + $localMd5 + ' / 远端 ' + $remoteMd5) }
Write-Host '    ✓ server/dist MD5 一致'

# ---------- 3. 远端安装 + 原子切换 + 重启（失败自动回滚） ----------
Write-Host '==> 3/4 远端安装配置并切换（失败会自动回滚到上一版）'

$remoteScript = @'
set -u
APP='__APP__'
STAMP=$(date +%Y%m%d-%H%M%S)
cd "$APP" || { echo "!! 应用目录不存在: $APP"; exit 1; }

rollback() {
  echo ""
  echo "!! 启动或健康检查失败，自动回滚到上一版"
  rm -rf server/dist web/dist
  [ -d "server/dist.old-$STAMP" ] && mv "server/dist.old-$STAMP" server/dist
  [ -d "web/dist.old-$STAMP" ] && mv "web/dist.old-$STAMP" web/dist
  chown -R bjtu:bjtu "$APP"
  systemctl restart bjtu-helper
  sleep 3
  echo "回滚后 health: $(curl -s -m 5 http://127.0.0.1:3001/api/health)"
  journalctl -u bjtu-helper -n 20 --no-pager | tail -20
  exit 1
}

echo "    -> 安装 systemd 单元与 nginx 配置（幂等；nginx -t 失败会自动回滚配置）"
bash deploy/remote-setup.sh 2>&1 | sed -e 's/^/       /' || true

if [ ! -d .incoming/server/dist ] || [ ! -d .incoming/web/dist ]; then
  echo "!! 暂存目录缺少产物，中止（线上未做任何改动）"
  exit 1
fi

echo "    -> 原子切换产物"
mv web/dist "web/dist.old-$STAMP" || rollback
mv .incoming/web/dist web/dist || rollback
mv server/dist "server/dist.old-$STAMP" || rollback
mv .incoming/server/dist server/dist || rollback
chown -R bjtu:bjtu "$APP"

echo "    -> 重启服务"
systemctl restart bjtu-helper
sleep 3
systemctl is-active --quiet bjtu-helper || { echo "!! 服务未启动"; journalctl -u bjtu-helper -n 30 --no-pager | tail -30; rollback; }

H=$(curl -s -m 5 http://127.0.0.1:3001/api/health)
echo "    -> health: $H"
case "$H" in
  *'"ok":true'*) echo "    ✓ 健康检查通过" ;;
  *) rollback ;;
esac

echo "    -> 清理更早的回滚目录（保留最近一份）"
ls -d web/dist.old-* 2>/dev/null | sort | head -n -1 | xargs -r rm -rf
ls -d server/dist.old-* 2>/dev/null | sort | head -n -1 | xargs -r rm -rf
rmdir .incoming/server .incoming/web .incoming 2>/dev/null || true
echo "    -> 保留的回滚目录: $(ls -d server/dist.old-* web/dist.old-* 2>/dev/null | sort | tail -2 | tr '\n' ' ')"
'@
$remoteScript = $remoteScript -replace '__APP__', $RemoteDir

# 用 LF 写入临时文件再上传执行：Windows 默认 CRLF 会让远端 bash 报 $'\r': command not found
$tmpSh = Join-Path ([System.IO.Path]::GetTempPath()) ('bjtu-publish-' + [guid]::NewGuid().ToString('N') + '.sh')
[System.IO.File]::WriteAllText($tmpSh, ($remoteScript -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
try {
    $remoteTmp = '/tmp/bjtu-publish-' + [guid]::NewGuid().ToString('N') + '.sh'
    scp -q $tmpSh ($dest + ':' + $remoteTmp)
    if ($LASTEXITCODE -ne 0) { throw '上传发布脚本失败' }
    ssh $dest ('bash ' + $remoteTmp + '; rc=$?; rm -f ' + $remoteTmp + '; exit $rc')
    if ($LASTEXITCODE -ne 0) { throw '远端发布失败（已自动回滚，详见上方输出）' }
}
finally {
    if (Test-Path $tmpSh) { Remove-Item $tmpSh -Force -ErrorAction SilentlyContinue }
}

# ---------- 4. 结果 ----------
Write-Host ''
Write-Host '==> 4/4 部署完成！'
Write-Host ('   http://' + $Server + '/          (301 到 https 域名)')
Write-Host ('   https://bjtuhelper.bond/          (正式入口，443 + HSTS)')
Write-Host ('   http://' + $Server + ':3001/     (直连，需安全组放行 3001)')
Write-Host ''
Write-Host '   确认 443 仍然可达（退出码 0 = 可达）：'
Write-Host ('   ssh ' + $dest + ' "bash /opt/bjtu-helper/deploy/switch-https.sh --check"')
Write-Host '   万一 443 出问题，退回过渡态救急（80 直接承载业务）：'
Write-Host ('   ssh ' + $dest + ' "bash /opt/bjtu-helper/deploy/switch-https.sh --transition"')
Write-Host '   ！退回过渡态后必须同时关掉 CRED_REQUIRE_ENCRYPTED，否则网页端登录全 400：'
Write-Host ('   ssh ' + $dest + ' "sed -i /^CRED_REQUIRE_ENCRYPTED=/d /etc/bjtu-helper.env && systemctl restart bjtu-helper"')
Write-Host ''
Write-Host '   回滚（如需）：'
Write-Host ('   ssh ' + $dest + ' "cd ' + $RemoteDir + ' && mv server/dist server/dist.bad && mv server/dist.old-<STAMP> server/dist && systemctl restart bjtu-helper"')
