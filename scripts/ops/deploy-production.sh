#!/usr/bin/env bash
set -euo pipefail

if [[ "${TRADA_SKIP_DEPLOY:-}" == "1" || "${TRADA_SKIP_DEPLOY:-}" == "true" ]]; then
  echo "TRADA_SKIP_DEPLOY is set; skipping production deploy."
  exit 0
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

server_info_dir="${TRADA_SERVER_INFO_DIR:-/Users/junyu/DevProjects/SC Server Info/tencent cloud 1}"
deploy_env="${TRADA_DEPLOY_ENV_FILE:-$server_info_dir/trada/trada-deploy.env}"

if [[ -r "$deploy_env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$deploy_env"
  set +a
fi

ssh_key="${TRADA_DEPLOY_SSH_KEY:-$server_info_dir/keys/default.pem}"
remote="${TRADA_DEPLOY_REMOTE:-}"
remote_root="${TRADA_DEPLOY_REMOTE_ROOT:-}"
ssh_port="${TRADA_DEPLOY_SSH_PORT:-22}"
nginx_config="${TRADA_DEPLOY_NGINX_CONFIG:-$server_info_dir/trada/nginx-trada-dual-app.conf}"
passauth_web_root="${TRADA_PASSAUTH_WEB_ROOT:-}"
trada_selector_root="${TRADA_SELECTOR_WEB_ROOT:-}"
formdesk_web_root="${TRADA_FORMDESK_WEB_ROOT:-}"
seal_web_root="${TRADA_SEAL_WEB_ROOT:-}"
passauth_env_file="${TRADA_PASSAUTH_ENV_FILE:-}"
passauth_data_dir="${TRADA_PASSAUTH_DATA_DIR:-}"
formdesk_sqlite_path="${TRADA_FORMDESK_SQLITE_PATH:-}"
formdesk_auth_bridge_env_file="${TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE:-}"
formdesk_data_dir="${TRADA_FORMDESK_DATA_DIR:-}"
seal_sqlite_path="${TRADA_SEAL_SQLITE_PATH:-}"
seal_storage_dir="${TRADA_SEAL_STORAGE_DIR:-}"
seal_auth_bridge_env_file="${TRADA_SEAL_AUTH_BRIDGE_ENV_FILE:-}"
nginx_site="${TRADA_NGINX_SITE:-}"
nginx_site_bak="${nginx_site}.bak"
ssh_args=(-i "$ssh_key" -p "$ssh_port")

single_quote() {
  printf "'%s'" "${1//\'/\'\\\'\'}"
}

rsync_ssh_cmd="ssh -i $(single_quote "$ssh_key") -p $(single_quote "$ssh_port")"

require_value() {
  local name="$1"
  local value="$2"

  if [[ -z "$value" ]]; then
    echo "$name is required. Put it in $deploy_env or export it before running." >&2
    exit 1
  fi
}

require_value TRADA_DEPLOY_REMOTE "$remote"
require_value TRADA_DEPLOY_REMOTE_ROOT "$remote_root"
require_value TRADA_PASSAUTH_WEB_ROOT "$passauth_web_root"
require_value TRADA_SELECTOR_WEB_ROOT "$trada_selector_root"
require_value TRADA_FORMDESK_WEB_ROOT "$formdesk_web_root"
require_value TRADA_SEAL_WEB_ROOT "$seal_web_root"
require_value TRADA_PASSAUTH_ENV_FILE "$passauth_env_file"
require_value TRADA_PASSAUTH_DATA_DIR "$passauth_data_dir"
require_value TRADA_FORMDESK_SQLITE_PATH "$formdesk_sqlite_path"
require_value TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE "$formdesk_auth_bridge_env_file"
require_value TRADA_FORMDESK_DATA_DIR "$formdesk_data_dir"
require_value TRADA_SEAL_SQLITE_PATH "$seal_sqlite_path"
require_value TRADA_SEAL_STORAGE_DIR "$seal_storage_dir"
require_value TRADA_SEAL_AUTH_BRIDGE_ENV_FILE "$seal_auth_bridge_env_file"
require_value TRADA_NGINX_SITE "$nginx_site"

if [[ ! -r "$ssh_key" ]]; then
  echo "Deploy SSH key is not readable: $ssh_key" >&2
  exit 1
fi

if [[ ! -r "$nginx_config" ]]; then
  echo "Deploy Nginx config is not readable: $nginx_config" >&2
  exit 1
fi

tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

git archive --format=tar HEAD | tar -xf - -C "$tmpdir"
cp "$nginx_config" "$tmpdir/docs/ops/nginx-trada-dual-app.conf"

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
sudo rsync -a --delete frontend/apps/platform/dist/ '$passauth_web_root/'
sudo install -d '$trada_selector_root'
sudo rsync -a --delete frontend/apps/platform/static/ '$trada_selector_root/'
sudo tee /etc/systemd/system/passauth.service >/dev/null <<'PASSAUTH_UNIT'
[Unit]
Description=PassAuth API
After=network.target

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$remote_root
EnvironmentFile=$passauth_env_file
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm --workspace ./backend/apps/platform run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=$passauth_data_dir /tmp

[Install]
WantedBy=multi-user.target
PASSAUTH_UNIT
preflight_passauth_production_env() {
  sudo bash -c 'set -euo pipefail
env_file="\$1"
remote_root="\$2"
if [ ! -r "\$env_file" ]; then
  echo "PassAuth production env file is not readable: \$env_file" >&2
  exit 1
fi
set -a
source "\$env_file"
set +a
if [ "\${NODE_ENV:-production}" != "production" ]; then
  echo "PassAuth production env file must omit NODE_ENV or set NODE_ENV=production" >&2
  exit 1
fi
export NODE_ENV=production
cd "\$remote_root"
node --input-type=module <<NODE
import { loadPlatformConfig } from "./backend/apps/platform/dist-server/server/env.js";

const config = loadPlatformConfig(process.env, process.cwd());
if (!config.secureSessionCookie) {
  throw new Error("PassAuth production preflight failed: PLATFORM_SESSION_COOKIE_SECURE must be true or omitted");
}
if (config.trustProxy === false) {
  throw new Error("PassAuth production preflight failed: PLATFORM_TRUST_PROXY must trust the TLS reverse proxy");
}
NODE
' bash '$passauth_env_file' '$remote_root'
}
preflight_passauth_production_env
sudo systemctl daemon-reload
sudo systemctl restart passauth
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./frontend/apps/formdesk run build
sudo rsync -a --delete frontend/apps/formdesk/dist/ '$formdesk_web_root/'
sudo tee /etc/systemd/system/formdesk.service >/dev/null <<'FORMDESK_UNIT'
[Unit]
Description=FormDesk API
After=network.target passauth.service
Wants=passauth.service

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$remote_root
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8791
Environment=SQLITE_PATH=$formdesk_sqlite_path
Environment=SESSION_COOKIE_NAME=formdesk_session
Environment=SESSION_COOKIE_PATH=/
Environment=SESSION_COOKIE_SECURE=true
Environment=CHROME_BIN=/usr/bin/google-chrome
EnvironmentFile=-$formdesk_auth_bridge_env_file
ExecStart=/usr/bin/npm --workspace ./backend/apps/formdesk run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=$formdesk_data_dir /tmp

[Install]
WantedBy=multi-user.target
FORMDESK_UNIT
sudo systemctl daemon-reload
sudo systemctl restart formdesk
echo 'Deploy risk: FormDesk login smoke test required after Secure cookie cutover behind Nginx TLS.'
npm --workspace ./backend/apps/seal run build
npm --workspace ./frontend/apps/seal run build
if ! command -v soffice >/dev/null 2>&1; then
  sudo apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y libreoffice-writer
fi
sudo rsync -a --delete frontend/apps/seal/dist/ '$seal_web_root/'
sudo install -d -o ubuntu -g ubuntu '$(dirname "$seal_sqlite_path")' '$seal_storage_dir'
sudo install -d -m 0750 '$(dirname "$seal_auth_bridge_env_file")'
if [ ! -s '$seal_auth_bridge_env_file' ]; then
  sudo awk -F= '/^TRADA_INTERNAL_TOKEN=/{print; found=1} END{if(!found) exit 1}' '$passauth_env_file' | sudo tee '$seal_auth_bridge_env_file' >/dev/null
  sudo chmod 600 '$seal_auth_bridge_env_file'
  sudo chown root:root '$seal_auth_bridge_env_file'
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
WorkingDirectory=$remote_root
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8792
Environment=SQLITE_PATH=$seal_sqlite_path
Environment=SEAL_STORAGE_DIR=$seal_storage_dir
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
Environment=SESSION_COOKIE_PATH=/
Environment=LIBREOFFICE_BIN=/usr/bin/soffice
EnvironmentFile=-$seal_auth_bridge_env_file
ExecStart=/usr/bin/npm --workspace ./backend/apps/seal run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=$(dirname "$seal_sqlite_path") $seal_storage_dir /tmp

[Install]
WantedBy=multi-user.target
SEAL_UNIT
sudo systemctl daemon-reload
sudo systemctl restart seal
cd '$remote_root/backend/apps/stoka'
sudo docker compose --env-file .env up -d --build
cd '$remote_root'
sudo cp -f '$nginx_site' '$nginx_site_bak' 2>/dev/null || true
sudo cp docs/ops/nginx-trada-dual-app.conf '$nginx_site'
if ! sudo nginx -t; then
  echo 'nginx config test failed; restoring previous config and aborting deploy' >&2
  sudo cp -f '$nginx_site_bak' '$nginx_site' 2>/dev/null || true
  exit 1
fi
sudo systemctl reload nginx
"
