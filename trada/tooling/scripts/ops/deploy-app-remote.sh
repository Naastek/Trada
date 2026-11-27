#!/usr/bin/env bash
# Sourced by the production controller under its existing deployment flock.
# Immutable full-release baseline + one atomic frontend/backend overlay.

app_runtime_config() {
  local app="$1" output="$2" env_file='' project='' static_parent='' image_name='' sqlite_path='' storage_dir='' backup_dir='' capability_env=''
  case "$app" in
    formdesk) env_file="$formdesk_auth_bridge_env_file"; sqlite_path="$formdesk_sqlite_path"; storage_dir="$formdesk_data_dir" ;;
    seal) env_file="$seal_auth_bridge_env_file"; sqlite_path="$seal_sqlite_path"; storage_dir="$seal_storage_dir" ;;
    expenses) env_file="$expenses_env_file"; sqlite_path="$expenses_sqlite_path"; storage_dir="$expenses_storage_dir" ;;
    stoka) env_file="$stoka_env_file"; project="$stoka_project"; static_parent="$stoka_static_parent"; image_name="$stoka_stable_image" ;;
    richer) env_file="$richer_env_file"; project="$richer_project"; image_name="$richer_stable_image"; storage_dir="$richer_storage_dir"; backup_dir="$richer_backup_dir" ;;
    calculator) sqlite_path="$calculator_sqlite_path"; storage_dir="$calculator_data_dir" ;;
    folio) env_file="$folio_env_file"; sqlite_path="$folio_sqlite_path"; storage_dir="$folio_data_dir" ;;
    buttercheck) sqlite_path="$buttercheck_sqlite_path"; storage_dir="$buttercheck_data_dir" ;;
    label) env_file="$label_env_file"; sqlite_path="$label_sqlite_path"; storage_dir="$label_data_dir" ;;
    pacta) env_file="$pacta_env_file"; storage_dir="$pacta_storage_dir" ;;
    *) echo 'Unsupported backend configuration' >&2; return 1 ;;
  esac
  case "$app" in expenses|calculator|folio|buttercheck|label|pacta) capability_env="$capability_env_file" ;; esac
  node -e 'const [file,unitDir,envFile,project,staticParent,imageName,sqlitePath,storageDir,backupDir,capabilityEnvFile]=process.argv.slice(1); require("fs").writeFileSync(file,JSON.stringify({unitDir,envFile,project,staticParent,imageName,sqlitePath,storageDir,backupDir,capabilityEnvFile}),{mode:0o600})' "$output" "$systemd_unit_dir" "$env_file" "$project" "$static_parent" "$image_name" "$sqlite_path" "$storage_dir" "$backup_dir" "$capability_env"
}

record_full_backend_baseline() {
  local app config="$rollback_root/backend-config.json"
  for app in formdesk stoka seal expenses richer calculator folio buttercheck label pacta; do
    app_runtime_config "$app" "$config"
    node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" backend-record "$release_root/.trada-backends.json" "$release_root" "$app" "$confirmed_release_head" "$config"
  done
}

app_compose() {
  local app="$1" root="$2" image="$3"; shift 3
  if [[ "$app" == stoka ]]; then
    local compose_file="$root/backend/apps/stoka/docker-compose.yml"
    local -a compose_args=(-p "$stoka_project" --env-file "$stoka_env_file" -f "$compose_file")
    if [[ -r "$compose_file" ]] && grep -Eq '^[[:space:]]+postgres:[[:space:]]*$' "$compose_file"; then
      compose_args+=(-f "$release_root/docs/ops/postgres-logging.override.yml")
    fi
    sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose "${compose_args[@]}" "$@"
  else
    sudo env RICHER_APP_IMAGE="$image" docker compose -p "$richer_project" --env-file "$richer_env_file" -f "$root/backend/apps/richer/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" "$@"
  fi
}

app_backend_health() {
  local app="$1"
  case "$app" in
    formdesk) wait_for_http_status app-formdesk http://127.0.0.1:8791/api/bootstrap 401 ;;
    seal) wait_for_http_status app-seal http://127.0.0.1:8792/api/bootstrap 401 ;;
    expenses) wait_for_expenses_health app-expenses http://127.0.0.1:8794/internal/platform/health ;;
    calculator) wait_for_http_status app-calculator http://127.0.0.1:8796/api/bootstrap 401 ;;
    folio) wait_for_http_status app-folio http://127.0.0.1:8797/api/bootstrap 401 ;;
    buttercheck) wait_for_http_status app-buttercheck http://127.0.0.1:8798/api/bootstrap 401 ;;
    label) wait_for_http_status app-label http://127.0.0.1:8799/api/bootstrap 401 && wait_for_http_status app-label-health http://127.0.0.1:8799/api/health 200 ;;
    pacta) wait_for_http_status app-pacta http://127.0.0.1:8800/api/bootstrap 401 && wait_for_http_status app-pacta-health http://127.0.0.1:8800/api/health 200 ;;
    stoka) wait_for_http_status app-stoka http://127.0.0.1:3000/api/health 200 ;;
    richer) wait_for_http_status app-richer http://127.0.0.1:8795/api/health 200 ;;
  esac
}

