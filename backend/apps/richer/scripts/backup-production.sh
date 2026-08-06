#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" -ne 2 ]]; then
  echo 'Usage: backup-production.sh <env-file> <destination-directory>' >&2
  exit 2
fi

env_file="$1"
destination="$2"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_root="$(cd "$script_dir/.." && pwd)"

[[ -r "$env_file" && ! -L "$env_file" ]] || { echo 'Richer backup env file must be a readable regular file.' >&2; exit 2; }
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
  echo 'Richer backup refuses a database name or user that does not identify Richer.' >&2
  exit 2
}
for entry in "RICHER_STORAGE_DIR:$storage_dir" "RICHER_BACKUP_DIR:$backup_root" "destination:$destination"; do
  name="${entry%%:*}"
  value="${entry#*:}"
  [[ "$value" == /* && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || {
    echo "$name must be an absolute path without control characters." >&2
    exit 2
  }
done
[[ -d "$storage_dir" && ! -L "$storage_dir" ]] || { echo 'Richer attachment storage must be a real directory.' >&2; exit 2; }

backup_root_real="$(realpath "$backup_root")"
destination_parent="$(realpath "$(dirname "$destination")")"
[[ "$destination_parent" == "$backup_root_real" || "$destination_parent" == "$backup_root_real/"* ]] || {
  echo 'Richer backup destination must stay below RICHER_BACKUP_DIR.' >&2
  exit 2
}
[[ ! -e "$destination" && ! -L "$destination" ]] || { echo 'Richer backup destination already exists.' >&2; exit 2; }

backup_id="$(basename "$destination")"
[[ "$backup_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$ ]] || { echo 'Richer backup destination name is not a valid backup ID.' >&2; exit 2; }
stage="$(dirname "$destination")/.${backup_id}.stage.$$"
[[ ! -e "$stage" && ! -L "$stage" ]] || { echo 'Richer backup stage already exists.' >&2; exit 2; }
install -d -m 700 -- "$stage"
cleanup_stage() { rm -rf -- "$stage"; }
trap cleanup_stage EXIT

compose=(docker compose -p "$compose_project" --env-file "$env_file" -f "$app_root/docker-compose.yml")
"${compose[@]}" config --quiet
"${compose[@]}" ps --status running postgres | grep -q postgres || {
  echo 'Richer PostgreSQL container is not running.' >&2
  exit 1
}

# pg_dump takes one transactionally consistent snapshot. serializable-deferrable
# is stricter than its normal repeatable-read snapshot and avoids blocking writers.
umask 077
"${compose[@]}" exec -T postgres pg_dump \
  --format=custom \
  --compress=6 \
  --no-owner \
  --no-privileges \
  --serializable-deferrable \
  -U "$database_user" \
  -d "$database_name" > "$stage/database.dump"
chmod 600 "$stage/database.dump"
"${compose[@]}" exec -T postgres pg_restore --list < "$stage/database.dump" >/dev/null

node "$script_dir/backup-manifest.mjs" inventory \
  --storage "$storage_dir" \
  --output "$stage/attachments-before.json" >/dev/null
tar --create --file "$stage/attachments.tar" --directory "$storage_dir" .
chmod 600 "$stage/attachments.tar"
node "$script_dir/backup-manifest.mjs" inventory \
  --storage "$storage_dir" \
  --output "$stage/attachments-manifest.json" >/dev/null
cmp -s "$stage/attachments-before.json" "$stage/attachments-manifest.json" || {
  echo 'Richer attachments changed while the archive was being created; retry the backup.' >&2
  exit 1
}
rm -f -- "$stage/attachments-before.json"

node "$script_dir/backup-manifest.mjs" finalize \
  --directory "$stage" \
  --backup-id "$backup_id" >/dev/null
node "$script_dir/backup-manifest.mjs" verify --directory "$stage" >/dev/null
mv -- "$stage" "$destination"
trap - EXIT
echo "Verified Richer backup created: $destination"
