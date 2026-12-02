#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -ne 2 ]]; then
  echo 'Usage: restore-production.sh <env-file> <backup-directory>' >&2
  exit 2
fi

env_file="$1"
backup_dir="$2"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_root="$(cd "$script_dir/.." && pwd)"
[[ -r "$env_file" && ! -L "$env_file" ]] || { echo 'Richer restore env file must be a readable regular file.' >&2; exit 2; }
set -a
# shellcheck disable=SC1090
source "$env_file"
set +a

compose_project="${RICHER_COMPOSE_PROJECT:-richer}"
database_name="${RICHER_DATABASE_NAME:-richer}"
database_user="${RICHER_DATABASE_USER:-richer_app}"
storage_dir="${RICHER_STORAGE_DIR:-}"
backup_root="${RICHER_BACKUP_DIR:-}"

[[ "$database_name" == *richer* && "$database_user" == *richer* ]] || {
  echo 'Richer restore refuses a database name or user that does not identify Richer.' >&2
  exit 2
}
for entry in "RICHER_STORAGE_DIR:$storage_dir" "RICHER_BACKUP_DIR:$backup_root" "backup-directory:$backup_dir"; do
  name="${entry%%:*}"
  value="${entry#*:}"
  [[ "$value" == /* && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || {
    echo "$name must be an absolute path without control characters." >&2
    exit 2
  }
done
[[ -d "$backup_dir" && ! -L "$backup_dir" ]] || { echo 'Richer restore backup must be a real directory.' >&2; exit 2; }
[[ -d "$storage_dir" && ! -L "$storage_dir" ]] || { echo 'Richer attachment storage must be a real directory.' >&2; exit 2; }

backup_root_real="$(realpath "$backup_root")"
backup_dir_real="$(realpath "$backup_dir")"
[[ "$backup_dir_real" == "$backup_root_real/"* ]] || { echo 'Richer restore backup must stay below RICHER_BACKUP_DIR.' >&2; exit 2; }

manifest_json="$(node "$script_dir/backup-manifest.mjs" verify --directory "$backup_dir")"
backup_id="$(node -e 'const value=JSON.parse(process.argv[1]); process.stdout.write(value.backupId)' "$manifest_json")"
expected_confirmation="RESTORE_RICHER:$backup_id"
[[ "${RICHER_RESTORE_CONFIRM:-}" == "$expected_confirmation" ]] || {
  echo "Set RICHER_RESTORE_CONFIRM=$expected_confirmation to authorize this restore." >&2
  exit 2
}

compose=(docker compose -p "$compose_project" --env-file "$env_file" -f "$app_root/docker-compose.yml" -f "$app_root/../../../docs/ops/postgres-logging.override.yml")
"${compose[@]}" config --quiet
"${compose[@]}" ps --status running postgres | grep -q postgres || {
  echo 'Richer PostgreSQL container is not running.' >&2
  exit 1
}
"${compose[@]}" exec -T postgres pg_restore --list < "$backup_dir/database.dump" >/dev/null

restore_token="$(date -u +%Y%m%dT%H%M%SZ)-$$"
pre_restore="$backup_root/pre-restore-$restore_token"
"$script_dir/backup-production.sh" "$env_file" "$pre_restore"

storage_parent="$(dirname "$storage_dir")"
storage_name="$(basename "$storage_dir")"
stage="$storage_parent/.${storage_name}.restore-$restore_token"
old_storage="$pre_restore/attachments-live-before-restore"
[[ ! -e "$stage" && ! -L "$stage" && ! -e "$old_storage" && ! -L "$old_storage" ]] || {
  echo 'Richer restore staging target already exists.' >&2
  exit 2
}
install -d -m 700 -- "$stage"
tar --extract --file "$backup_dir/attachments.tar" --directory "$stage" --no-same-owner --no-same-permissions
node "$script_dir/backup-manifest.mjs" verify-storage \
  --storage "$stage" \
  --manifest "$backup_dir/attachments-manifest.json" >/dev/null
node "$script_dir/backup-manifest.mjs" harden-storage \
  --storage "$stage" >/dev/null

RICHER_SYSTEMD_SERVICE="${RICHER_SYSTEMD_SERVICE:-trada-richer.service}"

database_restored=0
attachments_swapped=0
restore_complete=0
handle_exit() {
  status="$?"
  trap - EXIT
  if [[ "$restore_complete" != 1 ]]; then
    if [[ "$attachments_swapped" == 1 && -d "$old_storage" ]]; then
      if [[ -e "$storage_dir" && ! -L "$storage_dir" ]]; then
        mv -- "$storage_dir" "$pre_restore/attachments-failed-restore" || true
      fi
      if [[ ! -e "$storage_dir" && ! -L "$storage_dir" ]]; then
        mv -- "$old_storage" "$storage_dir" || true
      fi
    fi
    rm -rf -- "$stage"
    systemctl stop "$RICHER_SYSTEMD_SERVICE" >/dev/null 2>&1 || true
    if [[ "$database_restored" == 1 ]]; then
      echo "Restore did not finish. Richer remains stopped; verified pre-restore backup: $pre_restore" >&2
    fi
  fi
  exit "$status"
}
trap handle_exit EXIT

systemctl stop "$RICHER_SYSTEMD_SERVICE"
"${compose[@]}" exec -T postgres pg_restore \
  --clean \
  --if-exists \
  --single-transaction \
  --no-owner \
  --no-privileges \
  -U "$database_user" \
  -d "$database_name" < "$backup_dir/database.dump"
database_restored=1

mv -- "$storage_dir" "$old_storage"
attachments_swapped=1
mv -- "$stage" "$storage_dir"
systemctl start "$RICHER_SYSTEMD_SERVICE"

for attempt in $(seq 1 30); do
  if curl -fsS --connect-timeout 2 --max-time 5 "http://127.0.0.1:${RICHER_PORT:-8795}/api/health" >/dev/null; then
    attachments_swapped=0
    restore_complete=1
    trap - EXIT
    echo "Richer restore completed. Pre-restore recovery backup retained: $pre_restore"
    exit 0
  fi
  [[ "$attempt" == 30 ]] || sleep 1
done
echo 'Richer did not become healthy after restore.' >&2
exit 1
