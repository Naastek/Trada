# Sourced only by the confirmed full-release controller. No action on source.
folio_read_model_requested=0
folio_read_model_fenced=0
folio_read_model_state_dir="${TRADA_FOLIO_CUTOVER_DIR:-/var/lib/trada-folio-cutover}"
folio_read_model_journal="$folio_read_model_state_dir/pending.json"
folio_read_model_guard="$folio_read_model_state_dir/guard.mjs"
folio_read_model_source=""
folio_read_model_recovery_expected=""
folio_read_model_failed_release=""

folio_read_model_preflight() {
  [[ "$folio_read_model_state_dir" == /* ]] || return 1
  require_systemd_unquoted_path TRADA_FOLIO_CUTOVER_DIR "$folio_read_model_state_dir"
  if [[ -f "$release_root/.trada-folio-read-model" ]]; then
    [[ -f "$release_root/.trada-force-full" ]] || {
      echo 'Read-model cutover requires an explicit full release.' >&2; return 1;
    }
    folio_read_model_requested=1
  fi
  if [[ -f "$release_root/.trada-folio-read-model-recovery" ]]; then
    [[ ( "$folio_read_model_requested" == 1 || -f "$release_root/.trada-tools-only" ) ]] || return 1
    folio_read_model_recovery_expected="$(cat "$release_root/.trada-folio-read-model-recovery")"
    [[ "$folio_read_model_recovery_expected" =~ ^[a-f0-9]{40}$ ]] || return 1
    if [[ ! -f "$release_root/.trada-tools-only" && "$confirmed_release_head" == "$folio_read_model_recovery_expected" ]]; then
      echo 'Recovery requires a candidate commit distinct from the failed release.' >&2
      return 1
    fi
    sudo test -s "$folio_read_model_journal" || return 1
    local recovery_state
    recovery_state="$(sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" inspect-recovery --journal "$folio_read_model_journal")" || return 1
    RECOVERY_STATE="$recovery_state" node --input-type=module -e '
      const j=JSON.parse(process.env.RECOVERY_STATE);
      if(j.phase!=="recovery-required" || j.commit!==process.argv[1] || j.previousRelease!==process.argv[2] ||
        j.releasePath===process.argv[2]) process.exit(1)
    ' "$folio_read_model_recovery_expected" "$previous_active_release" || return 1
    folio_read_model_failed_release="$(RECOVERY_STATE="$recovery_state" node --input-type=module -e 'console.log(JSON.parse(process.env.RECOVERY_STATE).releasePath)')" || return 1
    sudo cmp -s "$folio_read_model_guard" "$folio_read_model_failed_release/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" || return 1
    sudo test -s "$folio_read_model_state_dir/runtime.env" || return 1
    sudo test -s "$systemd_unit_dir/trada-folio.service.d/90-read-model-fence.conf" || return 1
    ! sudo systemctl is-active --quiet trada-folio || return 1
    [[ "$(sudo systemctl show trada-folio -p MainPID --value)" == 0 ]] || return 1
    sudo grep -Fq 'TRADA_MAINTENANCE_GATE' "$nginx_site" || return 1
    wait_for_http_status read-model-recovery-maintenance https://127.0.0.1/trada/ '503' insecure || return 1
    # Arm the durable-fence failure path before any build, backup or service mutation.
    maintenance_active=1
    folio_read_model_fenced=1
  fi
  if sudo test -e "$folio_read_model_journal" || sudo test -L "$folio_read_model_journal"; then
    sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" verify --journal "$folio_read_model_journal" || return 1
    if [[ -z "$folio_read_model_recovery_expected" && ! -f "$release_root/.trada-tools-only" ]]; then
      sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" inspect --journal "$folio_read_model_journal" |
        node --input-type=module -e 'let raw="";for await(const c of process.stdin)raw+=c;if(JSON.parse(raw).phase!=="active")throw Error("Pending read-model recovery must be reconciled before a new release")' || return 1
    fi
  fi
}

# Once Folio runs on Core PostgreSQL (DATABASE_URL configured and no active
# read-model systemd drop-in fence), an active historical journal stays only
# as a backup/retention anchor and must not force deprecated --folio-read-model.
folio_is_core_pg_active() {
  [[ -n "${folio_env_file:-}" ]] || return 1
  sudo test -f "$folio_env_file" || return 1
  sudo grep -Eq '^[[:space:]]*(export[[:space:]]+)?DATABASE_URL=.+' "$folio_env_file" || return 1
  ! sudo test -e "$systemd_unit_dir/trada-folio.service.d/90-read-model-fence.conf" || return 1
  sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" inspect --journal "$folio_read_model_journal" 2>/dev/null |
    node --input-type=module -e 'let raw="";for await(const c of process.stdin)raw+=c;process.exit(JSON.parse(raw).phase==="active"?0:1)'
}

# A scoped release may update Folio only through the active-fence binding
# recorded by the backend planner. Full releases still require explicit handling
# unless Folio has already migrated to Core PostgreSQL without a live drop-in fence.
folio_read_model_require_backend_mode() {
  if sudo test -e "$folio_read_model_journal" || sudo test -L "$folio_read_model_journal"; then
    if folio_is_core_pg_active; then
      return 0
    fi
    if [[ ! -f "$release_root/.trada-force-full" && -f "$rollback_root/frontend-plan.json" ]] &&
      node -e '
        const p=JSON.parse(require("fs").readFileSync(process.argv[1]));
        const fence=p.expectedBackends?.folio?.readModelFence;
        process.exit(p.mode==="app" && (!p.backendApps.includes("folio") ||
          (fence?.journalPath===process.argv[2] && fence.journalBinding.phase==="active")) ? 0 : 1)
      ' "$rollback_root/frontend-plan.json" "$folio_read_model_journal"; then
      return 0
    fi
    [[ "$folio_read_model_requested" == 1 ]] || {
      echo 'Folio is persistently fenced; backend releases require explicit read-model handling.' >&2; return 1;
    }
  fi
}

# The logical current link still names the old release after an interrupted
# cutover. Verify the actual failed candidate across every already-switched
# surface before allowing a new commit to touch services or data.
folio_read_model_verify_failed_topology() {
  [[ -n "$folio_read_model_recovery_expected" && -n "$folio_read_model_failed_release" ]] || return 1
  local app unit package cwd command project container revision index pid process_cwd
  local units=(passauth formdesk seal expenses calculator trada-folio trada-buttercheck trada-label trada-pacta)
  local packages=(platform formdesk seal expenses calculator folio buttercheck label pacta)
  for index in "${!units[@]}"; do
    unit="${units[$index]}"
    package="${packages[$index]}"
    cwd="$(sudo systemctl show "$unit" -p WorkingDirectory --value)" || return 1
    command="$(sudo systemctl show "$unit" -p ExecStart --value)" || return 1
    [[ "$cwd" == "$folio_read_model_failed_release" &&
       ( "$command" == *"/usr/bin/node ./backend/apps/$package/dist-server/server/index.js"* ||
         "$command" == *"/usr/bin/npm --workspace ./backend/apps/$package run start"* ) ]] || {
      echo "Recovery service identity differs from the failed candidate: $unit" >&2
      return 1
    }
    if [[ "$unit" != trada-folio ]]; then
      sudo systemctl is-active --quiet "$unit" || return 1
      pid="$(sudo systemctl show "$unit" -p MainPID --value)" || return 1
      [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
      process_cwd="$(sudo readlink -f "/proc/$pid/cwd")" || return 1
      [[ "$process_cwd" == "$folio_read_model_failed_release" ]] || {
        echo "Recovery running process differs from the failed candidate: $unit" >&2
        return 1
      }
    fi
  done
  for project in "$stoka_project" "$richer_project"; do
    container="$(sudo docker ps --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=app' --format '{{.ID}}')" || return 1
    [[ "$container" =~ ^[a-f0-9]+$ ]] || {
      echo "Recovery requires exactly one running $project app container." >&2
      return 1
    }
    revision="$(sudo docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$container")" || return 1
    [[ "$revision" == "$folio_read_model_recovery_expected" ]] || {
      echo "Recovery container revision differs from the failed candidate: $project" >&2
      return 1
    }
  done
  local -a sources=(
    frontend/apps/platform/dist frontend/apps/platform/dist-selector
    frontend/apps/formdesk/dist frontend/apps/stoka/dist
    frontend/apps/seal/dist frontend/apps/expenses/dist
    frontend/apps/richer/dist frontend/apps/calculator/dist
    frontend/apps/folio/dist frontend/apps/buttercheck/dist frontend/apps/label/dist frontend/apps/pacta/dist
  )
  local -a lives=(
    "$passauth_web_root" "$trada_selector_root" "$formdesk_web_root" "$stoka_web_root"
    "$seal_web_root" "$expenses_web_root" "$richer_web_root" "$calculator_web_root"
    "$folio_web_root" "$buttercheck_web_root" "$label_web_root" "$pacta_web_root"
  )
  local -a apps=(
    passauth selector formdesk stoka seal expenses richer calculator folio buttercheck label pacta
  )
  for index in "${!sources[@]}"; do
    local source="$folio_read_model_failed_release/${sources[$index]}"
    local live="${lives[$index]}"
    local app="${apps[$index]}"
    [[ -d "$source" && ! -L "$source" && -d "$live" && ! -L "$live" ]] || return 1
    [[ -z "$(sudo find "$source" "$live" -type l -print -quit)" ]] || return 1
    if [[ "$app" != selector && -f "$folio_read_model_failed_release/.trada-static-retained.json" ]]; then
      sudo node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" verify-full-static "$source" "$live" "$app" "$folio_read_model_failed_release/.trada-static-retained.json" >/dev/null || {
        echo "Recovery static bytes differ from the failed candidate: ${sources[$index]}" >&2
        return 1
      }
    else
      sudo diff -qr -- "$source" "$live" >/dev/null || {
        echo "Recovery static bytes differ from the failed candidate: ${sources[$index]}" >&2
        return 1
      }
    fi
  done
  local failed_rollback="$deploy_root/rollbacks/$(basename "$folio_read_model_failed_release")"
  for app in stoka richer; do
    sudo test -s "$failed_rollback/$app.postgres.json" || return 1
    sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs"       verify "$failed_rollback/$app.postgres.json" || return 1
  done
}

# Run before maintenance: validate actual file definitions without inheriting a
# token from another sourced env. No credential creation, copying or logging.
folio_read_model_probe_preflight() {
  [[ "$folio_read_model_requested" == 1 ]] || return 0
  sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-probe.mjs" preflight "$passauth_env_file" "$folio_env_file"
}

verify_stoka_projection_locks() {
  local operation="$1" marker
  [[ "$stoka_lock_input_fd" == 8 ]] || return 1
  stoka_projection_ack=$(( ${stoka_projection_ack:-0} + 1 ))
  marker="TRADA_DEPLOY_PROJECTION_LOCK_$$_$stoka_projection_ack"
  python3 "$release_root/trada/tooling/scripts/ops/stoka-projection-lock.py" "$operation" "$marker" || return 1
  wait_for_lock_marker "$marker"
}

# Called in the controller shell only, after all consumer swaps and identity
# checks. Shared mutation access permits projections but still excludes restore.
folio_read_model_allow_projections() {
  [[ "$folio_read_model_requested" == 1 ]] || return 0
  [[ "$folio_read_model_fenced" == 1 && "$maintenance_active" == 1 && "${stoka_projection_phase:-0}" == 0 ]] || return 1
  assert_stoka_deploy_locks_held || return 1
  stoka_projection_phase_attempted=1
  verify_stoka_projection_locks transition || return 1
  stoka_projection_phase=1
  assert_stoka_deploy_locks_held
}

folio_read_model_prepare() {
  [[ "$folio_read_model_requested" == 1 ]] || return 0
  [[ "$maintenance_active" == 1 ]] || return 1
  ! sudo systemctl is-active --quiet trada-folio || { echo 'Old Folio writer is still active.' >&2; return 1; }
  sudo test -s "$quiesced_backup_root/folio.sqlite" || return 1
  sudo test -s "$quiesced_backup_root/backup-manifest.json" || return 1
  local candidate_guard="$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs"
  sudo node "$candidate_guard" secure-directory --directory "$folio_read_model_state_dir"
  folio_read_model_source="$(sudo bash -c 'set -euo pipefail
    set -a; source "$1"; set +a
    cd "$2"
    node --input-type=module -e '\''
      import {existsSync, readFileSync} from "node:fs";
      import {loadFeishuConfig} from "./backend/apps/folio/dist-server/server/feishuClient.js";
      import {feishuSourceIdentity} from "./backend/apps/folio/dist-server/server/feishuReadClient.js";
      const journal = existsSync(process.argv[1]) ? JSON.parse(readFileSync(process.argv[1], "utf8")) : null;
      const mode = journal?.runtimeMode === "primary" && journal.primaryBackupInitialized === true ? "primary" : undefined;
      const config = loadFeishuConfig(process.env, mode);
      if (!config) throw Error("Folio source missing");
      console.log(feishuSourceIdentity(config));
    '\'' "$3"
  ' bash "$folio_env_file" "$release_root" "$folio_read_model_journal")"
  [[ "$folio_read_model_source" =~ ^[0-9a-f]{64}$ ]] || return 1
  local backup_digest
  backup_digest="$(sudo node --input-type=module -e 'import {readFileSync} from "node:fs"; import {createHash} from "node:crypto"; console.log(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"))' "$quiesced_backup_root/backup-manifest.json")"
  local prepare_command=prepare existing_commit=""
  local prepare_args=(--journal "$folio_read_model_journal" --release "$release_root" --previous "$previous_active_release" --commit "$confirmed_release_head" --database "$folio_sqlite_path" --source "$folio_read_model_source" --backup "$backup_digest")
  if [[ -n "$folio_read_model_recovery_expected" ]]; then
    prepare_command=prepare-failed-commit
    prepare_args+=(--expected-commit "$folio_read_model_recovery_expected")
  elif sudo test -e "$folio_read_model_journal"; then
    existing_commit="$(sudo node "$candidate_guard" inspect --journal "$folio_read_model_journal" | node --input-type=module -e 'let raw="";for await(const c of process.stdin)raw+=c;const s=JSON.parse(raw);if(s.phase!=="active")process.exit(1);console.log(s.commit)')"
    [[ "$existing_commit" =~ ^[0-9a-f]{40}$ ]] || return 1
    prepare_command=prepare-next
    prepare_args+=(--expected-commit "$existing_commit")
  fi
  sudo node "$candidate_guard" "$prepare_command" "${prepare_args[@]}"
  # Prepared denies all read-model startup until the independent fence is durable.
  sudo node "$candidate_guard" install-fence --journal "$folio_read_model_journal" \
    --guard "$folio_read_model_guard" --runtime-env "$folio_read_model_state_dir/runtime.env" \
    --drop-in "$systemd_unit_dir/trada-folio.service.d/90-read-model-fence.conf" \
    --database "$folio_sqlite_path" --source "$folio_read_model_source"
  sudo systemctl daemon-reload
  sudo node "$folio_read_model_guard" advance --journal "$folio_read_model_journal" --expected prepared --phase initializing
  checkpoint folio-read-model-fenced
}


# All web, unit and container identities have already switched and passed health
# checks when this runs. Preparation failures can use the existing exact failed-
# candidate recovery path instead of inventing a pre-swap topology exception.
folio_primary_initialize() {
  [[ "$folio_read_model_requested" == 1 ]] || return 0
  local runtime_mode
  runtime_mode="$(sudo node --input-type=module -e 'import{readFileSync}from"node:fs";console.log(JSON.parse(readFileSync(process.argv[1],"utf8")).runtimeMode??"read-model")' "$folio_read_model_journal")"
  [[ "$runtime_mode" == primary ]] || return 0
  local retained initialized
  retained="$(sudo node --input-type=module -e 'import{readFileSync}from"node:fs";console.log(JSON.parse(readFileSync(process.argv[1],"utf8")).primaryRetained)' "$folio_read_model_journal")"
  initialized="$(sudo node --input-type=module -e 'import{readFileSync}from"node:fs";console.log(JSON.parse(readFileSync(process.argv[1],"utf8")).primaryBackupInitialized===true?"yes":"no")' "$folio_read_model_journal")"
  sudo bash -c 'set -euo pipefail; set -a; source "$1"; source "$2/runtime.env"; set +a; cd "$3"
    export FOLIO_PRIMARY_APPROVED_SCOPE="$2/primary-approved.json"
    if [[ "$6" != yes ]]; then
      node backend/apps/folio/dist-server/server/primaryCutover.js database "$5"
      node backend/apps/folio/dist-server/server/primaryCutover.js backup-configuration "$5"
    fi
    node backend/apps/folio/dist-server/server/primaryCutover.js database-ready "$4"
  ' primary-initialize "$folio_env_file" "$folio_read_model_state_dir" "$release_root" "$folio_sqlite_path" "$retained" "$initialized"
  sudo node "$folio_read_model_guard" advance --journal "$folio_read_model_journal" --expected initializing --phase validating
}

folio_read_model_verify_ready() {
  [[ "$folio_read_model_requested" == 1 ]] || return 0
  sudo node "$folio_read_model_guard" advance --journal "$folio_read_model_journal" --expected initializing --phase validating
  local readiness_seconds
  readiness_seconds="$(sudo node --input-type=module -e 'import{readFileSync}from"node:fs";const j=JSON.parse(readFileSync(process.argv[1],"utf8"));console.log(j.runtimeMode==="primary"&&j.primaryBackupInitialized!==true?600:180)' "$folio_read_model_journal")" || return 1
  # First primary publication includes sequential external write/readback for the full archive.
  # Later upgrades and read-model publication retain their ordinary 180-second budget.
  # The helper keeps credentials in process memory, not argv or curl diagnostics.
  if sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-probe.mjs" wait "$folio_env_file" "$readiness_seconds"; then
    sudo node "$folio_read_model_guard" advance --journal "$folio_read_model_journal" --expected validating --phase active
    checkpoint folio-read-model-ready
    return 0
  fi
  echo 'Folio read-model publication/consumer readiness did not pass; maintenance must remain.' >&2
  return 1
}

folio_read_model_preserve_failure() {
  # Attempt every protection even if another fails. Never restore old units.
  local status=0
  if [[ "$maintenance_active" != 1 ]]; then
    if activate_trada_maintenance "$maintenance_rollback_backup"; then maintenance_active=1; else status=1; fi
  fi
  if sudo test -e "$folio_read_model_journal" || sudo test -L "$folio_read_model_journal"; then
    sudo node "$release_root/trada/tooling/scripts/ops/folio-read-model-cutover.mjs" recovery --journal "$folio_read_model_journal" || status=1
  fi
  sudo systemctl stop trada-folio || status=1
  echo "Folio read-model recovery required; keep maintenance, candidate, backups and journal at $folio_read_model_journal" >&2
  return "$status"
}

# Runs only after current is committed and runtime identities were verified,
# under the controller's deployment flock. Backups, journal, original primary
# database and rollback evidence are deliberately owned by separate policies.
folio_read_model_cleanup_releases() {
  local helper="$release_root/trada/tooling/scripts/ops/folio-release-retention.mjs"
  local plan="$rollback_root/release-retention.json" candidates candidate
  node "$helper" record "$deploy_root" "$folio_read_model_journal" "$confirmed_release_head" >/dev/null || return 1
  node "$helper" plan "$deploy_root" "$folio_read_model_journal" "$confirmed_release_head" > "$plan" || return 1
  candidates="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1])); console.error(`Release retention: ${p.roots.length} obsolete committed source roots; ${p.review.length} historical roots require review`); for(const root of p.roots) console.log(root)' "$plan")" || return 1
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    rm -rf -- "$candidate" || return 1
  done <<< "$candidates"
  folio_read_model_cleanup_static || return 1
  local unit_old
  for unit_old in \
    "$systemd_unit_dir/.passauth.service.trada-old-$release_id" \
    "$systemd_unit_dir/.formdesk.service.trada-old-$release_id" \
    "$systemd_unit_dir/.seal.service.trada-old-$release_id" \
    "$systemd_unit_dir/.expenses.service.trada-old-$release_id" \
    "$systemd_unit_dir/.calculator.service.trada-old-$release_id" \
    "$systemd_unit_dir/.trada-folio.service.trada-old-$release_id" \
    "$systemd_unit_dir/.trada-buttercheck.service.trada-old-$release_id" \
    "$systemd_unit_dir/.trada-label.service.trada-old-$release_id"; do
    [[ -n "$systemd_unit_dir" ]] && sudo rm -rf -- "$unit_old" || true
  done
  [[ -z "${systemd_unit_stage_dir:-}" ]] || sudo rm -rf -- "$systemd_unit_stage_dir" || true
  if declare -F prune_trada_release_images >/dev/null 2>&1; then
    local keep_stoka="" keep_richer=""
    [[ "${stoka_rollback_tag_created:-0}" != 1 ]] || keep_stoka="${stoka_rollback_image:-}"
    [[ "${richer_rollback_tag_created:-0}" != 1 ]] || keep_richer="${richer_rollback_image:-}"
    prune_trada_release_images "$keep_stoka" "$keep_richer"
  fi
}

# The committed full release has replaced these web roots and passed public
# health checks. Only its own transient old trees are disposable; historical
# failed trees, rollback records, images and database evidence stay protected.
folio_read_model_cleanup_static() {
  [[ "${deployment_committed:-0}" == 1 && "${release_id:-}" =~ ^[A-Za-z0-9._-]+$ ]] || return 1
  local prefix old_name live_name old live expected
  local paths=()
  for prefix in passauth selector formdesk seal expenses richer calculator folio buttercheck label stoka; do
    old_name="${prefix}_old"
    old="${!old_name:-}"
    [[ -n "$old" ]] || continue
    live_name="${prefix}_web_root"
    [[ "$prefix" != selector ]] || live_name=trada_selector_root
    live="${!live_name:-}"
    [[ "$live" == /* && "$live" != / ]] || return 1
    expected="$(dirname -- "$live")/.$(basename -- "$live").trada-old-$release_id"
    [[ "$old" == "$expected" ]] || return 1
    ! sudo test -L "$old" || return 1
    if sudo test -e "$old"; then
      sudo test -d "$old" || return 1
      paths+=("$old")
    fi
  done
  if [[ "${#paths[@]}" -gt 0 ]]; then
    for old in "${paths[@]}"; do sudo rm -rf -- "$old" || return 1; done
  fi
  return 0
}
