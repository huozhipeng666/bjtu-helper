#!/usr/bin/env bash
# ============================================================
# bjtu-helper 数据库一致性备份（修复 BUG-04）
#
# 旧方案 `cp bjtu-helper.db` 在 WAL 模式下只复制主库文件，会遗漏
# -wal 里绝大部分近期数据，得到一份「看起来正常、实则过期」的假备份。
# 这里改用 node:sqlite 的 `VACUUM INTO`，在数据库仍在写入时生成一份
# 包含 WAL 全部已提交数据的一致性快照；并做行数校验，失败即告警。
#
# 用法（通常由 cron 调用，无需手动）：
#   DATA_DIR=/opt/bjtu-helper/server/data BACKUP_DIR=/backup/bjtu-helper bash backup.sh
# 可覆盖环境变量：DATA_DIR / BACKUP_DIR
# ============================================================
set -euo pipefail

DATA_DIR="${DATA_DIR:-/opt/bjtu-helper/server/data}"
BACKUP_DIR="${BACKUP_DIR:-/backup/bjtu-helper}"
NODE_BIN="$(command -v node || echo /usr/local/bin/node)"
DATE="$(date +%F)"
DB="$DATA_DIR/bjtu-helper.db"
DEST="$BACKUP_DIR/bjtu-helper-$DATE.db"

if [ ! -f "$DB" ]; then
  echo "[$(date '+%F %T')] 未找到数据库：$DB，跳过备份" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# VACUUM INTO 要求目标文件不存在，先清理同名旧文件
rm -f "$DEST"

DB_PATH="$DB" DEST_PATH="$DEST" "$NODE_BIN" -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.DB_PATH);
db.exec("VACUUM INTO \x27" + process.env.DEST_PATH + "\x27");
db.close();
console.log("VACUUM INTO 完成");
'

# 保留最近 30 天，避免磁盘被备份占满
find "$BACKUP_DIR" -name 'bjtu-helper-*.db' -mtime +30 -delete 2>/dev/null || true

# 校验：备份件能正常打开并读出数据
ROWS="$(DB_PATH="$DEST" "$NODE_BIN" -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.DB_PATH);
const c = db.prepare("SELECT (SELECT COUNT(*) FROM tasks) AS t, (SELECT COUNT(*) FROM courses) AS c, (SELECT COUNT(*) FROM users) AS u").get();
db.close();
process.stdout.write("tasks=" + c.t + " courses=" + c.c + " users=" + c.u);
')"

if [ -z "$ROWS" ]; then
  echo "[$(date '+%F %T')] 备份校验失败：$DEST 无法读取" >&2
  exit 1
fi

echo "[$(date '+%F %T')] 备份成功: $DEST ($ROWS)"
