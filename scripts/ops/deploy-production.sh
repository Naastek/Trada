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
sudo install -d /var/www/trada-selector/current
sudo rsync -a --delete frontend/apps/platform/static/ /var/www/trada-selector/current/
sudo tee /etc/systemd/system/passauth.service >/dev/null <<'PASSAUTH_UNIT'
[Unit]
Description=PassAuth API
After=network.target

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/opt/trada
EnvironmentFile=/etc/passauth/passauth.env
ExecStart=/usr/bin/npm --workspace ./backend/apps/platform run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/var/lib/passauth /tmp

[Install]
WantedBy=multi-user.target
PASSAUTH_UNIT
sudo systemctl daemon-reload
sudo systemctl restart passauth
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./frontend/apps/formdesk run build
sudo rsync -a --delete frontend/apps/formdesk/dist/ /var/www/formdesk/
sudo tee /etc/systemd/system/formdesk.service >/dev/null <<'FORMDESK_UNIT'
[Unit]
Description=FormDesk API
After=network.target passauth.service
Wants=passauth.service

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/opt/trada
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8791
Environment=SQLITE_PATH=/var/lib/formdesk/formdesk.sqlite
Environment=SESSION_COOKIE_NAME=formdesk_session
Environment=SESSION_COOKIE_PATH=/
Environment=SESSION_COOKIE_SECURE=false
Environment=CHROME_BIN=/usr/bin/google-chrome
EnvironmentFile=-/etc/formdesk/auth-bridge.env
ExecStart=/usr/bin/npm --workspace ./backend/apps/formdesk run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/var/lib/formdesk /tmp

[Install]
WantedBy=multi-user.target
FORMDESK_UNIT
sudo systemctl daemon-reload
sudo systemctl restart formdesk
npm --workspace ./backend/apps/seal run build
npm --workspace ./frontend/apps/seal run build
if ! command -v soffice >/dev/null 2>&1; then
  sudo apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y libreoffice-writer
fi
sudo rsync -a --delete frontend/apps/seal/dist/ /var/www/seal/
sudo install -d -o ubuntu -g ubuntu /var/lib/seal /var/lib/seal/files
sudo install -d -m 0750 /etc/seal
if [ ! -s /etc/seal/auth-bridge.env ]; then
  sudo awk -F= '/^TRADA_INTERNAL_TOKEN=/{print; found=1} END{if(!found) exit 1}' /etc/passauth/passauth.env | sudo tee /etc/seal/auth-bridge.env >/dev/null
  sudo chmod 600 /etc/seal/auth-bridge.env
  sudo chown root:root /etc/seal/auth-bridge.env
fi
sudo tee /etc/systemd/system/seal.service >/dev/null <<'SEAL_UNIT'
[Unit]
Description=Seal API
After=network.target passauth.service
Wants=passauth.service

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/opt/trada
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8792
Environment=SQLITE_PATH=/var/lib/seal/seal.sqlite
Environment=SEAL_STORAGE_DIR=/var/lib/seal/files
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
Environment=SESSION_COOKIE_PATH=/
Environment=LIBREOFFICE_BIN=/usr/bin/soffice
EnvironmentFile=-/etc/seal/auth-bridge.env
ExecStart=/usr/bin/npm --workspace ./backend/apps/seal run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/var/lib/seal /tmp

[Install]
WantedBy=multi-user.target
SEAL_UNIT
sudo systemctl daemon-reload
sudo systemctl restart seal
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
