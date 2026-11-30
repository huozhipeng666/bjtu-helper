#!/usr/bin/env bash
# ============================================================
# bjtu-helper：把 nginx 从「过渡态」切到「严格 HTTPS」
#
# 两种 nginx 形态：
#   A. 过渡态（transition-http.conf 渲染出来的）：80 承载业务、443 也在监听，
#      但 80 **不**跳转。用在「证书已签、但安全组还没放行 443」的窗口期。
#   B. 严格态（nginx-server.conf 渲染出来的）：80 只做 ACME 校验 + 301，
#      443 承载业务并下发 HSTS。这是目标形态。
#
# 用法：
#   bash deploy/switch-https.sh                # 切到严格态（默认）
#   bash deploy/switch-https.sh --transition   # 退回过渡态（安全组临时关掉时救急）
#   bash deploy/switch-https.sh --check        # 只探测 443 是否公网可达，不改配置
#   bash deploy/switch-https.sh --force        # 跳过 443 探测（不推荐）
#
# 域名优先级：$1 / $APP_DOMAIN / 扫 /etc/letsencrypt/live/ 下的证书目录名
# ============================================================
set -uo pipefail

MODE=strict
DOMAIN_ARG=""
FORCE=0
for a in "$@"; do
  case "$a" in
    --transition) MODE=transition ;;
    --check)      MODE=check ;;
    --strict)     MODE=strict ;;
    --force)      FORCE=1 ;;   # 跳过 443 可达性检查（不推荐，只在你确信安全组已放行、探测误判时用）
    -h|--help)    sed -n '11,18p' "$0"; exit 0 ;;
    *)            DOMAIN_ARG="$a" ;;
  esac
done

APP_DIR="${APP_DIR:-/opt/bjtu-helper}"
NGINX_CONF=/etc/nginx/conf.d/bjtu-helper.conf
STAMP=$(date +%Y%m%d-%H%M%S)

