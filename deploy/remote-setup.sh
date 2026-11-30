#!/usr/bin/env bash
# ============================================================
# bjtu-helper 服务器端一次性初始化脚本（幂等，可重复执行）
# 适用系统：Alibaba Cloud Linux 3 / RHEL 系（dnf/yum）
# 用法：由 deploy/publish.ps1 上传代码后自动调用：
#   bash /opt/bjtu-helper/deploy/remote-setup.sh
# 手动单独执行时请以 root 运行。
# ============================================================
set -euo pipefail

APP_DIR="${1:-/opt/bjtu-helper}"
SERVICE_NAME=bjtu-helper
NODE_MAJOR=22
# 兜底版本（自动获取失败时使用；nodejs.org 上确认存在）
NODE_FALLBACK="v22.23.2"

# ---------- Node.js（官方二进制包，自动取最新 v22.x） ----------
install_node() {
  local ver=""
  echo "    从 nodejs.org 获取最新 v${NODE_MAJOR}.x 版本 ..."
  ver=$(curl -fsSL --connect-timeout 10 https://nodejs.org/dist/index.json 2>/dev/null \
    | grep -o "\"v${NODE_MAJOR}\.[0-9][0-9]*\.[0-9][0-9]*\"" | head -1 | tr -d '"' || true)
  if [ -z "$ver" ]; then
    ver="$NODE_FALLBACK"
    echo "    版本列表获取失败，使用兜底版本 ${ver}"
  fi
  echo "    下载 node-${ver}-linux-x64.tar.xz ..."
  if ! curl -fSL --connect-timeout 15 "https://nodejs.org/dist/${ver}/node-${ver}-linux-x64.tar.xz" -o /tmp/node.tar.xz; then
    echo "    下载失败，3 秒后重试一次 ..."
    sleep 3
    curl -fSL --connect-timeout 15 "https://nodejs.org/dist/${ver}/node-${ver}-linux-x64.tar.xz" -o /tmp/node.tar.xz
  fi
  tar -xJf /tmp/node.tar.xz -C /opt
  ln -sf "/opt/node-${ver}-linux-x64/bin/node" /usr/local/bin/node
  ln -sf "/opt/node-${ver}-linux-x64/bin/npm" /usr/local/bin/npm
  ln -sf "/opt/node-${ver}-linux-x64/bin/npx" /usr/local/bin/npx
  rm -f /tmp/node.tar.xz
}

echo "==> 1/6 检查 Node.js（需 >= ${NODE_MAJOR}，内置 node:sqlite）"
CUR_MAJOR=0
if command -v node >/dev/null 2>&1; then
  CUR_MAJOR=$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)
fi
if [ "$CUR_MAJOR" -ge "$NODE_MAJOR" ]; then
  echo "    已存在 node $(node -v)，跳过安装"
else
  echo "    未检测到可用的 node${NODE_MAJOR}+，开始安装 ..."
  install_node
fi
# 确保 /usr/bin/node 存在（systemd 单元用绝对路径）
if [ ! -e /usr/bin/node ] && [ -e /usr/local/bin/node ]; then
  ln -sf /usr/local/bin/node /usr/bin/node
fi
echo "    node $(node -v) / npm $(npm -v)"

# ---------- 用户与目录 ----------
echo "==> 2/6 创建运行用户 bjtu 与目录 $APP_DIR"
id -u bjtu &>/dev/null || useradd -r -s /usr/sbin/nologin bjtu
mkdir -p "$APP_DIR"
chown -R bjtu:bjtu "$APP_DIR"

# ---------- systemd 服务 ----------
echo "==> 3/6 安装 systemd 服务（$SERVICE_NAME）"
if [ -f "$APP_DIR/deploy/bjtu-helper.service" ]; then
  cp "$APP_DIR/deploy/bjtu-helper.service" /etc/systemd/system/
  # 用实际 node 路径替换 ExecStart（兼容 /usr/bin 与 /usr/local/bin）
  NODE_BIN=$(command -v node)
  sed -i "s|ExecStart=.*|ExecStart=${NODE_BIN} server/dist/index.cjs|" /etc/systemd/system/${SERVICE_NAME}.service
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
  echo "    已安装并启用 $SERVICE_NAME（ExecStart=${NODE_BIN}）"
else
  echo "    警告：未找到 $APP_DIR/deploy/bjtu-helper.service，跳过（上传完整 deploy/ 目录后重跑即可）"
fi

# ---------- nginx ----------
echo "==> 4/6 安装并配置 nginx（反代到 127.0.0.1:3001）"
if ! command -v nginx >/dev/null 2>&1; then
  dnf install -y nginx
fi

NGINX_CONF=/etc/nginx/conf.d/bjtu-helper.conf
NGINX_STATE="未配置"

