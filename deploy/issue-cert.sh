#!/usr/bin/env bash
# ============================================================
# bjtu-helper：用 acme.sh + Let's Encrypt 签发/续期证书
#
#   bash deploy/issue-cert.sh                     # 自动扫证书目录/取 APP_DOMAIN 猜域名
#   bash deploy/issue-cert.sh bjtuhelper.bond     # 指定域名（推荐）
#   bash deploy/issue-cert.sh bjtuhelper.bond --staging   # 用 LE 测试环境练手，不消耗正式配额
#
# 为什么是 acme.sh 而不是 certbot：
#   这台机器（Alibaba Cloud Linux 4）的 dnf 源里**搜不到 certbot**，
#   pip 装又要处理 python 依赖；acme.sh 是纯 shell、单文件、无依赖，最省事。
#
# 证书落地位置（和 certbot 一致，方便 nginx 模板通用）：
#   /etc/letsencrypt/live/<域名>/{fullchain.pem,privkey.pem}
# 续期：acme.sh 自己的 cron（每天 04:17 跑一次 --cron，靠 ARI 窗口决定是否真续）
# ============================================================
set -uo pipefail

APP_DIR="${APP_DIR:-/opt/bjtu-helper}"
WEBROOT=/var/www/certbot
ACME_HOME=/root/.acme.sh
ACME="$ACME_HOME/acme.sh"

DOMAIN_ARG=""
STAGING=0
for a in "$@"; do
  case "$a" in
    --staging) STAGING=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *)         DOMAIN_ARG="$a" ;;
  esac
done

DOM="${DOMAIN_ARG:-${APP_DOMAIN:-}}"
if [ -z "$DOM" ]; then
  for c in /etc/letsencrypt/live/*/fullchain.pem; do
    [ -f "$c" ] || continue
    DOM=$(basename "$(dirname "$c")")
    break
  done
fi
if [ -z "$DOM" ]; then
  echo "!! 没给域名，也扫不到已有证书目录"
  echo "   用法：bash deploy/issue-cert.sh 你的域名"
  exit 1
fi
echo "==> 域名：${DOM}"

# ---------- 1. 装 acme.sh ----------
if [ ! -x "$ACME" ]; then
  echo "==> 安装 acme.sh"
  # 注意：官方推荐的 `curl https://get.acme.sh | sh` 在本机网络上会被 reset
  # （raw.githubusercontent.com 被墙），所以改成从 codeload 拉源码包。
  TMP=$(mktemp -d)
  if curl -fsSL -m 120 -o "$TMP/acme.tar.gz" \
      "https://codeload.github.com/acmesh-official/acme.sh/tar.gz/refs/heads/master"; then
    tar -xzf "$TMP/acme.tar.gz" -C "$TMP"
    SRC=$(find "$TMP" -maxdepth 1 -type d -name 'acme.sh-*' | head -1)
    if [ -n "$SRC" ]; then
      mkdir -p "$ACME_HOME"
      cp -a "$SRC"/. "$ACME_HOME"/
      chmod +x "$ACME_HOME/acme.sh"
      echo "    ✓ 已解到 ${ACME_HOME}"
    fi
  fi
  rm -rf "$TMP"
  if [ ! -x "$ACME" ]; then
    echo "!! acme.sh 安装失败。可尝试的镜像："
    echo "   https://ghproxy.net/https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz"
    echo "   https://ghfast.top/https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz"
    exit 1
  fi
fi
"$ACME" --version

# ---------- 2. 选 CA ----------
if [ "$STAGING" = "1" ]; then
  echo "==> 使用 Let's Encrypt **测试环境**（签出来的证书不被浏览器信任）"
  "$ACME" --set-default-ca --server letsencrypt_test >/dev/null
else
  "$ACME" --set-default-ca --server letsencrypt >/dev/null
  echo "==> CA：Let's Encrypt（正式）"
fi

# ---------- 3. webroot ----------
mkdir -p "$WEBROOT/.well-known/acme-challenge"
chmod -R 755 "$WEBROOT"

# ---------- 4. 签发 ----------
echo "==> 签发（http-01 / webroot=${WEBROOT}）"
ISSUE_ARGS=(--issue -d "$DOM" --webroot "$WEBROOT" --keylength 2048)
[ "$STAGING" = "1" ] && ISSUE_ARGS+=(--staging)
# --force 只在证书已存在时才有意义；首次签发传了也无害
if [ -f "/etc/letsencrypt/live/${DOM}/fullchain.pem" ]; then
  echo "    （已有证书，走续期/覆盖）"
fi
if ! "$ACME" "${ISSUE_ARGS[@]}"; then
  echo ""
  echo "!! 签发失败。逐项排查："
  echo "   1) DNS：  dig +short ${DOM}   → 必须等于本机公网 IP"
  echo "   2) 80 端口公网可达：安全组 + firewalld 都要放行"
  echo "   3) ACME 路径：curl -s http://${DOM}/.well-known/acme-challenge/probe"
  echo "      应命中 ${WEBROOT}，而不是被 301 到 https 或落到业务路由"
  echo "   4) 频率限制：同一域名每周最多 5 张重复证书，先用 --staging 练手"
  exit 1
fi

# ---------- 5. 安装到 /etc/letsencrypt/live ----------
# 装到这里是为了让 nginx 模板只认一个路径，将来换 CA/换工具也不用改 nginx。
echo "==> 安装到 /etc/letsencrypt/live/${DOM}/"
"$ACME" --install-cert -d "$DOM" \
  --key-file       "/etc/letsencrypt/live/${DOM}/privkey.pem" \
  --fullchain-file "/etc/letsencrypt/live/${DOM}/fullchain.pem" \
  --reloadcmd      "systemctl reload nginx"

chmod 600 "/etc/letsencrypt/live/${DOM}/privkey.pem" 2>/dev/null || true
chmod 644 "/etc/letsencrypt/live/${DOM}/fullchain.pem" 2>/dev/null || true

# ---------- 6. 自动续期 ----------
# acme.sh 的 --install-cronjob 在这台机器上实测**没有**真正写入 crontab，
# 所以这里自己兜底写一条。先删旧行再追加，保证幂等。
CRON_LINE="17 4 * * * ${ACME} --cron --home ${ACME_HOME} > /dev/null"
if crontab -l 2>/dev/null | grep -qF "${ACME} --cron"; then
  echo "==> 续期 cron 已存在"
else
  ( crontab -l 2>/dev/null | grep -vF "${ACME} --cron"; echo "$CRON_LINE" ) | crontab -
  echo "==> 已写入续期 cron：${CRON_LINE}"
fi

# ---------- 7. 结果 ----------
echo
echo "=== 证书信息 ==="
CRT="/etc/letsencrypt/live/${DOM}/fullchain.pem"
if [ -f "$CRT" ]; then
  openssl x509 -in "$CRT" -noout -subject -issuer -dates -ext subjectAltName 2>/dev/null | sed 's/^/  /'
  echo
  echo "=== 下次续期 ==="
  "$ACME" --cron --home "$ACME_HOME" 2>&1 | grep -iE "next renewal|skipping|renew" | sed 's/^/  /' || true
else
  echo "  !! 证书文件不存在：${CRT}"
  exit 1
fi

echo
echo "✓ 证书就绪。下一步："
echo "    bash deploy/switch-https.sh --check   # 看 443 公网是否可达"
echo "    bash deploy/switch-https.sh           # 可达则切严格 HTTPS"
echo
echo "  ⚠ 安全组 443 没放行时**不要**切严格态 —— 80 的 301 会把访客送进连不上的 https。"
