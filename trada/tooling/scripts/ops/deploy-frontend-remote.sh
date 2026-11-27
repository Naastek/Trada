#!/usr/bin/env bash
# Sourced under the full controller's deployment flock. A batch has one journal
# and one source-state commit; any pre-commit failure rolls every changed App back.

try_frontend_release() {
  local helper="$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs"
  local state="$deploy_root/frontend-source.json"
  local pending="$deploy_root/frontend-pending"
  [[ ! -e "$pending" ]] || { echo 'An interrupted frontend cutover needs recovery; see frontend-pending before any release.' >&2; exit 1; }
  if [[ -f "$release_root/.trada-force-full" ]]; then
    [[ ! -e "$release_root/.trada-app-scope" ]] || { echo 'Explicit App scope cannot be widened to a full release.' >&2; exit 1; }
    if [[ -z "${folio_read_model_recovery_expected:-}" ]]; then
      node "$helper" plan-full "$nginx_site" "$previous_active_release" "$release_root" "$state" "$confirmed_release_head" \
        passauth "$passauth_web_root" selector "${trada_selector_root:-}" formdesk "$formdesk_web_root" stoka "${stoka_web_root:-}" seal "$seal_web_root" expenses "$expenses_web_root" richer "$richer_web_root" calculator "$calculator_web_root" folio "$folio_web_root" buttercheck "$buttercheck_web_root" label "$label_web_root" pacta "${pacta_web_root:-}" > "$rollback_root/frontend-plan.json"
      node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1])); if (["blocked","tooling"].includes(p.mode)) { console.error("Full release stopped by source scope gate: " + p.reasons.join(", ")); process.exit(1) }' "$rollback_root/frontend-plan.json"
      if [[ "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).requiresConfirmation === true' "$rollback_root/frontend-plan.json")" == true ]]; then
        [[ "$(cat "$release_root/.trada-confirm-risky-change" 2>/dev/null)" == "$confirmed_release_head" ]] || { echo 'Migration/seed change requires one human confirmation: --confirm-risky-change.' >&2; exit 1; }
        node "$helper" verify-candidate "$release_root"
        migration_release=1
      fi
    fi
    echo '{"mode":"full","apps":[],"reasons":["explicit-full-release"]}'
    return 0
  fi
  [[ -f "$release_root/.trada-source.json" ]] || return 0
  node "$helper" plan "$previous_active_release" "$release_root" "$state" "$confirmed_release_head" \
    passauth "$passauth_web_root" selector "${trada_selector_root:-}" formdesk "$formdesk_web_root" stoka "${stoka_web_root:-}" seal "$seal_web_root" expenses "$expenses_web_root" richer "$richer_web_root" calculator "$calculator_web_root" folio "$folio_web_root" buttercheck "$buttercheck_web_root" label "$label_web_root" pacta "${pacta_web_root:-}" > "$rollback_root/frontend-plan.json"
  cat "$rollback_root/frontend-plan.json"
  if [[ -f "$release_root/.trada-app-scope" ]]; then
    node "$helper" scope "$rollback_root/frontend-plan.json" "$release_root/.trada-app-scope"
  fi
  local mode app i j root_variable workspace old_commit api_path candidate
  mode="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).mode' "$rollback_root/frontend-plan.json")"
  if [[ -e "$release_root/.trada-images-request.json" && "$mode" != app ]]; then echo 'Prebuilt images require a selected backend App.' >&2; exit 1; fi
  if [[ -e "$release_root/.trada-apps-request.json" && "$mode" != frontend && "$mode" != app ]]; then echo 'Prebuilt Apps require a selected frontend surface.' >&2; exit 1; fi
  if [[ "$mode" == noop ]]; then
    deployment_committed=1
    echo "TRADA_DEPLOY_RESULT noop - $confirmed_release_head"
    exit 0
  fi
  if [[ "$mode" == blocked || "$mode" == tooling || "$mode" == full ]]; then
    echo 'Release stopped before mutation. Review the listed blockers; deployment-tool changes require --tools-only. Automatic widening to a full release is disabled.' >&2
    exit 1
  fi
  [[ "$mode" == frontend || "$mode" == app ]] || { echo 'Unknown release plan; refusing execution.' >&2; exit 1; }
  # Tools are an independent immutable overlay, not an application installer.
  # Commit them before building; App rollback leaves the verified tools installed.
  if node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(p.reasons.includes("deployment-tools-changed")?0:1)' "$rollback_root/frontend-plan.json"; then
    mixed_tooling_committed=1
    node "$release_root/trada/tooling/scripts/ops/tooling-release-state.mjs" commit "$deploy_root" "$previous_active_release" "$release_root" "$confirmed_release_head"
    node "$release_root/trada/tooling/scripts/ops/tooling-release-state.mjs" proof "$deploy_root" "$previous_active_release" "$confirmed_release_head"
  fi
  [[ "$mode" == frontend ]] || return 0

  frontend_helper="$helper"
  frontend_state="$state"
  frontend_pending="$pending"
  frontend_committed=0
  frontend_state_present=0
  frontend_state_write_started=0
  frontend_build_pid=''
  frontend_timing_start=$SECONDS
  frontend_apps=()
  frontend_lives=()
  frontend_stages=()
  frontend_stage_owned=()
  frontend_backups=()
  frontend_old_moved=()
  frontend_swapped=()
  frontend_surface_args=()
  frontend_has_selector=0
  frontend_selector_live=''
  frontend_selector_stage=''
  frontend_selector_backup=''
  frontend_selector_stage_owned=0
  frontend_selector_old_moved=0
  frontend_selector_swapped=0
  frontend_selector_args=()
  while IFS= read -r app; do
    case "$app" in passauth|formdesk|stoka|seal|expenses|richer|calculator|folio|buttercheck|label|pacta) ;; *) echo 'Unsupported frontend app' >&2; exit 1 ;; esac
    frontend_apps+=("$app")
  done < <(node -e 'for (const app of JSON.parse(require("fs").readFileSync(process.argv[1])).apps) console.log(app)' "$rollback_root/frontend-plan.json")
  frontend_count=${#frontend_apps[@]}
  ((frontend_count > 0)) || { echo 'Empty frontend release scope' >&2; exit 1; }
  frontend_runtime_commit="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).runtimeCommit' "$rollback_root/frontend-plan.json")"
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    root_variable="${app}_web_root"
    [[ -n "${!root_variable:-}" ]] || { echo "Missing static root for $app; a full release must establish its topology first" >&2; exit 1; }
    frontend_lives[$i]="${!root_variable}"
    frontend_stages[$i]="$(dirname "${!root_variable}")/.$app.frontend-stage-$release_id"
    frontend_backups[$i]="$(dirname "${!root_variable}")/.$app.frontend-previous-$release_id"
    frontend_old_moved[$i]=0
    frontend_stage_owned[$i]=0
    frontend_swapped[$i]=0
    frontend_surface_args+=("$app" "${frontend_lives[$i]}" "${frontend_backups[$i]}")
    if [[ "$app" == passauth ]]; then
      [[ -n "${trada_selector_root:-}" ]] || { echo "Missing static root for selector; a full release must establish its topology first" >&2; exit 1; }
      frontend_has_selector=1
      frontend_selector_live="$trada_selector_root"
      frontend_selector_stage="$(dirname "$trada_selector_root")/.selector.frontend-stage-$release_id"
      frontend_selector_backup="$(dirname "$trada_selector_root")/.selector.frontend-previous-$release_id"
      frontend_selector_args=(--selector "$frontend_selector_live" "$frontend_selector_backup")
    fi
  done
  trap 'frontend_exit "$?"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap - USR1
  if [[ -f "$state" ]]; then
    cp -- "$state" "$rollback_root/frontend-source.previous.json"
    frontend_state_present=1
  fi
  local reserved=() other_app other_root_variable
  # Validate every directory and baseline before installing or changing anything.
  sudo cat -- "$nginx_site" > "$rollback_root/frontend-nginx.conf"
  node "$helper" nginx "$release_root/.trada-source.json" "$rollback_root/frontend-nginx.conf"
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    reserved=("$trada_selector_root")
    for other_app in passauth formdesk stoka seal expenses richer calculator folio buttercheck label pacta; do
      [[ "$other_app" == "$app" ]] && continue
      other_root_variable="${other_app}_web_root"
      reserved+=("${!other_root_variable:-}")
    done
    node "$helper" paths "${frontend_lives[$i]}" "${reserved[@]}" "$remote_root" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" "$expenses_data_dir" "$richer_storage_dir" "$richer_backup_dir" "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "${pacta_data_dir:-}" "$formdesk_sqlite_path" "$seal_sqlite_path" "$expenses_sqlite_path" "$calculator_sqlite_path" "$folio_sqlite_path" "$label_sqlite_path" "$nginx_site"
    old_commit="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).expectedFrontendCommits[process.argv[2]]' "$rollback_root/frontend-plan.json" "$app")"
    node "$helper" public "${frontend_lives[$i]}" "$public_origin" "$app" "$old_commit"
    [[ ! -e "${frontend_stages[$i]}" && ! -L "${frontend_stages[$i]}" && ! -e "${frontend_backups[$i]}" && ! -L "${frontend_backups[$i]}" ]] || { echo 'Frontend stage or backup already exists' >&2; exit 1; }
  done
  if [[ "$frontend_has_selector" == 1 ]]; then
    reserved=()
    for other_app in passauth formdesk stoka seal expenses richer calculator folio buttercheck label pacta; do
      other_root_variable="${other_app}_web_root"
      reserved+=("${!other_root_variable:-}")
    done
    node "$helper" paths-selector "$frontend_selector_live" "${reserved[@]}" "$remote_root" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" "$expenses_data_dir" "$richer_storage_dir" "$richer_backup_dir" "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "${pacta_data_dir:-}" "$formdesk_sqlite_path" "$seal_sqlite_path" "$expenses_sqlite_path" "$calculator_sqlite_path" "$folio_sqlite_path" "$label_sqlite_path" "$nginx_site"
    node "$helper" public-selector "$frontend_selector_live" "$public_origin"
    [[ ! -e "$frontend_selector_stage" && ! -L "$frontend_selector_stage" && ! -e "$frontend_selector_backup" && ! -L "$frontend_selector_backup" ]] || { echo 'Frontend stage or backup already exists' >&2; exit 1; }
  fi
  checkpoint frontend-baseline
  cd "$release_root"
  export TRADA_RELEASE_COMMIT="$confirmed_release_head"
  checkpoint frontend-install
  node "$release_root/trada/tooling/scripts/ops/frontend-release-build.mjs" "$release_root" "${frontend_apps[@]}" &
  frontend_build_pid=$!
  local frontend_build_status=0
  wait "$frontend_build_pid" || frontend_build_status=$?
  frontend_build_pid=''
  [[ "$frontend_build_status" == 0 ]] || exit "$frontend_build_status"
  checkpoint frontend-build
  # Build and checksum every candidate before starting the batch cutover.
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    workspace="$app"
    [[ "$app" != passauth ]] || workspace=platform
    node "$helper" inventory "$release_root/frontend/apps/$workspace/dist" "$rollback_root/frontend-dist-$app.json"
    sudo mkdir -- "${frontend_stages[$i]}"
    frontend_stage_owned[$i]=1
    sudo rsync -a --delete "$release_root/frontend/apps/$workspace/dist/" "${frontend_stages[$i]}/"
    sudo node "$helper" compare "${frontend_stages[$i]}" "$rollback_root/frontend-dist-$app.json"
    sudo node "$helper" carry-assets "${frontend_lives[$i]}" "${frontend_stages[$i]}" "$app" "$state" "$previous_active_release" > "$rollback_root/frontend-retained-$app.json"
    sudo node "$release_root/trada/tooling/scripts/ops/public-static-files.mjs" prepare "${frontend_stages[$i]}"
    sudo -u www-data node --input-type=module - "${frontend_stages[$i]}" < <(cat "$release_root/trada/tooling/scripts/ops/public-static-files.mjs"; printf '\nverifyPublicStatic(process.argv[2]);\n')
    node "$helper" inventory "${frontend_stages[$i]}" "$rollback_root/frontend-candidate-$app.json"
    node "$helper" inventory "${frontend_lives[$i]}" "$rollback_root/frontend-previous-$app.json"
  done
  if [[ "$frontend_has_selector" == 1 ]]; then
    node "$helper" inventory-selector "$release_root/frontend/apps/platform/dist-selector" "$rollback_root/frontend-dist-selector.json"
    sudo mkdir -- "$frontend_selector_stage"
    frontend_selector_stage_owned=1
    sudo rsync -a --delete "$release_root/frontend/apps/platform/dist-selector/" "$frontend_selector_stage/"
    sudo node "$helper" compare-selector "$frontend_selector_stage" "$rollback_root/frontend-dist-selector.json"
    sudo node "$release_root/trada/tooling/scripts/ops/public-static-files.mjs" prepare "$frontend_selector_stage"
    sudo -u www-data node --input-type=module - "$frontend_selector_stage" < <(cat "$release_root/trada/tooling/scripts/ops/public-static-files.mjs"; printf '\nverifyPublicStatic(process.argv[2]);\n')
    node "$helper" inventory-selector "$frontend_selector_stage" "$rollback_root/frontend-candidate-selector.json"
    node "$helper" inventory-selector "$frontend_selector_live" "$rollback_root/frontend-previous-selector.json"
  fi
  node "$helper" pending ${frontend_selector_args[@]+"${frontend_selector_args[@]}"} "$pending" "$rollback_root" "$state" "${frontend_surface_args[@]}"
  checkpoint frontend-before-swap
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    frontend_old_moved[$i]=1
    sudo mv -- "${frontend_lives[$i]}" "${frontend_backups[$i]}"
    checkpoint frontend-after-old-move
    checkpoint "frontend-after-old-move-$app"
    node "$helper" compare "${frontend_backups[$i]}" "$rollback_root/frontend-previous-$app.json"
    printf 'trada-frontend-backup-v1:%s\n' "$app" | sudo tee "${frontend_backups[$i]}/.trada-frontend-backup" >/dev/null
    frontend_swapped[$i]=1
    sudo mv -- "${frontend_stages[$i]}" "${frontend_lives[$i]}"
    checkpoint frontend-after-swap
    checkpoint "frontend-after-swap-$app"
  done
  if [[ "$frontend_has_selector" == 1 ]]; then
    frontend_selector_old_moved=1
    sudo mv -- "$frontend_selector_live" "$frontend_selector_backup"
    checkpoint frontend-after-old-move-selector
    node "$helper" compare-selector "$frontend_selector_backup" "$rollback_root/frontend-previous-selector.json"
    printf 'trada-frontend-backup-v1:selector\n' | sudo tee "$frontend_selector_backup/.trada-frontend-backup" >/dev/null
    frontend_selector_swapped=1
    sudo mv -- "$frontend_selector_stage" "$frontend_selector_live"
    checkpoint frontend-after-swap-selector
  fi
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    node "$helper" public "${frontend_lives[$i]}" "$public_origin" "$app" "$confirmed_release_head"
    api_path="/trada/$app/api/bootstrap"
    case "$app" in
      stoka) api_path="/trada/stoka/api/me" ;;
      expenses) api_path="/trada/expenses/api/rules/state" ;;
      passauth) api_path="/trada/passauth/api/passauth/accounts" ;;
    esac
    wait_for_http_status "frontend-protected-api-$app" "$public_origin$api_path" '401'
  done
  if [[ "$frontend_has_selector" == 1 ]]; then
    node "$helper" public-selector "$frontend_selector_live" "$public_origin"
  fi
  checkpoint frontend-before-commit
  frontend_state_write_started=1
  node "$helper" state --retained-dir "$rollback_root" ${frontend_selector_args[@]+"${frontend_selector_args[@]}"} "$state" "$release_root/.trada-source.json" "$frontend_runtime_commit" "$(basename "$previous_active_release")" "${frontend_surface_args[@]}"
  checkpoint frontend-after-state
  rm -- "$pending"
  frontend_committed=1
  local scope
  scope="$(IFS=,; echo "${frontend_apps[*]}")"
  printf 'TRADA_DEPLOY_RESULT frontend %s %s\n' "$scope" "$confirmed_release_head"
  echo "Frontend release committed: $scope $confirmed_release_head"
  echo "Frontend deploy elapsed: $((SECONDS - frontend_timing_start))s"
  local cleanup_status=0
  for ((i=0; i<frontend_count; i++)); do
    app="${frontend_apps[$i]}"
    for candidate in "$(dirname "${frontend_lives[$i]}")/.$app.frontend-previous-"*; do
      [[ "$candidate" != "${frontend_backups[$i]}" && -d "$candidate" && ! -L "$candidate" ]] || continue
      if [[ -f "$candidate/.trada-frontend-backup" && "$(cat "$candidate/.trada-frontend-backup")" == "trada-frontend-backup-v1:$app" ]]; then
        sudo rm -rf -- "$candidate" || cleanup_status=1
      fi
    done
    for candidate in "$(dirname "${frontend_lives[$i]}")/.$app.frontend-stage-"*; do
      [[ -d "$candidate" && ! -L "$candidate" ]] || continue
      sudo rm -rf -- "$candidate" || cleanup_status=1
    done
  done
  if [[ "$frontend_has_selector" == 1 ]]; then
    for candidate in "$(dirname "$frontend_selector_live")/.selector.frontend-previous-"*; do
      [[ "$candidate" != "$frontend_selector_backup" && -d "$candidate" && ! -L "$candidate" ]] || continue
      if [[ -f "$candidate/.trada-frontend-backup" && "$(cat "$candidate/.trada-frontend-backup")" == "trada-frontend-backup-v1:selector" ]]; then
        sudo rm -rf -- "$candidate" || cleanup_status=1
      fi
    done
    for candidate in "$(dirname "$frontend_selector_live")/.selector.frontend-stage-"*; do
      [[ -d "$candidate" && ! -L "$candidate" ]] || continue
      sudo rm -rf -- "$candidate" || cleanup_status=1
    done
  fi
  if [[ "${mixed_tooling_committed:-0}" != 1 ]]; then rm -rf -- "$release_root" || cleanup_status=1; fi
  rm -rf -- "$rollback_root" || cleanup_status=1
  if [[ "$cleanup_status" != 0 ]]; then echo "Frontend release is committed; temporary artifact cleanup needs attention under $rollback_root / $release_root" >&2; fi
  exit 0
}

