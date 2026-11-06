#!/usr/bin/env bash
set -euo pipefail

reviewed_full_receipt=""
if [[ "$#" -ge 2 && "${@: -2:1}" == --reviewed-full ]]; then
  reviewed_full_receipt="${@: -1:1}"
  retained_argument_count=$(( $# - 2 ))
  set -- "${@:1:retained_argument_count}"
fi

# Optional artifact arguments are explicit and must remain together at the end.
prebuilt_requested=0
prebuilt_images_dir=""
prebuilt_apps_dir=""
prebuilt_manifest_sha=""
if [[ "$#" -ge 6 && ( "${@: -4:1}" == --prebuilt-images || "${@: -4:1}" == --prebuilt-apps ) && "${@: -2:1}" == --prebuilt-manifest-sha256 ]]; then
  prebuilt_requested=1
  if [[ "${@: -4:1}" == --prebuilt-apps ]]; then prebuilt_apps_dir="${@: -3:1}"; prebuilt_requested=2; else prebuilt_images_dir="${@: -3:1}"; fi
  prebuilt_manifest_sha="${@: -1:1}"
  retained_argument_count=$(( $# - 4 ))
  set -- "${@:1:retained_argument_count}"
fi

deploy_usage='Usage: npm run deploy:production -- --confirm-production-head <full-current-HEAD-sha> [--full | (--folio-read-model | --folio-primary | --tools-only) [--recover-failed-commit <failed-full-sha>] | --app <app>] [--prebuilt-apps <frontend-bundle-directory> | --prebuilt-images <bundle-directory> --prebuilt-manifest-sha256 <trusted-sha256>]'

if [[ "${1:-}" != "--confirm-production-head" || !( "$#" -eq 2 || ( "$#" -eq 3 && ( "${3:-}" == --full || "${3:-}" == --folio-read-model || "${3:-}" == --folio-primary || "${3:-}" == --tools-only ) ) || ( "$#" -eq 4 && "${3:-}" == --app && "${4:-}" =~ ^(passauth|formdesk|stoka|seal|expenses|richer|calculator|folio|buttercheck|label)$ ) || ( "$#" -eq 5 && ( "${3:-}" == --folio-read-model || "${3:-}" == --folio-primary || "${3:-}" == --tools-only ) && "${4:-}" == --recover-failed-commit && "${5:-}" =~ ^[a-f0-9]{40}$ ) ) ]]; then
  echo "Production deployment requires an explicit, exact commit confirmation." >&2
  echo "$deploy_usage" >&2
  exit 2
fi

confirmed_head="$2"
requested_release_mode="${3:-auto}"
requested_app_scope=""
if [[ "$requested_release_mode" == --app ]]; then requested_app_scope="${4:-}"; fi
requested_recovery_commit="${5:-}"
if [[ -n "$reviewed_full_receipt" ]]; then
  [[ ( "$requested_release_mode" == --full || "$requested_release_mode" == --folio-read-model || "$requested_release_mode" == --folio-primary ) && -z "$requested_recovery_commit" && "$prebuilt_requested" == 0 && -f "$reviewed_full_receipt" && ! -L "$reviewed_full_receipt" ]] || { echo 'Reviewed full release requires a regular receipt and an explicit full or read-model mode.' >&2; exit 2; }
fi
if [[ -n "$reviewed_full_receipt" ]]; then
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1])); const mode=process.argv[2]; if ((r.purpose === "forward-migration" && mode !== "--folio-read-model") || (r.purpose === "folio-primary" && mode !== "--folio-primary")) process.exit(1)' "$reviewed_full_receipt" "$requested_release_mode" || { echo 'Reviewed receipt purpose and release mode mismatch.' >&2; exit 2; }
fi
if [[ "$requested_release_mode" == --folio-primary && -z "$requested_recovery_commit" ]]; then
  [[ -n "$reviewed_full_receipt" ]] || { echo 'Primary cutover requires its reviewed full receipt.' >&2; exit 2; }
  node --input-type=module -e 'import{readFileSync}from"node:fs";const r=JSON.parse(readFileSync(process.argv[1],"utf8"));if(r.schemaVersion!==2||r.purpose!=="folio-primary")process.exit(1)' "$reviewed_full_receipt" || { echo 'Primary cutover receipt purpose mismatch.' >&2; exit 2; }
fi
if [[ "$prebuilt_requested" == 1 ]]; then
  [[ "$requested_release_mode" == --full || "$requested_release_mode" == --folio-read-model || ( "$requested_release_mode" == --app && "$requested_app_scope" =~ ^(stoka|richer)$ ) ]] || { echo 'Prebuilt images require explicit full or read-model release.' >&2; exit 2; }
  [[ "$prebuilt_manifest_sha" =~ ^[0-9a-f]{64}$ && -d "$prebuilt_images_dir" && ! -L "$prebuilt_images_dir" ]] || { echo 'Invalid prebuilt directory or trusted manifest digest.' >&2; exit 2; }
fi
if [[ "$prebuilt_requested" == 2 ]]; then
  [[ "$requested_release_mode" == auto || "$requested_release_mode" == --app ]] || { echo 'Prebuilt Apps require a scoped frontend/App release.' >&2; exit 2; }
  [[ "$prebuilt_manifest_sha" =~ ^[a-f0-9]{64}$ && -d "$prebuilt_apps_dir" && ! -L "$prebuilt_apps_dir" ]] || { echo 'Invalid prebuilt Apps bundle or trusted digest.' >&2; exit 2; }
fi
if [[ ! "$confirmed_head" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Production deployment confirmation must be a full 40-character lowercase commit SHA." >&2
  echo "$deploy_usage" >&2
  exit 2
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

current_head="$(git rev-parse --verify 'HEAD^{commit}')"
if [[ "$confirmed_head" != "$current_head" ]]; then
  echo "Production deployment confirmation does not match the current HEAD." >&2
  echo "Confirmed: $confirmed_head" >&2
  echo "Current:   $current_head" >&2
  exit 2
fi

tmpdir="$(mktemp -d)"
control_tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir" "$control_tmpdir"' EXIT
git archive --format=tar "$confirmed_head" | tar -xf - -C "$tmpdir"

archive_ops_root="$tmpdir/trada/tooling/scripts/ops"
archive_release_root="$tmpdir/trada/tooling/scripts/release"
working_ops_root="trada/tooling/scripts/ops"

verify_archived_deploy_file() {
  local archived_file="$1"
  local working_file="$2"
  local label="$3"
  if [[ ! -r "$archived_file" ]]; then
    echo "Confirmed commit does not contain $working_file; commit it before deployment." >&2
    exit 1
  fi
  if ! cmp -s "$archived_file" "$working_file"; then
    echo "Working-tree $label differs from the confirmed commit; commit or discard it before deployment." >&2
    exit 1
  fi
}

verify_archived_deploy_file \
  "$archive_ops_root/deploy-production.sh" \
  "$working_ops_root/deploy-production.sh" \
  "deploy launcher"
verify_archived_deploy_file \
  "$archive_ops_root/deploy-production-remote.sh" \
  "$working_ops_root/deploy-production-remote.sh" \
  "deploy controller"

deployment_helpers=(
  prebuilt-container-bundle.py
  ../verification-dependencies.mjs
  release-dependency-context.mjs
  frontend-release-plan.mjs
  frontend-release-artifacts.mjs
  frontend-release-build.mjs
  deploy-frontend-remote.sh
  app-release-plan.mjs
  reviewed-full-receipt.mjs
  reviewed-migration-release.mjs
  reviewed-migration-loader.mjs
  app-release-bundle.mjs
  app-release-build.mjs
  app-release-runtime.mjs
  container-runtime-proof.mjs
  app-release-schema.mjs
  tooling-release-state.mjs
  create-app-maintenance-nginx.mjs
  deploy-app-remote.sh
  create-deploy-backups.mjs
  prepare-capability-env.mjs
  verify-release-coverage.mjs
  release-coverage.json
  backup-integrity.mjs
  verify-forward-compatible-schema.mjs
  forward-schema-folio.mjs
  forward-schema-sql.mjs
  forward-schema-sqlite.mjs
  forward-schema-stoka.mjs
  forward-schema-typescript-analysis.mjs
  forward-schema-typescript-bindings.mjs
  create-trada-maintenance-nginx.mjs
  verify-preserved-nginx-locations.mjs
  install-nginx-config.sh
  passauth-production-preflight.mjs
  feishu-identity-storage.mjs
  feishu-identity-lifecycle.mjs
  bootstrap-feishu-identity.mjs
  expenses-production-preflight.mjs
  folio-production-preflight.mjs
  folio-read-model-cutover.mjs
  folio-read-model-deploy.sh
  folio-release-retention.mjs
  stoka-projection-lock.py
  folio-read-model-probe.mjs
  public-static-files.mjs
  folio-runtime-fence.mjs
)
for deployment_helper in "${deployment_helpers[@]}"; do
  verify_archived_deploy_file \
    "$archive_ops_root/$deployment_helper" \
    "$working_ops_root/$deployment_helper" \
    "deployment helper $deployment_helper"
done
verify_archived_deploy_file \
  "$archive_release_root/resolve-release-metadata.mjs" \
  "trada/tooling/scripts/release/resolve-release-metadata.mjs" \
  "release metadata helper resolve-release-metadata.mjs"

# Check the confirmed source snapshot before reading credentials or contacting a host.
node "$archive_ops_root/verify-release-coverage.mjs" "$tmpdir"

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
expenses_web_root="${TRADA_EXPENSES_WEB_ROOT:-}"
richer_web_root="${TRADA_RICHER_WEB_ROOT:-}"
calculator_web_root="${TRADA_CALCULATOR_WEB_ROOT:-/var/www/calculator}"
folio_web_root="${TRADA_FOLIO_WEB_ROOT:-/var/www/folio}"
buttercheck_web_root="${TRADA_BUTTERCHECK_WEB_ROOT:-/var/www/buttercheck}"
label_web_root="${TRADA_LABEL_WEB_ROOT:-/var/www/label}"
stoka_static_parent="${TRADA_STOKA_STATIC_PARENT:-}"
# Compatibility hints only: the remote preflight refuses surviving retired artifacts.
fapiaorule_web_root="${TRADA_FAPIAORULE_WEB_ROOT:-}"
passauth_env_file="${TRADA_PASSAUTH_ENV_FILE:-}"
passauth_data_dir="${TRADA_PASSAUTH_DATA_DIR:-}"
formdesk_sqlite_path="${TRADA_FORMDESK_SQLITE_PATH:-}"
formdesk_auth_bridge_env_file="${TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE:-}"
formdesk_data_dir="${TRADA_FORMDESK_DATA_DIR:-}"
seal_sqlite_path="${TRADA_SEAL_SQLITE_PATH:-}"
seal_storage_dir="${TRADA_SEAL_STORAGE_DIR:-}"
seal_auth_bridge_env_file="${TRADA_SEAL_AUTH_BRIDGE_ENV_FILE:-}"
expenses_sqlite_path="${TRADA_EXPENSES_SQLITE_PATH:-}"
expenses_storage_dir="${TRADA_EXPENSES_STORAGE_DIR:-$(dirname "$expenses_sqlite_path")/uploads}"
expenses_env_file="${TRADA_EXPENSES_ENV_FILE:-}"
richer_env_file="${TRADA_RICHER_ENV_FILE:-}"
richer_storage_dir="${TRADA_RICHER_STORAGE_DIR:-}"
richer_backup_dir="${TRADA_RICHER_BACKUP_DIR:-}"
calculator_sqlite_path="${TRADA_CALCULATOR_SQLITE_PATH:-/var/lib/calculator/calculator.sqlite}"
folio_sqlite_path="${TRADA_FOLIO_SQLITE_PATH:-/var/lib/folio/folio.sqlite}"
label_sqlite_path="${TRADA_LABEL_SQLITE_PATH:-/var/lib/label/label.sqlite}"
buttercheck_sqlite_path="${TRADA_BUTTERCHECK_SQLITE_PATH:-/var/lib/buttercheck/buttercheck-permissions.sqlite}"
fapiaorule_sqlite_path="${TRADA_FAPIAORULE_SQLITE_PATH:-}"
fapiaorule_storage_dir="${TRADA_FAPIAORULE_STORAGE_DIR:-}"
if [[ -z "$fapiaorule_storage_dir" && -n "$fapiaorule_sqlite_path" ]]; then
  fapiaorule_storage_dir="$(dirname "$fapiaorule_sqlite_path")/uploads"
fi
nginx_site="${TRADA_NGINX_SITE:-}"
nginx_site_bak="${nginx_site}.bak"
public_origin="${TRADA_PUBLIC_ORIGIN:-}"
public_origin="${public_origin%/}"
health_attempts="${TRADA_HEALTH_ATTEMPTS:-30}"
ssh_args=(-i "$ssh_key" -p "$ssh_port" -o ServerAliveInterval=30 -o ServerAliveCountMax=6)

require_value() {
  local name="$1"
  local value="$2"

  if [[ -z "$value" ]]; then
    echo "$name is required. Put it in $deploy_env or export it before running." >&2
    exit 1
  fi
}

require_absolute_remote_path() {
  local name="$1"
  local value="$2"
  if [[ "$value" != /* || "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
    echo "$name must be an absolute path without control characters." >&2
    exit 1
  fi
}

encode_arg() {
  printf '%s' "$1" | base64 | tr -d '\n'
}

wait_for_public_status() {
  local name="$1"
  local url="$2"
  local expected_status="${3:-200}"
  local status=""
  local curl_status=0

  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if status="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "$url")"; then
      curl_status=0
    else
      curl_status=$?
    fi

    if [[ "$curl_status" == "0" && "$status" == "$expected_status" ]]; then
      return 0
    fi

    if ((attempt < health_attempts)); then
      sleep 1
    fi
  done

  echo "Public smoke failed for $name at $url; expected [$expected_status], got ${status:-request-error} (curl exit $curl_status)" >&2
  return 1
}

wait_for_public_redirect() {
  local name="$1"
  local url="$2"
  local expected_location="$3"
  local result=""
  local curl_status=0

  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if result="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-redirs 0 --connect-timeout 2 --max-time 5 "$url")"; then
      curl_status=0
    else
      curl_status=$?
    fi

    if [[ "$curl_status" == "0" && "$result" == "308 $expected_location" ]]; then
      return 0
    fi

    if ((attempt < health_attempts)); then
      sleep 1
    fi
  done

  echo "Public redirect check failed for $name at $url; expected [308 $expected_location], got ${result:-request-error} (curl exit $curl_status)" >&2
  return 1
}

require_value TRADA_DEPLOY_REMOTE "$remote"
require_value TRADA_DEPLOY_REMOTE_ROOT "$remote_root"
require_value TRADA_PASSAUTH_WEB_ROOT "$passauth_web_root"
require_value TRADA_SELECTOR_WEB_ROOT "$trada_selector_root"
require_value TRADA_FORMDESK_WEB_ROOT "$formdesk_web_root"
require_value TRADA_SEAL_WEB_ROOT "$seal_web_root"
require_value TRADA_EXPENSES_WEB_ROOT "$expenses_web_root"
require_value TRADA_RICHER_WEB_ROOT "$richer_web_root"
require_value TRADA_CALCULATOR_WEB_ROOT "$calculator_web_root"
require_value TRADA_FOLIO_WEB_ROOT "$folio_web_root"
require_value TRADA_BUTTERCHECK_WEB_ROOT "$buttercheck_web_root"
require_value TRADA_LABEL_WEB_ROOT "$label_web_root"
require_value TRADA_STOKA_STATIC_PARENT "$stoka_static_parent"
require_value TRADA_PASSAUTH_ENV_FILE "$passauth_env_file"
require_value TRADA_PASSAUTH_DATA_DIR "$passauth_data_dir"
require_value TRADA_FORMDESK_SQLITE_PATH "$formdesk_sqlite_path"
require_value TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE "$formdesk_auth_bridge_env_file"
require_value TRADA_FORMDESK_DATA_DIR "$formdesk_data_dir"
require_value TRADA_SEAL_SQLITE_PATH "$seal_sqlite_path"
require_value TRADA_SEAL_STORAGE_DIR "$seal_storage_dir"
require_value TRADA_SEAL_AUTH_BRIDGE_ENV_FILE "$seal_auth_bridge_env_file"
require_value TRADA_EXPENSES_SQLITE_PATH "$expenses_sqlite_path"
require_value TRADA_EXPENSES_ENV_FILE "$expenses_env_file"
require_value TRADA_RICHER_ENV_FILE "$richer_env_file"
require_value TRADA_RICHER_STORAGE_DIR "$richer_storage_dir"
require_value TRADA_RICHER_BACKUP_DIR "$richer_backup_dir"
require_value TRADA_CALCULATOR_SQLITE_PATH "$calculator_sqlite_path"
require_value TRADA_FOLIO_SQLITE_PATH "$folio_sqlite_path"
require_value TRADA_LABEL_SQLITE_PATH "$label_sqlite_path"
require_value TRADA_BUTTERCHECK_SQLITE_PATH "$buttercheck_sqlite_path"
require_value TRADA_NGINX_SITE "$nginx_site"
require_value TRADA_PUBLIC_ORIGIN "$public_origin"

if [[ ! "$remote" =~ ^([A-Za-z_][A-Za-z0-9._-]*@)?([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])$ ]]; then
  echo "TRADA_DEPLOY_REMOTE must be a plain user@host or host value; option-like or shell content is forbidden." >&2
  exit 1
fi

for remote_path_entry in \
  "TRADA_DEPLOY_REMOTE_ROOT:$remote_root" \
  "TRADA_PASSAUTH_WEB_ROOT:$passauth_web_root" \
  "TRADA_SELECTOR_WEB_ROOT:$trada_selector_root" \
  "TRADA_FORMDESK_WEB_ROOT:$formdesk_web_root" \
  "TRADA_SEAL_WEB_ROOT:$seal_web_root" \
  "TRADA_EXPENSES_WEB_ROOT:$expenses_web_root" \
  "TRADA_RICHER_WEB_ROOT:$richer_web_root" \
  "TRADA_CALCULATOR_WEB_ROOT:$calculator_web_root" \
  "TRADA_FOLIO_WEB_ROOT:$folio_web_root" \
  "TRADA_BUTTERCHECK_WEB_ROOT:$buttercheck_web_root" \
  "TRADA_LABEL_WEB_ROOT:$label_web_root" \
  "TRADA_STOKA_STATIC_PARENT:$stoka_static_parent" \
  "TRADA_PASSAUTH_ENV_FILE:$passauth_env_file" \
  "TRADA_PASSAUTH_DATA_DIR:$passauth_data_dir" \
  "TRADA_FORMDESK_SQLITE_PATH:$formdesk_sqlite_path" \
  "TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE:$formdesk_auth_bridge_env_file" \
  "TRADA_FORMDESK_DATA_DIR:$formdesk_data_dir" \
  "TRADA_SEAL_SQLITE_PATH:$seal_sqlite_path" \
  "TRADA_SEAL_STORAGE_DIR:$seal_storage_dir" \
  "TRADA_SEAL_AUTH_BRIDGE_ENV_FILE:$seal_auth_bridge_env_file" \
  "TRADA_EXPENSES_SQLITE_PATH:$expenses_sqlite_path" \
  "TRADA_EXPENSES_STORAGE_DIR:$expenses_storage_dir" \
  "TRADA_EXPENSES_ENV_FILE:$expenses_env_file" \
  "TRADA_RICHER_ENV_FILE:$richer_env_file" \
  "TRADA_RICHER_STORAGE_DIR:$richer_storage_dir" \
  "TRADA_RICHER_BACKUP_DIR:$richer_backup_dir" \
  "TRADA_CALCULATOR_SQLITE_PATH:$calculator_sqlite_path" \
  "TRADA_FOLIO_SQLITE_PATH:$folio_sqlite_path" \
  "TRADA_LABEL_SQLITE_PATH:$label_sqlite_path" \
  "TRADA_BUTTERCHECK_SQLITE_PATH:$buttercheck_sqlite_path" \
  "TRADA_NGINX_SITE:$nginx_site"; do
  require_absolute_remote_path "${remote_path_entry%%:*}" "${remote_path_entry#*:}"
done

for optional_remote_path_entry in \
  "TRADA_FAPIAORULE_WEB_ROOT:$fapiaorule_web_root" \
  "TRADA_FAPIAORULE_SQLITE_PATH:$fapiaorule_sqlite_path" \
  "TRADA_FAPIAORULE_STORAGE_DIR:$fapiaorule_storage_dir"; do
  if [[ -n "${optional_remote_path_entry#*:}" ]]; then
    require_absolute_remote_path "${optional_remote_path_entry%%:*}" "${optional_remote_path_entry#*:}"
  fi
done

if [[ "$public_origin" != https://* ]]; then
  echo "TRADA_PUBLIC_ORIGIN must use https:// for normal-TLS smoke checks." >&2
  exit 1
fi

if [[ ! "$health_attempts" =~ ^[1-9][0-9]*$ ]]; then
  echo "TRADA_HEALTH_ATTEMPTS must be a positive integer." >&2
  exit 1
fi

if [[ ! "$ssh_port" =~ ^[1-9][0-9]*$ || "$ssh_port" -gt 65535 ]]; then
  echo "TRADA_DEPLOY_SSH_PORT must be an integer from 1 to 65535." >&2
  exit 1
fi

if [[ ! -r "$ssh_key" ]]; then
  echo "Deploy SSH key is not readable: $ssh_key" >&2
  exit 1
fi

if [[ ! -r "$nginx_config" ]]; then
  echo "Deploy Nginx config is not readable: $nginx_config" >&2
  exit 1
fi

if ! rsync_bin="$(command -v rsync)"; then
  echo "rsync is required for production deploy." >&2
  exit 1
fi

# Prefer rsync's native protected-argument mode when the installed client supports it.
rsync_args=(-az --delete)
if "$rsync_bin" --secluded-args --version >/dev/null 2>&1; then
  rsync_args+=(--secluded-args)
elif "$rsync_bin" --protect-args --version >/dev/null 2>&1; then
  rsync_args+=(--protect-args)
fi

cp "$nginx_config" "$tmpdir/docs/ops/nginx-trada-dual-app.conf"
node "$tmpdir/trada/tooling/scripts/ops/frontend-release-plan.mjs" inventory \
  "$repo_root" "$confirmed_head" "$nginx_config" "$tmpdir/.trada-source.json"
[[ -s "$tmpdir/.trada-source.json" ]] || { echo 'Source inventory was not generated.' >&2; exit 1; }
if [[ "$requested_release_mode" == --full || "$requested_release_mode" == --folio-read-model || "$requested_release_mode" == --folio-primary ]]; then : > "$tmpdir/.trada-force-full"; fi
if [[ -n "$reviewed_full_receipt" ]]; then
  [[ ! -e "$tmpdir/.trada-reviewed-full.json" ]] || { echo 'Reviewed receipt path must not be tracked source.' >&2; exit 1; }
  cp -- "$reviewed_full_receipt" "$tmpdir/.trada-reviewed-full.json"
fi
if [[ "$requested_release_mode" == --folio-read-model || "$requested_release_mode" == --folio-primary ]]; then : > "$tmpdir/.trada-folio-read-model"; fi
if [[ "$requested_release_mode" == --folio-primary ]]; then : > "$tmpdir/.trada-folio-primary"; fi
if [[ -n "$requested_recovery_commit" ]]; then printf '%s\n' "$requested_recovery_commit" > "$tmpdir/.trada-folio-read-model-recovery"; fi
if [[ "$requested_release_mode" == --tools-only ]]; then : > "$tmpdir/.trada-tools-only"; fi
if [[ -n "$requested_app_scope" ]]; then printf '%s\n' "$requested_app_scope" > "$tmpdir/.trada-app-scope"; fi
# Resolve from the confirmed archive's generator and Git objects, never local edits.
node "$tmpdir/trada/tooling/scripts/release/resolve-release-metadata.mjs" \
  --repo-root "$repo_root" --revision "$confirmed_head" --write "$tmpdir/.trada-release.json"
[[ -s "$tmpdir/.trada-release.json" ]] || { echo 'Release metadata was not generated.' >&2; exit 1; }
if [[ "$prebuilt_requested" == 1 ]]; then
  python3 "$archive_ops_root/prebuilt-container-bundle.py" --bundle "$prebuilt_images_dir" \
    --source-root "$tmpdir" --commit "$confirmed_head" --manifest-sha256 "$prebuilt_manifest_sha" --apps "${requested_app_scope:-stoka,richer}"
  [[ ! -e "$tmpdir/.trada-images" && ! -e "$tmpdir/.trada-images-request.json" ]] || { echo 'Prebuilt request paths must not be tracked source.' >&2; exit 1; }
  mkdir "$tmpdir/.trada-images"
  cp -- "$prebuilt_images_dir/manifest.json" "$tmpdir/.trada-images/"
  prebuilt_image_apps="${requested_app_scope:-stoka,richer}"
  for prebuilt_image_app in ${prebuilt_image_apps//,/ }; do cp -- "$prebuilt_images_dir/$prebuilt_image_app.image.tar.gz" "$tmpdir/.trada-images/"; done
  python3 - "$tmpdir/.trada-images-request.json" "$confirmed_head" "$prebuilt_manifest_sha" <<'PREBUILT_REQUEST'
import json,sys
with open(sys.argv[1], 'x') as output:
    json.dump({'schemaVersion':1,'sourceCommit':sys.argv[2],'manifestSha256':sys.argv[3]}, output)
PREBUILT_REQUEST
fi
if [[ "$prebuilt_requested" == 2 ]]; then
  node "$archive_ops_root/app-release-bundle.mjs" validate "$prebuilt_apps_dir" "$tmpdir" "$confirmed_head" "$prebuilt_manifest_sha"
  [[ ! -e "$tmpdir/.trada-apps" && ! -e "$tmpdir/.trada-apps-request.json" ]] || { echo 'Prebuilt Apps request paths must not be tracked.' >&2; exit 1; }
  cp -R -- "$prebuilt_apps_dir" "$tmpdir/.trada-apps"
  python3 - "$tmpdir/.trada-apps-request.json" "$confirmed_head" "$prebuilt_manifest_sha" <<'PREBUILT_APPS_REQUEST'
import json,sys
with open(sys.argv[1],'x') as output:
    json.dump({'schemaVersion':1,'sourceCommit':sys.argv[2],'manifestSha256':sys.argv[3]},output)
PREBUILT_APPS_REQUEST
fi
release_token="$(git rev-parse --short=12 "$confirmed_head")-$(date -u +%Y%m%dT%H%M%SZ)-$$"

ssh_key_encoded="$(encode_arg "$ssh_key")"
ssh_port_encoded="$(encode_arg "$ssh_port")"
rsync_ssh_wrapper="$control_tmpdir/rsync-ssh"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'set -euo pipefail' \
  "ssh_key_encoded=$ssh_key_encoded" \
  "ssh_port_encoded=$ssh_port_encoded" \
  'ssh_key="$(printf '\''%s'\'' "$ssh_key_encoded" | base64 -d)"' \
  'ssh_port="$(printf '\''%s'\'' "$ssh_port_encoded" | base64 -d)"' \
  'exec ssh -i "$ssh_key" -p "$ssh_port" -o ServerAliveInterval=30 -o ServerAliveCountMax=6 "$@"' \
  > "$rsync_ssh_wrapper"
chmod 700 "$rsync_ssh_wrapper"

incoming_root="$remote_root/.trada-deploy/incoming-$release_token"
incoming_root_encoded="$(encode_arg "$incoming_root")"
# macOS openrsync 2.6.9 strips quotes from --rsync-path. Empty IFS plus
# disabled globbing keeps the decoded expansion one data argument without
# interpolating the path itself into remote shell syntax.
rsync_remote_command="IFS=; set -f; incoming=\$(printf %s $incoming_root_encoded | base64 -d); mkdir -p -- \$incoming && cd -- \$incoming && exec rsync"

cleanup_partial_incoming() {
  if ! ssh "${ssh_args[@]}" "$remote" "bash -s -- $incoming_root_encoded" <<'REMOTE_CLEANUP'
set -euo pipefail
incoming="$(printf '%s' "$1" | base64 -d)"
[[ "$incoming" == /*/.trada-deploy/incoming-* ]] || {
  echo 'Refusing invalid partial deployment cleanup path' >&2
  exit 2
}
deploy_root="${incoming%/incoming-*}"
exec 9>"$deploy_root/deploy.lock"
if ! flock -n 9; then
  echo 'Deployment lock is active; incoming cleanup was safely skipped.' >&2
  exit 0
fi
if [[ -e "$incoming" || -L "$incoming" ]]; then
  rm -rf -- "$incoming"
fi
REMOTE_CLEANUP
  then
    echo "Failed to remove partial incoming deployment tree: $incoming_root" >&2
    return 1
  fi
}

current_head_before_transfer="$(git rev-parse --verify 'HEAD^{commit}')"
if [[ "$current_head_before_transfer" != "$confirmed_head" ]]; then
  echo "HEAD changed after production deployment was confirmed; no release was uploaded." >&2
  echo "Confirmed: $confirmed_head" >&2
  echo "Current:   $current_head_before_transfer" >&2
  exit 2
fi

if "$rsync_bin" "${rsync_args[@]}" \
  --rsync-path="$rsync_remote_command" \
  -e "$rsync_ssh_wrapper" \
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
  "$tmpdir/" "$remote:./"; then
  :
else
  rsync_status=$?
  cleanup_partial_incoming || true
  exit "$rsync_status"
fi

remote_values=(
  "$remote_root"
  "$passauth_web_root"
  "$trada_selector_root"
  "$formdesk_web_root"
  "$seal_web_root"
  "$passauth_env_file"
  "$passauth_data_dir"
  "$formdesk_sqlite_path"
  "$formdesk_auth_bridge_env_file"
  "$formdesk_data_dir"
  "$seal_sqlite_path"
  "$seal_storage_dir"
  "$seal_auth_bridge_env_file"
  "$nginx_site"
  "$nginx_site_bak"
  "$health_attempts"
  "$release_token"
  "$public_origin"
  "$expenses_web_root"
  "$expenses_sqlite_path"
  "$expenses_storage_dir"
  "$expenses_env_file"
  "$fapiaorule_web_root"
  "$fapiaorule_sqlite_path"
  "$fapiaorule_storage_dir"
  "$richer_web_root"
  "$richer_env_file"
  "$richer_storage_dir"
  "$richer_backup_dir"
  "$calculator_web_root"
  "$calculator_sqlite_path"
  "$folio_web_root"
  "$folio_sqlite_path"
  "$confirmed_head"
  "$stoka_static_parent"
  "$buttercheck_web_root"
  "$label_web_root"
  "$label_sqlite_path"
  "$buttercheck_sqlite_path"
)
encoded_remote_values=()
for value in "${remote_values[@]}"; do
  encoded_remote_values+=("$(encode_arg "$value")")
done
remote_command="incoming=\$(printf %s $incoming_root_encoded | base64 -d); exec bash \"\$incoming/trada/tooling/scripts/ops/deploy-production-remote.sh\" ${encoded_remote_values[*]}"

if ssh "${ssh_args[@]}" "$remote" "$remote_command" < /dev/null | tee "$control_tmpdir/deployment-result.log"; then
  :
else
  controller_status=$?
  if committed_app="$(node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" result "$control_tmpdir/deployment-result.log" "$confirmed_head" 2>/dev/null)"; then
    echo "Server already committed $confirmed_head (scope: $committed_app); transport or cleanup needs attention. Verify deployed state before retrying." >&2
  fi
  cleanup_partial_incoming || true
  exit "$controller_status"
fi

release_result_json="$(node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" result-json "$control_tmpdir/deployment-result.log" "$confirmed_head")"
if grep -Fqx "TRADA_FOLIO_V2_MAINTENANCE_PENDING $confirmed_head" "$control_tmpdir/deployment-result.log"; then
  for app in folio formdesk stoka richer; do
    wait_for_public_status "public-$app-maintenance" "$public_origin/trada/$app/" 503
  done
  echo 'Folio v2 candidate is deployed under maintenance; independent data verification and explicit cutover completion are still required.'
  exit 0
fi
if [[ -n "$requested_app_scope" ]]; then
  node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" result-scope "$control_tmpdir/deployment-result.log" "$confirmed_head" "$requested_app_scope"
fi
release_mode="$(node -p 'JSON.parse(process.argv[1]).mode' "$release_result_json")"
if [[ "$release_mode" == tooling ]]; then
  [[ "$requested_release_mode" == --tools-only ]] || { echo 'Unexpected deployment-tool update result' >&2; exit 1; }
  proof_root_encoded="$(encode_arg "$remote_root/.trada-deploy")"
  proof_helper_encoded="$(encode_arg "$remote_root/.trada-deploy/releases/$release_token/trada/tooling/scripts/ops/tooling-release-state.mjs")"
  ssh "${ssh_args[@]}" "$remote" "root=\$(printf %s $proof_root_encoded | base64 -d); helper=\$(printf %s $proof_helper_encoded | base64 -d); runtime=\$(readlink -f \"\$root/current\"); exec node \"\$helper\" proof \"\$root\" \"\$runtime\" $confirmed_head" < /dev/null
  exit 0
fi
if [[ "$release_mode" == noop ]]; then
  echo 'No application runtime changes to publish.'
  exit 0
fi
if [[ "$release_mode" == app ]]; then
  # The local launcher independently re-reads the committed backend overlay and
  # verifies real running process/image identity over the authenticated transport.
  backend_scope="$(node -p 'JSON.parse(process.argv[1]).backendApps.join(" ")' "$release_result_json")"
  proof_root_encoded="$(encode_arg "$remote_root/.trada-deploy")"
  proof_helper_encoded="$(encode_arg "$remote_root/.trada-deploy/releases/$release_token/trada/tooling/scripts/ops/frontend-release-artifacts.mjs")"
  ssh "${ssh_args[@]}" "$remote" "root=\$(printf %s $proof_root_encoded | base64 -d); helper=\$(printf %s $proof_helper_encoded | base64 -d); exec node \"\$helper\" backend-proof \"\$root\" $confirmed_head $backend_scope" < /dev/null
  while IFS= read -r app; do
    [[ -n "$app" ]] || continue
    wait_for_public_status "public-$app" "$public_origin/trada/$app/"
    api_path="/trada/$app/api/bootstrap"
    case "$app" in stoka) api_path="/trada/stoka/api/me" ;; expenses) api_path="/trada/expenses/api/rules/state" ;; passauth) api_path="/trada/passauth/api/passauth/accounts" ;; esac
    wait_for_public_status "public-$app-api" "$public_origin$api_path" 401
  done < <(node -e 'for(const app of JSON.parse(process.argv[1]).apps) console.log(app)' "$release_result_json")
  while IFS= read -r app; do
    [[ -n "$app" ]] || continue
    node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" public-identity "$public_origin" "$app" "$confirmed_head"
  done < <(node -e 'for(const app of JSON.parse(process.argv[1]).frontendApps) console.log(app)' "$release_result_json")
  exit 0