# ---------- 域名 ----------
DOM="${DOMAIN_ARG:-${APP_DOMAIN:-}}"
if [ -z "$DOM" ]; then
  for c in /etc/letsencrypt/live/*/fullchain.pem; do
    [ -f "$c" ] || continue
    DOM=$(basename "$(dirname "$c")")
    break
  done
fi
if [ -z "$DOM" ]; then
  echo "!! 没有可用域名：既没传参数，/etc/letsencrypt/live/ 下也没有证书"
  echo "   先签证书：bash deploy/issue-cert.sh 你的域名"
  exit 1
fi

CERT="/etc/letsencrypt/live/${DOM}/fullchain.pem"
KEY="/etc/letsencrypt/live/${DOM}/privkey.pem"
echo "==> 域名：${DOM}"

# ---------- 443 可达性探测 ----------
# 为什么要探：这台机器是单栈 ECS，服务器访问自己的公网 IP 也要过安全组。
# 所以「从本机连自己的公网 IP:443」能真实反映公网是否可达 —— 如果安全组没放行，
# 这一步就会失败（2026-10-20 首次切 HTTPS 时就是这么发现问题的）。
PUBLIC_IP=$(curl -s -m 5 http://100.100.100.200/latest/meta-data/eipv4 2>/dev/null || true)
[ -z "$PUBLIC_IP" ] && PUBLIC_IP=$(curl -s -m 5 https://api.ipify.org 2>/dev/null || true)

probe_443() {
  local ip="$1"
  [ -z "$ip" ] && return 2
  if timeout 8 bash -c "cat < /dev/null > /dev/tcp/${ip}/443" 2>/dev/null; then
    return 0
  fi
  return 1
}

if probe_443 "$PUBLIC_IP"; then
  REACHABLE=1
  echo "    443 公网可达（${PUBLIC_IP}:443）"
else
  REACHABLE=0
  echo "    ⚠ 443 从公网不可达（${PUBLIC_IP:-未知公网 IP}:443）"
  echo "      最常见原因：阿里云「安全组」没放行 443 入方向。"
  echo "      安全组是独立于 firewalld 的一层，脚本改不了，必须在控制台操作。"
fi

if [ "$MODE" = check ]; then
  [ "$REACHABLE" = 1 ] && exit 0 || exit 1
fi

# 严格态但 443 不通 → 拒绝切换，否则等于让整站不可用
if [ "$MODE" = strict ] && [ "$REACHABLE" != 1 ] && [ "$FORCE" != 1 ]; then
  echo ""
  echo "!! 拒绝切到严格态：443 不可达时把 80 改成 301，等于整站打不开。"
  echo "   先在阿里云控制台放行 443 入方向，然后重跑：bash deploy/switch-https.sh"
  echo "   确认已放行但探测误判时，可加 --force 跳过这项检查（不推荐）。"
  exit 1
fi
if [ "$MODE" = strict ] && [ "$FORCE" = 1 ] && [ "$REACHABLE" != 1 ]; then
  echo "   ⚠ --force：跳过 443 可达性检查，按你确认的「已放行」继续"
fi

# ---------- 渲染配置 ----------
render() {
  local src="$1" out="$2"
  sed "s|your-domain.com|${DOM}|g" "$src" > "$out"
  if grep -q 'your-domain.com' "$out"; then
    echo "!! 渲染后仍有 your-domain.com 残留，中止"
    return 1
  fi
}

if [ "$MODE" = strict ]; then
  SRC="$APP_DIR/deploy/nginx-server.conf"
else
  SRC="$APP_DIR/deploy/nginx-transition-http.conf"
fi
[ -f "$SRC" ] || { echo "!! 找不到模板 $SRC"; exit 1; }

echo "==> 渲染 ${MODE} 配置"
TMP=$(mktemp /tmp/bjtu-nginx-XXXXXX.conf)
render "$SRC" "$TMP" || { rm -f "$TMP"; exit 1; }

echo "==> 备份并安装"
[ -f "$NGINX_CONF" ] && cp "$NGINX_CONF" "${NGINX_CONF}.bak-${STAMP}" && echo "    已备份 → $(basename "${NGINX_CONF}.bak-${STAMP}")"
cp "$TMP" "$NGINX_CONF"
rm -f "$TMP"

echo "==> nginx -t"
if ERR=$(nginx -t 2>&1); then
  echo "    ✓ 通过"
else
  echo "    ✗ 失败，回滚："
  echo "$ERR" | sed 's/^/      /'
  if [ -f "${NGINX_CONF}.bak-${STAMP}" ]; then
    cp "${NGINX_CONF}.bak-${STAMP}" "$NGINX_CONF"
  fi
  exit 1
fi

systemctl reload nginx || { echo "!! reload 失败"; exit 1; }
sleep 1
systemctl is-active --quiet nginx && echo "    ✓ nginx active" || { echo "    ✗ nginx 未运行"; exit 1; }

# ---------- 自测 ----------
echo
echo "=== 自测（本机回环）==="
echo -n "  80 首页:            "
curl -s -o /dev/null -w '%{http_code}\n' -H "Host: ${DOM}" http://127.0.0.1/
echo -n "  80 → 跳转目标:      "
curl -s -o /dev/null -w '%{redirect_url}\n' -H "Host: ${DOM}" http://127.0.0.1/
echo -n "  443 首页:           "
curl -sk -o /dev/null -w '%{http_code}\n' --resolve "${DOM}:443:127.0.0.1" "https://${DOM}/"
echo -n "  443 /app:           "
curl -sk -o /dev/null -w '%{http_code}\n' --resolve "${DOM}:443:127.0.0.1" "https://${DOM}/app"
echo -n "  443 health:         "
curl -sk -m 5 --resolve "${DOM}:443:127.0.0.1" "https://${DOM}/api/health"
echo

echo "=== ACME 续期路径 ==="
mkdir -p /var/www/certbot/.well-known/acme-challenge
echo -n "renewcheck" > /var/www/certbot/.well-known/acme-challenge/selftest
echo -n "  http-01:            "
curl -s -o /dev/null -w '%{http_code}\n' -H "Host: ${DOM}" http://127.0.0.1/.well-known/acme-challenge/selftest
rm -f /var/www/certbot/.well-known/acme-challenge/selftest

echo
if [ "$MODE" = strict ]; then
  echo "✓ 已切到严格 HTTPS：80 只做 ACME + 301，443 承载业务并下发 HSTS"
  echo
  echo "  下一步（确认 https 公网可用之后）：开 CRED_REQUIRE_ENCRYPTED=1"
  echo "    echo 'CRED_REQUIRE_ENCRYPTED=1' >> /etc/bjtu-helper.env"
  echo "    systemctl restart bjtu-helper"
  echo "  ⚠ 必须等 https 真正可用再开：HTTP 下浏览器不给 crypto.subtle，"
  echo "    网页端会退回明文提交，开了开关会让教务登录整体 400。"
else
  echo "✓ 已退回过渡态：80 继续承载业务，443 保持监听等待安全组放行"
fi
