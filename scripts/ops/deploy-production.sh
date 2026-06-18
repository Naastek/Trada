#!/usr/bin/env bash
set -euo pipefail

if [[ "${TRADA_SKIP_DEPLOY:-}" == "1" || "${TRADA_SKIP_DEPLOY:-}" == "true" ]]; then
  echo "TRADA_SKIP_DEPLOY is set; skipping production deploy."
  exit 0
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

ssh_key="${TRADA_DEPLOY_SSH_KEY:-$repo_root/.private/ops/keys/default.pem}"
remote="${TRADA_DEPLOY_REMOTE:-ubuntu@111.231.23.215}"
remote_root="${TRADA_DEPLOY_REMOTE_ROOT:-/opt/trada}"
ssh_port="${TRADA_DEPLOY_SSH_PORT:-22}"
ssh_args=(-i "$ssh_key" -p "$ssh_port")
rsync_ssh_cmd="ssh -i $ssh_key -p $ssh_port"

if [[ ! -r "$ssh_key" ]]; then
  echo "Deploy SSH key is not readable: $ssh_key" >&2
  exit 1
fi

tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

git archive --format=tar HEAD | tar -xf - -C "$tmpdir"

rsync -az --delete \
  -e "$rsync_ssh_cmd" \
  --exclude='/.env' \
  --exclude='/.env.*' \
  --exclude='/**/.env' \
  --exclude='/**/.env.*' \
  --exclude='/.private/' \
  --exclude='/.codex-local/' \
  --exclude='/.superpowers/' \
  --exclude='/node_modules/' \
  --exclude='/**/node_modules/' \
  --exclude='/dist/' \
  --exclude='/**/dist/' \
  --exclude='/dist-server/' \
  --exclude='/**/dist-server/' \
  --exclude='/coverage/' \
  --exclude='/apps/*/coverage/' \
  --exclude='/tmp/' \
  --exclude='/output/' \
  --exclude='/outputs/' \
  --exclude='/.playwright-cli/' \
  --exclude='*.tsbuildinfo' \
  --exclude='*.log' \
  --exclude='*.sqlite' \
  --exclude='*.sqlite3' \
  --exclude='*.db' \
  --exclude='*.db-shm' \
  --exclude='*.db-wal' \
  --exclude='/data/' \
  --exclude='/apps/*/data/' \
  --exclude='/backups/' \
  --exclude='/uploads/' \
  "$tmpdir/" "$remote:$remote_root/"

ssh "${ssh_args[@]}" "$remote" "set -euo pipefail
cd '$remote_root'
npm ci
npm --workspace ./backend/apps/platform run build
npm --workspace ./frontend/apps/platform run build
sudo rsync -a --delete frontend/apps/platform/dist/ /var/www/passauth/
sudo systemctl restart passauth
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./frontend/apps/formdesk run build
sudo rsync -a --delete frontend/apps/formdesk/dist/ /var/www/formdesk/
sudo systemctl restart formdesk
cd '$remote_root/backend/apps/stoka'
sudo docker compose --env-file .env up -d --build
cd '$remote_root'
sudo cp -f /etc/nginx/sites-available/formdesk /etc/nginx/sites-available/formdesk.bak 2>/dev/null || true
sudo cp docs/ops/nginx-trada-dual-app.conf /etc/nginx/sites-available/formdesk
if ! sudo nginx -t; then
  echo 'nginx config test failed; restoring previous config and aborting deploy' >&2
  sudo cp -f /etc/nginx/sites-available/formdesk.bak /etc/nginx/sites-available/formdesk 2>/dev/null || true
  exit 1
fi
sudo systemctl reload nginx
"