frontend_exit() {
  local status="$1" i app
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -n "${frontend_build_pid:-}" ]]; then
    kill -TERM "$frontend_build_pid" 2>/dev/null || true
    wait "$frontend_build_pid" || true
    frontend_build_pid=''
  fi
  if [[ "$status" != 0 && "$frontend_committed" == 1 ]]; then
    echo 'Frontend release was already committed; cleanup was interrupted. Read the deployed version before retrying.' >&2
  fi
  if [[ "$frontend_committed" != 1 ]]; then
    # Reverse the complete batch, including Apps swapped before the failing App.
    if [[ "${frontend_selector_old_moved:-0}" == 1 ]] && sudo test -d "${frontend_selector_backup:-}"; then
      if [[ "${frontend_selector_swapped:-0}" == 1 ]]; then sudo rm -rf -- "$frontend_selector_live" || { echo 'Frontend rollback blocked; evidence retained' >&2; exit 1; }; fi
      sudo rm -f -- "$frontend_selector_backup/.trada-frontend-backup"
      sudo mv -- "$frontend_selector_backup" "$frontend_selector_live" || { echo 'Frontend rollback failed; evidence retained' >&2; exit 1; }
      node "$frontend_helper" compare-selector "$frontend_selector_live" "$rollback_root/frontend-previous-selector.json" || exit 1
    fi
    for ((i=frontend_count-1; i>=0; i--)); do
      app="${frontend_apps[$i]}"
      if [[ "${frontend_old_moved[$i]}" == 1 ]] && sudo test -d "${frontend_backups[$i]}"; then
        if [[ "${frontend_swapped[$i]}" == 1 ]]; then sudo rm -rf -- "${frontend_lives[$i]}" || { echo 'Frontend rollback blocked; evidence retained' >&2; exit 1; }; fi
        sudo rm -f -- "${frontend_backups[$i]}/.trada-frontend-backup"
        sudo mv -- "${frontend_backups[$i]}" "${frontend_lives[$i]}" || { echo 'Frontend rollback failed; evidence retained' >&2; exit 1; }
        node "$frontend_helper" compare "${frontend_lives[$i]}" "$rollback_root/frontend-previous-$app.json" || exit 1
      fi
    done
    if [[ "$frontend_state_write_started" == 1 ]]; then
      if [[ "$frontend_state_present" == 1 ]]; then
        node "$frontend_helper" restore-state "$frontend_state" "$rollback_root/frontend-source.previous.json" || exit 1
      else
        node "$frontend_helper" restore-state "$frontend_state" || exit 1
      fi
    fi
    for ((i=0; i<frontend_count; i++)); do
      if [[ "${frontend_stage_owned[$i]}" == 1 ]]; then sudo rm -rf -- "${frontend_stages[$i]}" || exit 1; fi
    done
    if [[ "${frontend_selector_stage_owned:-0}" == 1 ]]; then sudo rm -rf -- "$frontend_selector_stage" || exit 1; fi
    rm -f -- "$frontend_pending"
    echo "Frontend release failed; previous source state retained. Evidence: $rollback_root" >&2
  fi
  exit "$status"
}
