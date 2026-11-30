#!/usr/bin/env bash
# 数据库备份（加密版）—— ECS crontab 调用，替代直接跑 backup-db.mjs。
#
# 为什么需要这一层：原来的 cron 直接 `backup-db.mjs --gzip`，产物是
#   /opt/bjtu-helper/server/data/backups/bjtu-helper-backup-YYYYMMDD-HHMMSS.db.gz
# 权限 644、**与主库同一块盘**、**完全不加密**。三个问题叠在一起：
#   ① 644 → 同机任何用户（宝塔面板、docker 容器、被挂马的进程）都能把全部历史用户数据拷走。
#      主库已经收紧成 0600 了，但备份是"同一份数据的另一份副本"，副本敞着等于没锁。
#   ② 同盘 → 只防误删，不防盘坏/整机丢失；这一条只能靠异地（见文件末尾说明）。
#   ③ 不加密 → 一旦 backups 目录被同步到对象存储/网盘/他人机器，数据就是裸的。
#      "压缩过了"不是"加密过了"：gzip 只是省空间，任何人 gunzip 就能看。
#
# 做法：先让 backup-db.mjs 正常产出（它用 VACUUM INTO，事务一致，别改），
# 再就地把新产出的 .db.gz 用 AES-256 加密成 .db.gz.enc，然后**删掉明文**。
# 校验：加密后立即解密回来跑一次 `PRAGMA integrity_check`，通过才删明文 ——
# 宁可留着明文报警，也不要"加密成功但解不开"的备份（那等于没有备份）。
set -uo pipefail

APP_DIR=${APP_DIR:-/opt/bjtu-helper}
BACKUP_DIR=${BACKUP_DIR:-$APP_DIR/server/data/backups}
KEY_FILE=${KEY_FILE:-/etc/bjtu-backup.key}
NODE_BIN=${NODE_BIN:-/usr/local/bin/node}
KEEP_ENC=${KEEP_ENC:-14}
LOG_PREFIX="[backup $(date +%Y-%m-%dT%H:%M:%S)]"

log() { echo "$LOG_PREFIX $*"; }
die() { echo "$LOG_PREFIX ✗ $*" >&2; exit 1; }

[ -f "$KEY_FILE" ] || die "缺少加密密钥 $KEY_FILE（生成：openssl rand -base64 48 > $KEY_FILE && chmod 600 $KEY_FILE）"
[ -r "$KEY_FILE" ] || die "无权读取 $KEY_FILE"
[ -d "$BACKUP_DIR" ] || die "备份目录不存在：$BACKUP_DIR"

cd "$APP_DIR" || die "进不去 $APP_DIR"

# 1) 生成新备份（保留原有的 --gzip 与保留份数语义）
log '生成新备份 ...'
"$NODE_BIN" scripts/backup-db.mjs --gzip || die 'backup-db.mjs 执行失败'

# 2) 找出还没加密的 .db.gz（含历史遗留的明文备份），逐个加密
shopt -s nullglob
plain=("$BACKUP_DIR"/*.db.gz)
if [ ${#plain[@]} -eq 0 ]; then
  log '没有待加密的明文备份'
  exit 0
fi

fail=0
for f in "${plain[@]}"; do
  enc="$f.enc"
  tmp="$enc.tmp"
  log "加密 $(basename "$f") ..."
  if ! openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
        -in "$f" -out "$tmp" -pass "file:$KEY_FILE" 2>/dev/null; then
    rm -f "$tmp"
    log "✗ 加密失败，保留明文：$(basename "$f")"
    fail=1
    continue
  fi

  # 解密回来验一遍完整性：能解开 + gzip 能解压 + SQLite 自检通过，才敢删明文。
  if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
        -in "$tmp" -out "$tmp.verify" -pass "file:$KEY_FILE" 2>/dev/null; then
    rm -f "$tmp" "$tmp.verify"
    log "✗ 回读解密失败，保留明文：$(basename "$f")"
    fail=1
    continue
  fi
  if ! "$NODE_BIN" -e '
    const { DatabaseSync } = require("node:sqlite");
    const { readFileSync, mkdtempSync, writeFileSync } = require("node:fs");
    const { gunzipSync } = require("node:zlib");
    const { join } = require("node:path");
    const { tmpdir } = require("node:os");
    const raw = gunzipSync(readFileSync(process.argv[1]));
    const dir = mkdtempSync(join(tmpdir(), "bk-verify-"));
    const p = join(dir, "v.db");
    writeFileSync(p, raw);
    const db = new DatabaseSync(p);
    const r = db.prepare("PRAGMA integrity_check").get();
    db.close();
    const ok = Object.values(r)[0] === "ok";
    require("node:fs").rmSync(dir, { recursive: true, force: true });
    process.exit(ok ? 0 : 1);
  ' "$tmp.verify" 2>/dev/null; then
    rm -f "$tmp" "$tmp.verify"
    log "✗ 解密后 SQLite 自检不通过，保留明文：$(basename "$f")"
    fail=1
    continue
  fi

  chmod 600 "$tmp"
  mv -f "$tmp" "$enc"
  rm -f "$tmp.verify" "$f"
  log "✓ $(basename "$f") → $(basename "$enc")（明文已删除）"
done

# 3) 只保留最近 N 份加密备份（含历史明文时期的 .db.gz 已经没了）
mapfile -t encs < <(ls -1t "$BACKUP_DIR"/*.db.gz.enc 2>/dev/null)
if [ ${#encs[@]} -gt "$KEEP_ENC" ]; then
  for old in "${encs[@]:$KEEP_ENC}"; do
    rm -f "$old" && log "清理旧备份 $(basename "$old")"
  done
fi

# 4) 目录权限：备份里是完整用户数据，目录也不该让旁人进来
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

if [ "$fail" -ne 0 ]; then
  log '⚠ 有文件未能加密，请人工检查（见上）'
  exit 1
fi
log "完成，当前加密备份 $(ls -1 "$BACKUP_DIR"/*.db.gz.enc 2>/dev/null | wc -l) 份"

# ── 恢复方式（务必写进运维手册，密钥丢了 = 备份永久不可用）────────────────
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
#     -in bjtu-helper-backup-20261027-030002.db.gz.enc \
#     -out /tmp/restore.db.gz -pass file:/etc/bjtu-backup.key
#   gunzip -c /tmp/restore.db.gz > /tmp/restore.db
#   sqlite3 /tmp/restore.db 'PRAGMA integrity_check;'
#
# ── 异地（本脚本不做，必须另外配）──────────────────────────────────────
#   同盘备份只防误删。要防整机/磁盘故障，请把 *.db.gz.enc 同步到对象存储：
#     aliyun oss cp "$BACKUP_DIR" oss://<bucket>/bjtu-helper/backups/ --recursive
#   （加密已在本地完成，所以 OSS 侧拿到的是密文；密钥**不要**放同一台机器以外的
#     同一处 —— 至少记进密码管理器，否则机器丢了备份也就废了。）