# Own the complete process group so interruption does not leave an npm/Docker
# client running while rollback starts. Build helper also drains its descendants.
app_run() {
  local monitor=0 status=0
  [[ "$-" == *m* ]] && monitor=1
  set -m
  "$@" &
  app_child_pid=$!
  [[ "$monitor" == 1 ]] || set +m
  wait "$app_child_pid" || status=$?
  app_child_pid=''
  return "$status"
}

app_guarded() {
  if [[ "$app_has_stoka" == 1 ]]; then run_with_stoka_lock_watchdog "$@"; else app_run "$@"; fi
}

try_app_release() {
  # 显式完整发布已通过前置范围检查，必须继续完整控制器。
  [[ ! -f "$release_root/.trada-force-full" ]] || return 0
  app_plan="$rollback_root/frontend-plan.json"
  [[ -f "$app_plan" ]] || return 0
  [[ "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).mode' "$app_plan")" == app ]] || return 0
  app_helper="$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs"
  app_state="$deploy_root/frontend-source.json"
  app_pending="$deploy_root/app-pending"
  app_committed=0
  app_state_changed=0
  app_child_pid=''
  app_build_pid=''
  app_has_stoka=0
  app_mutation=0
  app_schema_change=0
  app_folio_fence=0
  app_maintenance=0
  app_backend_keys=()
  app_frontend_keys=()
  app_previous_roots=()
  app_previous_images=()
  app_backend_changed=()
  app_lives=()
  app_stages=()
  app_backups=()
  app_old_moved=()
  app_surface_args=()
  app_has_selector=0
  app_selector_live=''
  app_selector_stage=''
  app_selector_backup=''
  app_selector_old_moved=0
  app_selector_args=()
  local app i workspace root_variable previous_root mode api_path
  while IFS= read -r app; do app_backend_keys+=("$app"); done < <(node -e 'for(const app of JSON.parse(require("fs").readFileSync(process.argv[1])).backendApps) console.log(app)' "$app_plan")
  while IFS= read -r app; do app_frontend_keys+=("$app"); done < <(node -e 'for(const app of JSON.parse(require("fs").readFileSync(process.argv[1])).frontendApps) console.log(app)' "$app_plan")
  ((${#app_backend_keys[@]} > 0)) || { echo 'Empty backend release scope' >&2; exit 1; }
  # Inline SQLite startup/schema code can coexist with ordinary business methods.
  # Compare those semantics before admitting a scoped release (without mutation).
  for app in "${app_backend_keys[@]}"; do
    previous_root="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).expectedBackends[process.argv[2]].root' "$app_plan" "$app")"
    if ! node "$release_root/trada/tooling/scripts/ops/app-release-schema.mjs" "$previous_root" "$release_root" "$app"; then
      [[ "$(cat "$release_root/.trada-confirm-risky-change" 2>/dev/null)" == "$confirmed_release_head" ]] || { echo 'Startup/schema changes require one human confirmation: --confirm-risky-change.' >&2; exit 1; }
      app_schema_change=1
    fi
  done
  for app in "${app_backend_keys[@]}"; do
    app_runtime_config "$app" "$rollback_root/backend-config.json"
    if ! node "$app_helper" backend-config "$app_plan" "$app" "$rollback_root/backend-config.json"; then
      echo "{\"mode\":\"blocked\",\"apps\":[\"$app\"],\"reasons\":[\"app-runtime-configuration-review-required\"]}"
      exit 1
    fi
  done
  if node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(p.expectedBackends?.folio?.readModelFence && p.backendApps.includes("folio") ? 0 : 1)' "$app_plan"; then
    app_folio_fence=1
  fi
  app_runtime_commit="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).runtimeCommit' "$app_plan")"
  if [[ -f "$app_state" ]]; then cp -- "$app_state" "$rollback_root/app-source.previous.json"; fi
  for ((i=0; i<${#app_backend_keys[@]}; i++)); do
    app="${app_backend_keys[$i]}"
    app_previous_roots[$i]="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).expectedBackends[process.argv[2]].root' "$app_plan" "$app")"
    app_previous_images[$i]="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).expectedBackends[process.argv[2]].image || ""' "$app_plan" "$app")"
    app_backend_changed[$i]=0
    [[ "$app" != stoka ]] || app_has_stoka=1
    case "$app" in stoka|richer) ;; *) local service="$app"; [[ "$app" != folio ]] || service=trada-folio; [[ "$app" != buttercheck ]] || service=trada-buttercheck; [[ "$app" != label ]] || service=trada-label; [[ "$app" != pacta ]] || service=trada-pacta; sudo cp -p -- "$systemd_unit_dir/$service.service" "$rollback_root/$app.service" ;; esac
  done
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    app="${app_frontend_keys[$i]}"; root_variable="${app}_web_root"
    app_lives[$i]="${!root_variable}"
    app_stages[$i]="$(dirname "${!root_variable}")/.$app.app-stage-$release_id"
    app_backups[$i]="$(dirname "${!root_variable}")/.$app.frontend-previous-$release_id"
    app_old_moved[$i]=0
    app_surface_args+=("$app" "${app_lives[$i]}" "${app_backups[$i]}")
    [[ ! -e "${app_stages[$i]}" && ! -L "${app_stages[$i]}" && ! -e "${app_backups[$i]}" && ! -L "${app_backups[$i]}" ]] || { echo 'App static stage already exists' >&2; exit 1; }
    if [[ "$app" == passauth ]]; then
      [[ -n "${trada_selector_root:-}" ]] || { echo 'Missing static root for selector; a full release must establish its topology first' >&2; exit 1; }
      app_has_selector=1
      app_selector_live="$trada_selector_root"
      app_selector_stage="$(dirname "$trada_selector_root")/.selector.app-stage-$release_id"
      app_selector_backup="$(dirname "$trada_selector_root")/.selector.frontend-previous-$release_id"
      app_selector_args=(--selector "$app_selector_live" "$app_selector_backup")
      [[ ! -e "$app_selector_stage" && ! -L "$app_selector_stage" && ! -e "$app_selector_backup" && ! -L "$app_selector_backup" ]] || { echo 'App static stage already exists' >&2; exit 1; }
    fi
  done
  trap 'app_exit "$?"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  sudo cat -- "$nginx_site" > "$rollback_root/app-nginx.conf"
  node "$app_helper" nginx "$release_root/.trada-source.json" "$rollback_root/app-nginx.conf"
  # Validate static boundaries and previous bytes before installing anything.
  local other other_variable reserved old_commit
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    app="${app_frontend_keys[$i]}"; reserved=("$trada_selector_root")
    for other in passauth formdesk stoka seal expenses richer calculator folio buttercheck label pacta; do
      [[ "$app" == "$other" ]] && continue
      other_variable="${other}_web_root"; reserved+=("${!other_variable:-}")
    done
    node "$app_helper" paths "${app_lives[$i]}" "${reserved[@]}" "$remote_root" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" "$expenses_data_dir" "$expenses_storage_dir" "$richer_storage_dir" "$richer_backup_dir" "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "$buttercheck_data_dir" "${pacta_data_dir:-}" "$nginx_site"
    old_commit="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).expectedFrontendCommits[process.argv[2]]' "$app_plan" "$app")"
    node "$app_helper" public "${app_lives[$i]}" "$public_origin" "$app" "$old_commit"
  done
  if [[ "$app_has_selector" == 1 ]]; then
    reserved=()
    for other in passauth formdesk stoka seal expenses richer calculator folio buttercheck label pacta; do
      other_variable="${other}_web_root"; reserved+=("${!other_variable:-}")
    done
    node "$app_helper" paths-selector "$app_selector_live" "${reserved[@]}" "$remote_root" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" "$expenses_data_dir" "$expenses_storage_dir" "$richer_storage_dir" "$richer_backup_dir" "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "$buttercheck_data_dir" "${pacta_data_dir:-}" "$nginx_site"
    node "$app_helper" public-selector "$app_selector_live" "$public_origin"
  fi
  sudo systemctl is-active --quiet passauth
  checkpoint app-baseline
  export TRADA_RELEASE_COMMIT="$confirmed_release_head"
  node "$release_root/trada/tooling/scripts/ops/app-release-build.mjs" "$release_root" "$app_plan" &
  app_build_pid=$!
  local build_status=0
  wait "$app_build_pid" || build_status=$?
  app_build_pid=''
  [[ "$build_status" == 0 ]] || exit "$build_status"
  checkpoint app-build
  local app_prebuilt_sha=""
  if [[ -e "$release_root/.trada-images-request.json" ]]; then
    [[ -f "$release_root/.trada-app-scope" && "${#app_backend_keys[@]}" == 1 && "${app_backend_keys[0]}" =~ ^(stoka|richer)$ ]] || { echo 'Prebuilt images require one explicit container App scope.' >&2; exit 1; }
    app_prebuilt_sha="$(python3 - "$release_root/.trada-images-request.json" "$confirmed_release_head" <<'APP_PREBUILT_REQUEST'
import json,pathlib,re,sys
p=pathlib.Path(sys.argv[1])
assert p.is_file() and not p.is_symlink() and p.stat().st_size <= 1024
v=json.loads(p.read_text())
assert set(v)=={'schemaVersion','sourceCommit','manifestSha256'} and v['schemaVersion']==1
assert v['sourceCommit']==sys.argv[2] and re.fullmatch('[0-9a-f]{64}',v['manifestSha256'])
print(v['manifestSha256'])
APP_PREBUILT_REQUEST
)"
  fi
  for app in "${app_backend_keys[@]}"; do
    case "$app" in
      stoka|richer)
        if [[ -n "$app_prebuilt_sha" ]]; then
          app_run sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" --bundle "$release_root/.trada-images" --source-root "$release_root" --commit "$confirmed_release_head" --manifest-sha256 "$app_prebuilt_sha" --apps "$app" --load-app "$app" --candidate-tag "trada-$app-candidate:$release_id" --journal "$rollback_root/$app-prebuilt-attempt.json" > "$rollback_root/$app-prebuilt-receipt.json"
          rm -- "$release_root/.trada-images/$app.image.tar.gz"
        else
          app_run sudo docker build --build-arg TRADA_RELEASE_COMMIT="$confirmed_release_head" --label "org.opencontainers.image.revision=$confirmed_release_head" --file "$release_root/backend/apps/$app/Dockerfile" --tag "trada-$app-candidate:$release_id" "$release_root"
        fi
        ;;
      *)
        node "$app_helper" backend-unit "$app_plan" "$app" "$release_root" "$rollback_root/$app.candidate.service"
        sudo systemd-analyze verify "$rollback_root/$app.candidate.service"
        ;;
    esac
  done
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    app="${app_frontend_keys[$i]}"
    workspace="frontend/apps/$app"
    [[ "$app" != passauth ]] || workspace=frontend/apps/platform
    node "$app_helper" inventory "$release_root/$workspace/dist" "$rollback_root/frontend-dist-$app.json"
    node "$app_helper" inventory "${app_lives[$i]}" "$rollback_root/frontend-previous-$app.json"
    sudo mkdir -- "${app_stages[$i]}"
    sudo rsync -a --delete "$release_root/$workspace/dist/" "${app_stages[$i]}/"
    sudo node "$app_helper" compare "${app_stages[$i]}" "$rollback_root/frontend-dist-$app.json"
    sudo node "$app_helper" carry-assets "${app_lives[$i]}" "${app_stages[$i]}" "$app" "$app_state" "$previous_active_release" > "$rollback_root/frontend-retained-$app.json"
    sudo node "$release_root/trada/tooling/scripts/ops/public-static-files.mjs" prepare "${app_stages[$i]}"
    sudo -u www-data node --input-type=module - "${app_stages[$i]}" < <(cat "$release_root/trada/tooling/scripts/ops/public-static-files.mjs"; printf '\nverifyPublicStatic(process.argv[2]);\n')
    node "$app_helper" inventory "${app_stages[$i]}" "$rollback_root/frontend-candidate-$app.json"
  done
  if [[ "$app_has_selector" == 1 ]]; then
    node "$app_helper" inventory-selector "$release_root/frontend/apps/platform/dist-selector" "$rollback_root/frontend-dist-selector.json"
    node "$app_helper" inventory-selector "$app_selector_live" "$rollback_root/frontend-previous-selector.json"
    sudo mkdir -- "$app_selector_stage"
    sudo rsync -a --delete "$release_root/frontend/apps/platform/dist-selector/" "$app_selector_stage/"
    sudo node "$app_helper" compare-selector "$app_selector_stage" "$rollback_root/frontend-dist-selector.json"
    sudo node "$release_root/trada/tooling/scripts/ops/public-static-files.mjs" prepare "$app_selector_stage"
    sudo -u www-data node --input-type=module - "$app_selector_stage" < <(cat "$release_root/trada/tooling/scripts/ops/public-static-files.mjs"; printf '\nverifyPublicStatic(process.argv[2]);\n')
    node "$app_helper" inventory-selector "$app_selector_stage" "$rollback_root/frontend-candidate-selector.json"
  fi
  node "$release_root/trada/tooling/scripts/ops/create-app-maintenance-nginx.mjs" "$rollback_root/app-nginx.conf" "$rollback_root/app-maintenance.conf" "${app_backend_keys[@]}"
  checkpoint app-candidates
  # Durable journal precedes even stopping the old service for a backup.
  node "$app_helper" app-pending ${app_selector_args[@]+"${app_selector_args[@]}"} "$app_pending" "$rollback_root" "$release_root" "$app_state" "$app_plan" ${app_surface_args[@]+"${app_surface_args[@]}"}
  app_maintenance=1
  bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" "$rollback_root/app-maintenance.conf" "$nginx_site" "$rollback_root/app-nginx.pre-gate"
  for app in "${app_backend_keys[@]}"; do app_run wait_for_http_status "app-maintenance-$app" "$public_origin/trada/$app/api/bootstrap" 503; done
  checkpoint app-maintenance-active
  if [[ "$app_has_stoka" == 1 ]]; then acquire_stoka_deploy_locks; fi
  for ((i=0; i<${#app_backend_keys[@]}; i++)); do
    app="${app_backend_keys[$i]}"
    app_mutation=1; app_backend_changed[$i]=1
    case "$app" in
      stoka|richer) app_guarded app_compose "$app" "${app_previous_roots[$i]}" "${app_previous_images[$i]}" stop app ;;
      *) local service="$app"; [[ "$app" != folio ]] || service=trada-folio; [[ "$app" != buttercheck ]] || service=trada-buttercheck; [[ "$app" != label ]] || service=trada-label; [[ "$app" != pacta ]] || service=trada-pacta; app_guarded sudo systemctl stop "$service" ;;
    esac
  done
  checkpoint app-stopped
  # Backups belong only to the selected business Apps. No database restore is
  # performed on rollback: admitted releases must keep startup/schema unchanged.
  [[ ! -e "$deployment_backup_stage" && ! -e "$deployment_backup_root" ]] || { echo 'App backup destination exists' >&2; exit 1; }
  install -d -m 700 -- "$deployment_backups_root" "$deployment_backup_stage"
  local source_variable table richer_backup=''
  for app in "${app_backend_keys[@]}"; do
    case "$app" in
      stoka)
        if [[ ! -r "$release_root/backend/apps/stoka/docker-compose.yml" ]] || grep -Eq '^[[:space:]]+postgres:[[:space:]]*$' "$release_root/backend/apps/stoka/docker-compose.yml"; then
          (umask 077; app_guarded app_compose stoka "$release_root" "$stoka_stable_image" exec -T postgres pg_dump --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable -U stoka -d stoka > "$deployment_backup_stage/stoka.sql")
        else
          (umask 077; app_guarded app_compose richer "$release_root" "${richer_stable_image:-trada-richer-app:latest}" exec -T postgres sh -c 'pg_dump --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable -n stoka -U "${POSTGRES_USER:-richer_app}" -d "${POSTGRES_DB:-richer}"' > "$deployment_backup_stage/stoka.sql")
        fi
        ;;
      richer)
        richer_backup="$richer_backup_dir/deploy-$release_id"
        app_guarded sudo bash "$release_root/backend/apps/richer/scripts/backup-production.sh" "$richer_env_file" "$richer_backup"
        ;;
      folio)
        if [[ -e "$folio_sqlite_path" ]]; then
          app_guarded node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite --source "$folio_sqlite_path" --destination "$deployment_backup_stage/folio.sqlite" --database-identity folio --required-table folio_records
        else
          (umask 077; app_guarded app_compose richer "$release_root" "${richer_stable_image:-trada-richer-app:latest}" exec -T postgres sh -c 'pg_dump --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable -n folio -U "${POSTGRES_USER:-richer_app}" -d "${POSTGRES_DB:-richer}"' > "$deployment_backup_stage/folio.sql")
        fi
        ;;
      pacta)
        (umask 077; app_guarded app_compose richer "$release_root" "${richer_stable_image:-trada-richer-app:latest}" exec -T postgres sh -c 'pg_dump --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable -n pacta -U "${POSTGRES_USER:-richer_app}" -d "${POSTGRES_DB:-richer}"' > "$deployment_backup_stage/pacta.sql")
        ;;
      *)
        source_variable="${app}_sqlite_path"
        case "$app" in formdesk) table=users ;; seal) table=seal_cases ;; expenses) table=custom_rule_categories ;; calculator) table=calculator_saved_calculations ;; buttercheck) table=buttercheck_capability_overrides ;; label) table=label_user_templates ;; esac
        app_guarded node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite --source "${!source_variable}" --destination "$deployment_backup_stage/$app.sqlite" --database-identity "$app" --required-table "$table"
        ;;
    esac
  done
  local backend_scope frontend_scope manifest_args
  backend_scope="$(IFS=,; echo "${app_backend_keys[*]}")"
  frontend_scope="$(IFS=,; echo ${app_frontend_keys[*]+"${app_frontend_keys[*]}"})"; frontend_scope="${frontend_scope:--}"
  manifest_args=(app-manifest --directory "$deployment_backup_stage" --operation "app-deploy:$release_id" --apps "$backend_scope")
  if [[ -n "$richer_backup" ]]; then
    manifest_args+=(--richer-backup "$richer_backup")
    # The Richer backup directory is root-only, as in a full deployment.
    app_guarded sudo node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" "${manifest_args[@]}"
  else
    app_guarded node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" "${manifest_args[@]}"
  fi
  mv -- "$deployment_backup_stage" "$deployment_backup_root"
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" fsync-directory --directory "$deployment_backups_root"
  checkpoint app-backup
  if [[ "$app_folio_fence" == 1 ]]; then
    app_guarded sudo node "$release_root/trada/tooling/scripts/ops/folio-runtime-fence.mjs" rebind "$app_plan" "$release_root"
    checkpoint app-folio-binding
  fi
  for ((i=0; i<${#app_backend_keys[@]}; i++)); do
    app="${app_backend_keys[$i]}"
    case "$app" in
      stoka|richer)
        local image_variable="${app}_stable_image"
        if [[ -n "$app_prebuilt_sha" ]]; then
          app_guarded sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" --bundle "$release_root/.trada-images" --source-root "$release_root" --commit "$confirmed_release_head" --manifest-sha256 "$app_prebuilt_sha" --apps "$app" --verify-app "$app" --candidate-tag "trada-$app-candidate:$release_id" --receipt "$rollback_root/$app-prebuilt-receipt.json"
        fi
        app_guarded sudo docker image tag "${app_previous_images[$i]}" "trada-$app-rollback:$release_id"
        app_guarded sudo docker image tag "trada-$app-candidate:$release_id" "${!image_variable}"
        app_guarded app_compose "$app" "$release_root" "${!image_variable}" up -d --no-deps --no-build app
        ;;
      *)
        local service="$app"; [[ "$app" != folio ]] || service=trada-folio; [[ "$app" != buttercheck ]] || service=trada-buttercheck
        [[ "$app" != label ]] || service=trada-label; [[ "$app" != pacta ]] || service=trada-pacta
        sudo install -m 644 -- "$rollback_root/$app.candidate.service" "$systemd_unit_dir/.$service.app-stage-$release_id"
        sudo mv -f -- "$systemd_unit_dir/.$service.app-stage-$release_id" "$systemd_unit_dir/$service.service"
        app_guarded sudo systemctl daemon-reload
        app_guarded sudo systemctl start "$service"
        ;;
    esac
    app_guarded app_backend_health "$app"
    if [[ "$app" == folio && "$app_folio_fence" == 1 ]]; then
      app_guarded sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-probe.mjs" wait "$folio_env_file" 180
    fi
    app_runtime_config "$app" "$rollback_root/backend-config.json"
    node "$app_helper" backend-record "$rollback_root/app-backends.json" "$release_root" "$app" "$confirmed_release_head" "$rollback_root/backend-config.json"
    checkpoint "app-backend-$app"
  done
  # Backend is healthy before serving the new frontends; any failure restores both.
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    app="${app_frontend_keys[$i]}"; app_old_moved[$i]=1
    sudo mv -- "${app_lives[$i]}" "${app_backups[$i]}"
    checkpoint "app-old-moved-$app"
    sudo mv -- "${app_stages[$i]}" "${app_lives[$i]}"
    checkpoint "app-frontend-$app"
  done
  if [[ "$app_has_selector" == 1 ]]; then
    app_selector_old_moved=1
    sudo mv -- "$app_selector_live" "$app_selector_backup"
    checkpoint app-old-moved-selector
    sudo mv -- "$app_selector_stage" "$app_selector_live"
    checkpoint app-frontend-selector
  fi
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    node "$app_helper" compare "${app_lives[$i]}" "$rollback_root/frontend-candidate-${app_frontend_keys[$i]}.json"
  done
  if [[ "$app_has_selector" == 1 ]]; then
    node "$app_helper" compare-selector "$app_selector_live" "$rollback_root/frontend-candidate-selector.json"
  fi
  node "$app_helper" backend-verify "$rollback_root/app-backends.json" "$deploy_root"
  checkpoint app-before-commit
  app_state_changed=1
  node "$app_helper" app-state --retained-dir "$rollback_root" ${app_selector_args[@]+"${app_selector_args[@]}"} "$app_state" "$release_root/.trada-source.json" "$app_runtime_commit" "$(basename "$previous_active_release")" "$rollback_root/app-backends.json" "$app_plan" ${app_surface_args[@]+"${app_surface_args[@]}"}
  checkpoint app-after-state
  # This durable boundary precedes reopening routes. After this point users may
  # write with the candidate semantics; failures must never roll code back.
  node -e 'const fs=require("fs");const p=require("path");const f=process.argv[1];fs.writeFileSync(f,process.argv[2]+"\n",{mode:0o600,flag:"wx"});for(const v of [f,p.dirname(f)]){const fd=fs.openSync(v,"r");try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}' "$rollback_root/app-committed" "$confirmed_release_head"
  app_committed=1
  bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" "$rollback_root/app-nginx.conf" "$nginx_site" "$rollback_root/app-nginx.pre-open"
  app_maintenance=0
  checkpoint app-maintenance-released
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    node "$app_helper" public "${app_lives[$i]}" "$public_origin" "${app_frontend_keys[$i]}" "$confirmed_release_head"
  done
  if [[ "$app_has_selector" == 1 ]]; then
    node "$app_helper" public-selector "$app_selector_live" "$public_origin"
  fi
  for app in "${app_backend_keys[@]}" ${app_frontend_keys[@]+"${app_frontend_keys[@]}"}; do
    api_path="/trada/$app/api/bootstrap"
    case "$app" in stoka) api_path="/trada/stoka/api/me" ;; expenses) api_path="/trada/expenses/api/rules/state" ;; passauth) api_path="/trada/passauth/api/passauth/accounts" ;; esac
    app_guarded wait_for_http_status "app-public-$app" "$public_origin$api_path" 401
  done
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    printf 'trada-frontend-backup-v1:%s\n' "${app_frontend_keys[$i]}" | sudo tee "${app_backups[$i]}/.trada-frontend-backup" >/dev/null
  done
  if [[ "$app_has_selector" == 1 ]]; then
    printf 'trada-frontend-backup-v1:selector\n' | sudo tee "$app_selector_backup/.trada-frontend-backup" >/dev/null
  fi
  node "$app_helper" app-ownership "$release_root" "$rollback_root" "$backend_scope"
  node "$app_helper" restore-state "$app_pending"
  printf 'TRADA_DEPLOY_RESULT app %s %s %s\n' "$frontend_scope" "$backend_scope" "$confirmed_release_head"
  if [[ "$app_has_stoka" == 1 ]]; then release_stoka_deploy_locks; fi
  local candidate image_tag
  for ((i=0; i<${#app_frontend_keys[@]}; i++)); do
    app="${app_frontend_keys[$i]}"
    for candidate in "$(dirname "${app_lives[$i]}")/.$app.frontend-previous-"*; do
      [[ "$candidate" != "${app_backups[$i]}" && -d "$candidate" && ! -L "$candidate" ]] || continue
      if [[ -f "$candidate/.trada-frontend-backup" && "$(cat "$candidate/.trada-frontend-backup")" == "trada-frontend-backup-v1:$app" ]]; then
        sudo rm -rf -- "$candidate" || echo "Committed static backup cleanup needs attention: $candidate" >&2
      fi
    done
    for candidate in "$(dirname "${app_lives[$i]}")/.$app.app-stage-"*; do
      [[ -d "$candidate" && ! -L "$candidate" ]] || continue
      sudo rm -rf -- "$candidate" || echo "Committed static stage cleanup needs attention: $candidate" >&2
    done
  done
  if [[ "$app_has_selector" == 1 ]]; then
    for candidate in "$(dirname "$app_selector_live")/.selector.frontend-previous-"*; do
      [[ "$candidate" != "$app_selector_backup" && -d "$candidate" && ! -L "$candidate" ]] || continue
      if [[ -f "$candidate/.trada-frontend-backup" && "$(cat "$candidate/.trada-frontend-backup")" == "trada-frontend-backup-v1:selector" ]]; then
        sudo rm -rf -- "$candidate" || echo "Committed static backup cleanup needs attention: $candidate" >&2
      fi
    done
    for candidate in "$(dirname "$app_selector_live")/.selector.app-stage-"*; do
      [[ -d "$candidate" && ! -L "$candidate" ]] || continue
      sudo rm -rf -- "$candidate" || echo "Committed static stage cleanup needs attention: $candidate" >&2
    done
  fi
  node "$app_helper" app-cleanup-plan "$deploy_root" "$app_state" > "$rollback_root/app-cleanup.json"
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    rm -rf -- "$candidate" || echo "Committed release cleanup needs attention: $candidate" >&2
  done < <(node -e 'for(const root of JSON.parse(require("fs").readFileSync(process.argv[1])).roots) console.log(root)' "$rollback_root/app-cleanup.json")
  while IFS= read -r image_tag; do
    [[ -n "$image_tag" ]] || continue
    sudo docker image rm "$image_tag" >/dev/null 2>&1 || echo "Committed image cleanup needs attention: $image_tag" >&2
  done < <(node -e 'for(const tag of JSON.parse(require("fs").readFileSync(process.argv[1])).images) console.log(tag)' "$rollback_root/app-cleanup.json")
  if declare -F prune_trada_release_images >/dev/null 2>&1; then
    local keep_stoka="" keep_richer=""
    for app in "${app_backend_keys[@]}"; do
      [[ "$app" != stoka ]] || keep_stoka="trada-stoka-rollback:$release_id"
      [[ "$app" != richer ]] || keep_richer="trada-richer-rollback:$release_id"
    done
    prune_trada_release_images "$keep_stoka" "$keep_richer"
  fi
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    rm -rf -- "$candidate" || echo "Committed evidence cleanup needs attention: $candidate" >&2
  done < <(node -e 'for(const root of JSON.parse(require("fs").readFileSync(process.argv[1])).evidence) console.log(root)' "$rollback_root/app-cleanup.json")
  echo "App release committed; backend scope: $backend_scope; frontend scope: $frontend_scope"
  echo "Verified App backups: $deployment_backup_root; rollback evidence: $rollback_root"
  exit 0
}

app_exit() {
  local status="$1" i app rollback_status=0
  [[ ! -f "$rollback_root/app-committed" ]] || app_committed=1
  if [[ "$app_committed" != 1 && "$status" == 0 ]]; then status=1; fi
  trap - EXIT
  trap '' HUP INT TERM USR1
  if [[ -n "$app_build_pid" ]]; then kill -TERM "$app_build_pid" 2>/dev/null || true; wait "$app_build_pid" || true; fi
  if [[ -n "$app_child_pid" ]]; then
    kill -TERM -- "-$app_child_pid" 2>/dev/null || true
    sleep 1
    kill -KILL -- "-$app_child_pid" 2>/dev/null || true
    wait "$app_child_pid" || true
  fi
  terminate_stoka_guard_child
  if [[ "$app_committed" != 1 && "${app_schema_change:-0}" == 1 && "$app_mutation" == 1 ]]; then
    [[ "$app_has_stoka" != 1 || -z "$stoka_lock_pid" ]] || release_stoka_deploy_locks || true
    echo "Schema change failed; maintenance, app-pending, backups and candidate retained at $rollback_root. No automatic code or database rollback." >&2
    exit "$status"
  fi
  if [[ "$app_committed" != 1 && "$app_mutation" == 1 ]]; then
    if [[ "${app_selector_old_moved:-0}" == 1 ]] && sudo test -d "${app_selector_backup:-}"; then
      sudo rm -rf -- "$app_selector_live" || rollback_status=1
      sudo mv -- "$app_selector_backup" "$app_selector_live" || rollback_status=1
      node "$app_helper" compare-selector "$app_selector_live" "$rollback_root/frontend-previous-selector.json" || rollback_status=1
    fi
    for ((i=${#app_frontend_keys[@]}-1; i>=0; i--)); do
      if [[ "${app_old_moved[$i]}" == 1 ]] && sudo test -d "${app_backups[$i]}"; then
        sudo rm -rf -- "${app_lives[$i]}" || rollback_status=1
        sudo mv -- "${app_backups[$i]}" "${app_lives[$i]}" || rollback_status=1
        node "$app_helper" compare "${app_lives[$i]}" "$rollback_root/frontend-previous-${app_frontend_keys[$i]}.json" || rollback_status=1
      fi
    done
    for ((i=${#app_backend_keys[@]}-1; i>=0; i--)); do
      [[ "${app_backend_changed[$i]}" == 1 ]] || continue
      app="${app_backend_keys[$i]}"
      case "$app" in
        stoka|richer)
          local image_variable="${app}_stable_image"
          sudo docker image tag "${app_previous_images[$i]}" "${!image_variable}" || rollback_status=1
          app_compose "$app" "${app_previous_roots[$i]}" "${!image_variable}" up -d --no-deps --no-build app || rollback_status=1
          ;;
        *)
          local service="$app"; [[ "$app" != folio ]] || service=trada-folio; [[ "$app" != buttercheck ]] || service=trada-buttercheck
        [[ "$app" != label ]] || service=trada-label; [[ "$app" != pacta ]] || service=trada-pacta
          sudo systemctl stop "$service" || { rollback_status=1; continue; }
          if [[ "$app" == folio && "${app_folio_fence:-0}" == 1 ]] && sudo test -e "$rollback_root/folio-journal.previous.json"; then
            sudo node "$release_root/trada/tooling/scripts/ops/folio-runtime-fence.mjs" restore "$app_plan" "$release_root" || { rollback_status=1; continue; }
          fi
          sudo cp -p -- "$rollback_root/$app.service" "$systemd_unit_dir/.$app.app-restore-$release_id" || rollback_status=1
          sudo mv -f -- "$systemd_unit_dir/.$app.app-restore-$release_id" "$systemd_unit_dir/$service.service" || rollback_status=1
          sudo systemctl daemon-reload || rollback_status=1
          sudo systemctl start "$service" || rollback_status=1
          ;;
      esac
      app_backend_health "$app" || rollback_status=1
    done
    # Verify the restored running processes/images and code, not just HTTP 200.
    node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync(process.argv[1]));fs.writeFileSync(process.argv[2],JSON.stringify({backends:p.expectedBackends}),{mode:0o600})' "$app_plan" "$rollback_root/app-previous-backends.json" || rollback_status=1
    node "$app_helper" backend-verify "$rollback_root/app-previous-backends.json" "$deploy_root" || rollback_status=1
  fi
  if [[ "$app_committed" != 1 && "$rollback_status" == 0 ]]; then
    if [[ "$app_state_changed" == 1 ]]; then
      if [[ -f "$rollback_root/app-source.previous.json" ]]; then
        node "$app_helper" restore-state "$app_state" "$rollback_root/app-source.previous.json" || rollback_status=1
      else node "$app_helper" restore-state "$app_state" || rollback_status=1; fi
    fi
    if [[ "$rollback_status" == 0 && "$app_maintenance" == 1 ]]; then
      bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" "$rollback_root/app-nginx.conf" "$nginx_site" "$rollback_root/app-nginx.pre-restore" || rollback_status=1
      [[ "$rollback_status" != 0 ]] || app_maintenance=0
    fi
    if [[ "$rollback_status" == 0 ]]; then
      for ((i=0; i<${#app_stages[@]}; i++)); do sudo rm -rf -- "${app_stages[$i]}" || rollback_status=1; done
      if [[ "${app_has_selector:-0}" == 1 && -n "${app_selector_stage:-}" ]]; then sudo rm -rf -- "$app_selector_stage" || rollback_status=1; fi
      if [[ "$rollback_status" == 0 ]]; then node "$app_helper" restore-state "$app_pending" || rollback_status=1; fi
    fi
  fi
  if [[ "$app_has_stoka" == 1 && -n "$stoka_lock_pid" ]]; then release_stoka_deploy_locks || rollback_status=1; fi
  if [[ "$rollback_status" != 0 ]]; then echo "App rollback incomplete; app-pending retained. Inspect $rollback_root before any release." >&2; exit 1; fi
  if [[ "$app_committed" == 1 && "$status" != 0 ]]; then echo "App version committed; verification/reopening needs attention. No code rollback attempted. Inspect $rollback_root" >&2; fi
  if [[ "$app_committed" != 1 ]]; then echo "App release failed; original services retained/restored. Evidence: $rollback_root" >&2; fi
  exit "$status"
}