fi

deployed_frontend_apps="$(node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" result "$control_tmpdir/deployment-result.log" "$confirmed_head")"
if [[ "$deployed_frontend_apps" != - ]]; then
  IFS=, read -r -a published_apps <<< "$deployed_frontend_apps"
  for app in "${published_apps[@]}"; do
    wait_for_public_status "public-$app" "$public_origin/trada/$app/"
    api_path="/trada/$app/api/bootstrap"
    case "$app" in
      stoka) api_path="/trada/stoka/api/me" ;;
      expenses) api_path="/trada/expenses/api/rules/state" ;;
      passauth) api_path="/trada/passauth/api/passauth/accounts" ;;
    esac
    wait_for_public_status "public-$app-api" "$public_origin$api_path" 401
    node "$tmpdir/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" public-identity "$public_origin" "$app" "$confirmed_head"
  done
  exit 0
fi

wait_for_public_status public-trada-selector "$public_origin/trada/"
wait_for_public_status public-passauth "$public_origin/trada/passauth/"
wait_for_public_status public-formdesk "$public_origin/trada/formdesk/"
wait_for_public_status public-stoka "$public_origin/trada/stoka/"
wait_for_public_status public-seal "$public_origin/trada/seal/"
wait_for_public_status public-expenses "$public_origin/trada/expenses/"
wait_for_public_status public-richer "$public_origin/trada/richer/"
wait_for_public_status public-calculator "$public_origin/trada/calculator/"
wait_for_public_status public-folio "$public_origin/trada/folio/"
wait_for_public_status public-buttercheck "$public_origin/trada/buttercheck/"
wait_for_public_status public-buttercheck-api "$public_origin/trada/buttercheck/api/bootstrap" 401
wait_for_public_status public-label "$public_origin/trada/label/"
wait_for_public_status public-label-api "$public_origin/trada/label/api/bootstrap" 401
wait_for_public_status public-label-health "$public_origin/trada/label/api/health"
