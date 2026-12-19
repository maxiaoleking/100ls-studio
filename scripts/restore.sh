#!/usr/bin/env bash
# 在服务器上运行: /opt/100ls/app/scripts/restore.sh <备份目录>
# 例: /opt/100ls/app/scripts/restore.sh /opt/100ls/backups/20260918-120000
# 从备份恢复数据库（backup.sh 产出的 database.sql.gz）。配置/媒体不在此脚本范围。
set -euo pipefail

SRC="${1:?用法: restore.sh <备份目录>，例如 /opt/100ls/backups/20260918-120000}"
DUMP="$SRC/database.sql.gz"
[ -f "$DUMP" ] || { echo "ERROR: 找不到 $DUMP"; exit 1; }

DB_CONTAINER=$(docker ps --filter name=db --format '{{.Names}}' | grep -E '100ls|ls100' | head -1 || true)
: "${DB_CONTAINER:?100ls db 容器未运行}"

echo "即将把 $DUMP 恢复到容器 $DB_CONTAINER。这会覆盖现有数据库内容。"
echo "5 秒内 Ctrl-C 取消…"
sleep 5

# 先快照当前库，便于回退
SAFE="/opt/100ls/backups/pre-restore-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$SAFE"
docker exec "$DB_CONTAINER" sh -c 'pg_dump -U "${POSTGRES_USER}" "${POSTGRES_DB}"' | gzip > "$SAFE/database.sql.gz"
echo "已快照当前库到 $SAFE/database.sql.gz"

# 强制断开连接、删库重建，再灌入备份（pg_dump 为 plain SQL，需空库）
docker exec "$DB_CONTAINER" sh -c '
  psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"${POSTGRES_DB}\" WITH (FORCE);" \
    -c "CREATE DATABASE \"${POSTGRES_DB}\" OWNER \"${POSTGRES_USER}\";"
'
gunzip -c "$DUMP" | docker exec -i "$DB_CONTAINER" \
  sh -c 'psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1'

echo "恢复完成。重启后端以重建连接池："
echo "  cd /opt/100ls/app && docker compose restart backend"