# 挑配置文件：有证书就上 HTTPS，没有就先退回 HTTP 版。
# 不能无条件用 nginx-server.conf —— 它写死了证书路径，签发前那些文件不存在，
# nginx -t 必然失败，而文件已经落进 conf.d 了，下次重启 nginx 直接起不来 = 全站断。
#
# 域名优先取 APP_DOMAIN 环境变量；没设就扫 /etc/letsencrypt/live/ 下的证书目录名。
# 一台机器上有多张证书时脚本没法猜哪张是给这个站的，会取第一张并把选择打印出来，
# 猜错了就用 APP_DOMAIN=真实域名 重跑本脚本纠正。
DOM="${APP_DOMAIN:-}"
CERT=""
if [ -n "$DOM" ]; then
  if [ -f "/etc/letsencrypt/live/${DOM}/fullchain.pem" ]; then
    CERT="/etc/letsencrypt/live/${DOM}/fullchain.pem"
  else
    echo "    ⚠ APP_DOMAIN=${DOM} 但找不到对应证书，本次按 HTTP 部署"
    DOM=""
  fi
else
  for c in /etc/letsencrypt/live/*/fullchain.pem; do
    [ -f "$c" ] || continue   # 没有匹配时 glob 会原样保留，这里挡掉
    CERT="$c"
    DOM=$(basename "$(dirname "$c")")
    break
  done
fi

render_conf() {
  local src="$1" tmp="$2"
  if [ -n "$DOM" ]; then
    sed "s|your-domain.com|${DOM}|g" "$src" > "$tmp"
  else
    cp "$src" "$tmp"
  fi
}

# 换配置：先备份，nginx -t 通过才保留；不通过就回滚，绝不让坏配置留在 conf.d 里。
# 原来这里是「cp 进去 → nginx -t ... || true」，失败被 || true 吞掉，坏配置就留在
# conf.d 里了：当次 reload 不生效还算小事，下次 nginx/机器重启会直接起不来 = 全站宕。
install_nginx_conf() {
  local src="$1" bak="" tmp err=""
  tmp=$(mktemp /tmp/bjtu-nginx-XXXXXX.conf)
  render_conf "$src" "$tmp"
  if [ -f "$NGINX_CONF" ]; then
    bak="${NGINX_CONF}.bak"
    cp "$NGINX_CONF" "$bak"
  fi
  cp "$tmp" "$NGINX_CONF"
  rm -f "$tmp"
  if err=$(nginx -t 2>&1); then
    if [ -n "$bak" ]; then rm -f "$bak"; fi
    return 0
  fi
  echo "    ✗ nginx -t 失败，已回滚到上一份配置。报错："
  echo "$err" | sed 's/^/      /'
  # RHEL 系的 nginx.conf 自带一个 `listen 80 default_server` 的 server 块，
  # 和我们 conf.d 里的 default_server 撞车是这套配置最常见的失败原因。
  if printf '%s' "$err" | grep -q "duplicate default server"; then
    echo "      → 冲突来自 /etc/nginx/nginx.conf 里自带的默认 server 块，"
    echo "        把那个 server { listen 80 default_server; ... } 整段注释掉再重跑本脚本。"
  fi
  if [ -n "$bak" ]; then
    cp "$bak" "$NGINX_CONF"
  else
    rm -f "$NGINX_CONF"
  fi
  return 1
}

# 443 到底通不通？
# 「有证书」≠「公网能用 https」。2026-10-20 首次上线时就栽在这里：证书签好了、
# nginx 也配了 443，但阿里云安全组没放行 443，于是 80 的 301 把所有人送进一个
# 连不上的 https，整站打不开。安全组是云平台的一层，firewalld 放行了不代表它能通。
#
# 探测方式：本机是单栈 ECS，访问自己的公网 IP 同样要过安全组，所以
# 「curl 自己的公网 IP:443」能真实反映公网可达性。
public_ip() {
  local ip=""
  ip=$(curl -s -m 5 http://100.100.100.200/latest/meta-data/eipv4 2>/dev/null || true)
  [ -z "$ip" ] && ip=$(curl -s -m 5 https://api.ipify.org 2>/dev/null || true)
  printf '%s' "$ip"
}

port_443_open() {
  local ip="$1"
  [ -z "$ip" ] && return 2
  timeout 8 bash -c "cat < /dev/null > /dev/tcp/${ip}/443" 2>/dev/null
}

if [ -n "$CERT" ]; then
  PUB_IP=$(public_ip)
  if port_443_open "$PUB_IP"; then
    HTTPS_OK=1
  else
    HTTPS_OK=0
  fi

  if [ "$HTTPS_OK" = "1" ]; then
    echo "    检测到证书 ${DOM}（${CERT}），443 公网可达 → 配置严格 HTTPS"
    echo "    域名不对的话用 APP_DOMAIN=真实域名 重跑本脚本"
    CONF_SRC="$APP_DIR/deploy/nginx-server.conf"
    NGINX_STATE_OK="HTTPS（443 + 80 跳转）→ 3001，域名 ${DOM}"
    NGINX_STATE_MSG="nginx 已配置（443 HTTPS + 80 跳转 → 3001）"
  else
    echo "    ⚠ 检测到证书 ${DOM}，但 443 从公网不可达（${PUB_IP:-未知公网 IP}:443）"
    echo "      → 退回过渡态：80 继续承载业务，443 保持监听但不强制跳转"
    echo "      原因通常是阿里云「安全组」没放行 443 入方向 —— 它独立于 firewalld，"
    echo "      本脚本改不了。放行后重跑本脚本会自动切到严格 HTTPS。"
    CONF_SRC="$APP_DIR/deploy/nginx-transition-http.conf"
    NGINX_STATE_OK="过渡态（80 承载业务 + 443 待放行）→ 3001，域名 ${DOM}"
    NGINX_STATE_MSG="nginx 已配置（80 承载业务，443 待安全组放行）"
  fi

  if [ ! -f "$CONF_SRC" ]; then
    echo "    ⚠ 缺少 $CONF_SRC，回退到 HTTP 兜底配置"
    CONF_SRC="$APP_DIR/deploy/nginx-server-http.conf"
  fi

  if install_nginx_conf "$CONF_SRC"; then
    systemctl enable --now nginx >/dev/null 2>&1 || true
    systemctl reload nginx >/dev/null 2>&1 || true
    NGINX_STATE="$NGINX_STATE_OK"
    echo "    $NGINX_STATE_MSG"
    if [ "$HTTPS_OK" != "1" ]; then
      echo "    ⚠ 公网仍只有 http 可用：学号/教务密码当前是明文过公网的。"
      echo "      放行安全组 443 后重跑本脚本即可切严格 HTTPS，再开 CRED_REQUIRE_ENCRYPTED=1。"
    fi
  else
    NGINX_STATE="✗ HTTPS 配置未生效，已回滚（见上方 nginx -t 报错）"
  fi
elif [ -f "$APP_DIR/deploy/nginx-server-http.conf" ]; then
  echo "    ⚠ 未找到 /etc/letsencrypt 证书，先按 HTTP 部署"
  if install_nginx_conf "$APP_DIR/deploy/nginx-server-http.conf"; then
    systemctl enable --now nginx >/dev/null 2>&1 || true
    systemctl reload nginx >/dev/null 2>&1 || true
    NGINX_STATE="⚠ HTTP 明文（80 → 3001），证书未签发"
    echo "    nginx 已配置（监听 80 → 3001）"
    echo "    ⚠ 明文 HTTP：学号/教务密码在公网上是裸传的。尽快签证书："
    echo "        bash $APP_DIR/deploy/issue-cert.sh 你的域名"
    echo "      （acme.sh + Let's Encrypt；dnf 源里没有 certbot，不要用 certbot）"
    echo "      前提：域名 A 记录已解析到本机公网 IP，且云安全组放行了 80（http-01 校验要用）"
    echo "      签完重跑本脚本：443 通就切严格 HTTPS，不通则停在过渡态。"
  else
    NGINX_STATE="✗ HTTP 兜底配置也未生效，已回滚（见上方 nginx -t 报错）"
  fi
else
  echo "    警告：deploy/ 下没有可用的 nginx 配置，跳过"
  NGINX_STATE="跳过（deploy/ 下没有 nginx 配置）"
fi

# ---------- 防火墙 / SELinux ----------
echo "==> 5/6 防火墙与 SELinux 放行"
if command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --permanent --add-service=http >/dev/null 2>&1 || true
  firewall-cmd --permanent --add-service=https >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
  echo "    firewalld 已放行 http(80)/https(443)"
fi
setsebool -P httpd_can_network_connect 1 >/dev/null 2>&1 || true
echo "    提示：阿里云「安全组」是独立的一层，脚本管不到 —— 需在控制台放行 80/443 入方向"

echo "==> 6/6 完成"
echo
echo "初始化完成。接下来在本地运行 deploy/publish.ps1 上传代码并启动服务；"
echo "或手动执行：chown -R bjtu:bjtu $APP_DIR && systemctl restart $SERVICE_NAME"
echo "（后端为自包含单文件 bundle，服务器无需安装 npm 依赖）"
echo
echo "nginx 当前状态：$NGINX_STATE"
# nginx 配不上时不 exit 1：配置已回滚成上一份可用的，站点仍在跑；
# 而 publish.ps1 是 `remote-setup.sh && systemctl restart` 串起来的，
# 这里报错退出会让新代码根本没机会重启 —— 后端的安全修复反而上不了线。
# 所以只在输出里显式标出来，由人决定是否处理。
case "$NGINX_STATE" in
  ✗*) echo "⚠ 请根据上方 nginx -t 的报错手工修好配置，再 systemctl reload nginx" ;;
esac
