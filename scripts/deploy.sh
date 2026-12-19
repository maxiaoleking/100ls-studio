#!/usr/bin/env bash
# 部署到目标服务器。凭据/地址不入库：
#   DEPLOY_HOST=root@<ip> DEPLOY_SSH_OPTS="-o ..." ./scripts/deploy.sh
set -euo pipefail

: "${DEPLOY_HOST:?set DEPLOY_HOST, e.g. root@192.0.2.10}"
SSH_OPTS="${DEPLOY_SSH_OPTS:-}"
REMOTE_DIR=/opt/100ls/app
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# shellcheck disable=SC2086
rsync -az --delete \
  --exclude '.venv' --exclude 'node_modules' --exclude 'dist' \
  --exclude '__pycache__' --exclude '.pytest_cache' --exclude '.env' \
  --exclude '.git' --exclude '*.db' \
  -e "ssh $SSH_OPTS" \
  "$REPO_DIR/" "$DEPLOY_HOST:$REMOTE_DIR/"

# shellcheck disable=SC2086
ssh $SSH_OPTS "$DEPLOY_HOST" "
  set -e
  mkdir -p /opt/100ls/data/{database,recordings,processed} /opt/100ls/logs /opt/100ls/backups
  cd $REMOTE_DIR
  test -f .env || { echo 'ERROR: $REMOTE_DIR/.env missing (copy from .env.example and fill)'; exit 1; }
  docker compose build
  docker compose up -d
  docker compose ps
"
echo "Deployed. Access via https://<host>:8443 (after nginx/100ls.conf installed)"
