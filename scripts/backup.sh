#!/usr/bin/env bash
# 在服务器上运行: /opt/100ls/app/scripts/backup.sh
# 备份数据库 + 配置 + 媒体元数据到 /opt/100ls/backups/<date>/, 保留最近 3 份
set -euo pipefail

BACKUP_ROOT=/opt/100ls/backups
STAMP=$(date +%Y%m%d-%H%M%S)
DEST="$BACKUP_ROOT/$STAMP"
DB_CONTAINER=$(docker ps --filter name=db --format '{{.Names}}' | grep -E '100ls|ls100' | head -1 || true)
: "${DB_CONTAINER:?100ls db container not running}"

mkdir -p "$DEST"

docker exec "$DB_CONTAINER" sh -c 'pg_dump -U "${POSTGRES_USER}" "${POSTGRES_DB}"' | gzip > "$DEST/database.sql.gz"

cd /opt/100ls/app
tar czf "$DEST/config.tgz" .env docker-compose.yml nginx/ 2>/dev/null || true

if [ -d /opt/100ls/data/processed ]; then
  tar czf "$DEST/processed-metadata.tgz" -C /opt/100ls/data processed --exclude='*.wav' 2>/dev/null || true
fi

ls -la /opt/100ls/data/recordings > "$DEST/recordings-manifest.txt" 2>/dev/null || true

# 保留最近 3 份
ls -1d "$BACKUP_ROOT"/*/ 2>/dev/null | sort | head -n -3 | xargs -r rm -rf

echo "backup done: $DEST"
du -sh "$DEST"
