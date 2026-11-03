#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -ne 39 ]]; then
  echo "deploy-production-remote.sh expected 39 encoded arguments, received $#" >&2
  exit 2
fi

decode_arg() { printf '%s' "$1" | base64 -d; }
systemd_escape() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

remote_root="$(decode_arg "$1")"
passauth_web_root="$(decode_arg "$2")"
trada_selector_root="$(decode_arg "$3")"
formdesk_web_root="$(decode_arg "$4")"
seal_web_root="$(decode_arg "$5")"
passauth_env_file="$(decode_arg "$6")"
passauth_data_dir="$(decode_arg "$7")"
formdesk_sqlite_path="$(decode_arg "$8")"
formdesk_auth_bridge_env_file="$(decode_arg "$9")"
formdesk_data_dir="$(decode_arg "${10}")"
seal_sqlite_path="$(decode_arg "${11}")"
seal_storage_dir="$(decode_arg "${12}")"
seal_auth_bridge_env_file="$(decode_arg "${13}")"
nginx_site="$(decode_arg "${14}")"
nginx_site_bak="$(decode_arg "${15}")"
health_attempts="$(decode_arg "${16}")"
release_token="$(decode_arg "${17}")"
public_origin="$(decode_arg "${18}")"
expenses_web_root="$(decode_arg "${19}")"
expenses_sqlite_path="$(decode_arg "${20}")"
expenses_data_dir="$(dirname "$expenses_sqlite_path")"
expenses_storage_dir="$(decode_arg "${21}")"
expenses_storage_dir="${expenses_storage_dir:-$expenses_data_dir/uploads}"
expenses_env_file="$(decode_arg "${22}")"
fapiaorule_web_root="$(decode_arg "${23}")"
fapiaorule_sqlite_path="$(decode_arg "${24}")"
fapiaorule_storage_dir="$(decode_arg "${25}")"
richer_web_root="$(decode_arg "${26}")"
richer_env_file="$(decode_arg "${27}")"
richer_storage_dir="$(decode_arg "${28}")"
richer_backup_dir="$(decode_arg "${29}")"
calculator_web_root="$(decode_arg "${30}")"
calculator_sqlite_path="$(decode_arg "${31}")"
folio_web_root="$(decode_arg "${32}")"
folio_sqlite_path="$(decode_arg "${33}")"
confirmed_release_head="$(decode_arg "${34}")"
stoka_static_parent="$(decode_arg "${35}")"
buttercheck_web_root="$(decode_arg "${36}")"
label_web_root="$(decode_arg "${37}")"
label_sqlite_path="$(decode_arg "${38}")"
buttercheck_sqlite_path="$(decode_arg "${39}")"
stoka_web_root="$stoka_static_parent/live"
[[ "$confirmed_release_head" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid confirmed release commit' >&2; exit 2; }
calculator_data_dir="$(dirname "$calculator_sqlite_path")"
folio_data_dir="$(dirname "$folio_sqlite_path")"
label_data_dir="$(dirname "$label_sqlite_path")"
buttercheck_data_dir="$(dirname "$buttercheck_sqlite_path")"
label_env_file="${TRADA_LABEL_ENV_FILE:-/etc/trada/label.env}"
capability_env_file="$(dirname "$passauth_env_file")/capabilities/internal.env"
folio_env_file="${TRADA_FOLIO_ENV_FILE:-/etc/trada/folio.env}"
if [[ -z "$fapiaorule_storage_dir" && -n "$fapiaorule_sqlite_path" ]]; then
  fapiaorule_storage_dir="$(dirname "$fapiaorule_sqlite_path")/uploads"
fi

[[ "$release_token" =~ ^[A-Za-z0-9._-]+$ ]] || { echo 'Invalid deployment release token' >&2; exit 2; }
[[ "$public_origin" == https://* ]] || { echo 'Release public origin must use https://' >&2; exit 2; }
public_origin="${public_origin%/}"

deploy_root="$remote_root/.trada-deploy"
incoming_release="$deploy_root/incoming-$release_token"
releases_root="$deploy_root/releases"
release_id="$release_token"
release_root="$releases_root/$release_id"
rollback_root="$deploy_root/rollbacks/$release_id"
current_release_link="$deploy_root/current"
systemd_unit_dir="${TRADA_SYSTEMD_UNIT_DIR:-/etc/systemd/system}"

require_systemd_unquoted_path() {
  local name="$1" value="$2"
  if [[ "$value" =~ [[:space:]%] ]]; then
    echo "$name cannot contain whitespace or percent characters because it is emitted as an unquoted systemd path" >&2
    exit 2
  fi
}
require_systemd_unquoted_path TRADA_DEPLOY_REMOTE_ROOT "$release_root"
require_systemd_unquoted_path TRADA_PASSAUTH_ENV_FILE "$passauth_env_file"
require_systemd_unquoted_path TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE "$formdesk_auth_bridge_env_file"
require_systemd_unquoted_path TRADA_SEAL_AUTH_BRIDGE_ENV_FILE "$seal_auth_bridge_env_file"
require_systemd_unquoted_path TRADA_EXPENSES_ENV_FILE "$expenses_env_file"
require_systemd_unquoted_path TRADA_CALCULATOR_SQLITE_PATH "$calculator_sqlite_path"
require_systemd_unquoted_path TRADA_FOLIO_SQLITE_PATH "$folio_sqlite_path"
require_systemd_unquoted_path TRADA_FOLIO_ENV_FILE "$folio_env_file"
require_systemd_unquoted_path TRADA_LABEL_SQLITE_PATH "$label_sqlite_path"
require_systemd_unquoted_path TRADA_BUTTERCHECK_SQLITE_PATH "$buttercheck_sqlite_path"
require_systemd_unquoted_path TRADA_LABEL_ENV_FILE "$label_env_file"

richer_project="${TRADA_RICHER_COMPOSE_PROJECT:-richer}"
richer_candidate_image="trada-richer-candidate:$release_id"
richer_stable_image="${TRADA_RICHER_STABLE_IMAGE:-trada-richer-app:latest}"
richer_rollback_image="trada-richer-rollback:$release_id"

stoka_env_file="$remote_root/backend/apps/stoka/.env"
stoka_project="${TRADA_STOKA_COMPOSE_PROJECT:-stoka}"
stoka_lock_max_seconds="${TRADA_DEPLOY_DB_LOCK_MAX_SECONDS:-900}"
[[ "$stoka_lock_max_seconds" =~ ^[1-9][0-9]*$ ]] || { echo 'TRADA_DEPLOY_DB_LOCK_MAX_SECONDS must be a positive integer' >&2; exit 2; }
((stoka_lock_max_seconds >= 60 && stoka_lock_max_seconds <= 3600)) || { echo 'TRADA_DEPLOY_DB_LOCK_MAX_SECONDS must be between 60 and 3600' >&2; exit 2; }
stoka_lock_heartbeat_seconds="${TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS:-10}"
[[ "$stoka_lock_heartbeat_seconds" =~ ^[1-9][0-9]*$ ]] || { echo 'TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS must be a positive integer' >&2; exit 2; }
((stoka_lock_heartbeat_seconds * 3 <= stoka_lock_max_seconds)) || { echo 'TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS must be at most one third of the lock idle timeout' >&2; exit 2; }

deployment_backups_root="$deploy_root/backups"
deployment_backup_stage="$deployment_backups_root/.stage-$release_id"
deployment_backup_root="$deployment_backups_root/$release_id"
quiesced_backup_stage="$deployment_backups_root/.stage-$release_id-quiesced"
quiesced_backup_root="$deployment_backups_root/$release_id-quiesced"
identity_lock_control_dir="$deploy_root/identity-lock-$release_id"
identity_lock_fifo="$identity_lock_control_dir/control.fifo"
identity_lock_output="$identity_lock_control_dir/stdout"
identity_lock_error="$identity_lock_control_dir/stderr"
identity_lock_pid=""
identity_lock_input_fd=""
stoka_retirement_pending="$deploy_root/stoka-retirement-pending.json"
stoka_retirement_backups_root="$deploy_root/stoka-retirement-backups"
stoka_retirement_backup_stage="$stoka_retirement_backups_root/.stage-$release_id"
stoka_retirement_backup_root="$stoka_retirement_backups_root/$release_id"
stoka_retirement_receipt="$stoka_retirement_backup_root/snapshot-receipt.json"
stoka_retirement_restored_receipt="$stoka_retirement_backup_root/restored-snapshot-receipt.json"
stoka_release_mode="ordinary"
stoka_retirement_active=0
stoka_retirement_app_stopped=0
stoka_retirement_migration_started=0
stoka_retirement_traffic_may_open=0
stoka_retirement_database_restored=0
stoka_lock_root="$deploy_root/locks/$release_id"
stoka_lock_fifo="$stoka_lock_root/psql.stdin"
stoka_lock_output="$stoka_lock_root/psql.stdout"
stoka_lock_error="$stoka_lock_root/psql.stderr"
stoka_lock_pid=""
stoka_lock_input_fd=""
stoka_locks_acquired=0
stoka_lock_heartbeat=0
stoka_lock_watchdog_pid=""
stoka_lock_watchdog_stop="$stoka_lock_root/watchdog.stop"
stoka_lock_watchdog_failure="$stoka_lock_root/watchdog.failed"
stoka_guard_child_pid=""

mutation_started=0
deployment_committed=0
deployment_interrupted=0
rollback_running=0
termination_signal=""
nginx_mutated=0
maintenance_active=0
folio_v2_cutover=0
folio_v2_marker_seen=0
# This helper only defines guarded cutover functions; sourcing does not mutate state.
source "$incoming_release/trada/tooling/scripts/ops/folio-read-model-deploy.sh"
maintenance_activation_failed=0
stoka_env_mutated=0
previous_stoka_container=""
previous_stoka_image=""
postgres_runtime_captured=0
stoka_candidate_image="trada-stoka-candidate:$release_id"
stoka_candidate_image_built=0
stoka_stable_image="$stoka_project-app:latest"
stoka_rollback_image="trada-stoka-rollback:$release_id"
stoka_stable_tag_mutated=0
stoka_container_switch_attempted=0
stoka_app_stopped=0
stoka_rollback_tag_created=0
previous_active_release="$remote_root"
previous_current_link_present=0
previous_nginx_present=0
previous_seal_enabled_state="disabled"
previous_expenses_enabled_state="disabled"
previous_calculator_enabled_state="disabled"
previous_folio_enabled_state="disabled"
previous_buttercheck_enabled_state="disabled"
previous_label_enabled_state="disabled"
passauth_swapped=0
selector_swapped=0
formdesk_swapped=0
seal_swapped=0
expenses_swapped=0
richer_swapped=0
calculator_swapped=0
folio_swapped=0
buttercheck_swapped=0
label_swapped=0
stoka_swapped=0
passauth_unit_swapped=0
formdesk_unit_swapped=0
seal_unit_swapped=0
expenses_unit_swapped=0
calculator_unit_swapped=0
folio_unit_swapped=0
buttercheck_unit_swapped=0
label_unit_swapped=0
stoka_env_had_legacy=0
stoka_sanitized_env=""
expenses_data_dir_created=0
expenses_storage_dir_created=0
calculator_data_dir_created=0
folio_data_dir_created=0
label_data_dir_created=0
buttercheck_data_dir_created=0
richer_candidate_image_built=0
richer_stable_tag_mutated=0
richer_rollback_tag_created=0
richer_container_switch_attempted=0
richer_app_stopped=0
previous_richer_container=""
previous_richer_image=""
previous_richer_running=0
richer_backup_path="$richer_backup_dir/deploy-$release_id"
maintenance_candidate="$rollback_root/nginx.trada-maintenance.conf"
folio_v2_release_gate="$rollback_root/nginx.folio-v2-release-gate.conf"
nginx_readable_snapshot="$rollback_root/nginx.site.readable"
maintenance_live_backup="$rollback_root/nginx.maintenance-live"
maintenance_rollback_backup="$rollback_root/nginx.pre-rollback-final"

deployment_timing_start=$SECONDS
deployment_stage_start=$SECONDS
deployment_stage=prepare
checkpoint() {
  local name="$1"
  echo "Deploy timing: $deployment_stage $((SECONDS - deployment_stage_start))s; total $((SECONDS - deployment_timing_start))s"
  deployment_stage="$name"
  deployment_stage_start=$SECONDS
  if [[ "${TRADA_DEPLOY_TEST_FAIL_AT:-}" == "$name" ]]; then
    echo "Injected deploy failure at $name" >&2
    return 97
  fi
}

stoka_lock_session_alive() {
  # sudo can change the child's UID while it is alive, making kill -0 return EPERM.
  # Process state only guards early exits; READY and heartbeat ACK prove the lock.
  local pid="$1" state
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  state="$(ps -o stat= -p "$pid" 2>/dev/null)" || return 1
  # Darwin reports a live uninterruptible wait as U (Linux uses D).
  [[ "$state" != *$'\n'* && "$state" =~ ^[[:space:]]*[RSDTtIWU] ]]
}

wait_for_lock_marker() {
  local marker="$1"
  for ((attempt = 1; attempt <= 100; attempt += 1)); do
    if { [[ -r "$stoka_lock_output" ]] && grep -Fqx -- "$marker" "$stoka_lock_output"; } \
      || { [[ -r "$stoka_lock_error" ]] && grep -Fqx -- "$marker" "$stoka_lock_error"; }; then
      return 0
    fi
    if [[ -n "$stoka_lock_pid" ]] && ! stoka_lock_session_alive "$stoka_lock_pid"; then
      [[ ! -s "$stoka_lock_output" ]] || sed 's/^/Stoka lock stdout: /' "$stoka_lock_output" >&2
      [[ ! -s "$stoka_lock_error" ]] || cat "$stoka_lock_error" >&2
      if grep -Fq 'TRADA_DEPLOY_RUNNING_JOB_CONFLICT' "$stoka_lock_output" "$stoka_lock_error" 2>/dev/null; then
        echo 'Stoka has a running restore or backup record; retry after it finishes or explicitly reconcile the interrupted job before deployment.' >&2
      elif grep -Fq 'TRADA_DEPLOY_LOCK_CONFLICT' "$stoka_lock_output" "$stoka_lock_error" 2>/dev/null; then
        echo 'Stoka restore or backup advisory lock is active; retry after the operation finishes.' >&2
      fi
      echo "Stoka deployment lock session exited before marker: $marker" >&2
      return 1
    fi
    sleep 0.1
  done
  [[ ! -s "$stoka_lock_error" ]] || cat "$stoka_lock_error" >&2
  echo "Timed out waiting for Stoka deployment lock marker: $marker" >&2
  return 2
}

stop_stoka_lock_watchdog() {
  [[ -n "$stoka_lock_watchdog_pid" ]] || return 0
  : > "$stoka_lock_watchdog_stop"
  if kill -0 "$stoka_lock_watchdog_pid" 2>/dev/null; then
    kill -TERM "$stoka_lock_watchdog_pid" 2>/dev/null || true
  fi
  wait "$stoka_lock_watchdog_pid" 2>/dev/null || true
  stoka_lock_watchdog_pid=""
}

start_stoka_lock_watchdog() {
  local main_pid="$$"
  local lock_pid="$stoka_lock_pid"
  rm -f -- "$stoka_lock_watchdog_stop" "$stoka_lock_watchdog_failure"
  (
    watchdog_sleep_pid=""
    trap '[[ -z "$watchdog_sleep_pid" ]] || kill -TERM "$watchdog_sleep_pid" 2>/dev/null || true; exit 0' HUP INT TERM
    watchdog_iteration=0
    while true; do
      sleep "$stoka_lock_heartbeat_seconds" &
      watchdog_sleep_pid=$!
      wait "$watchdog_sleep_pid" || exit 0
      watchdog_sleep_pid=""
      [[ ! -e "$stoka_lock_watchdog_stop" ]] || exit 0

      watchdog_iteration=$((watchdog_iteration + 1))
      marker="TRADA_DEPLOY_LOCK_HEARTBEAT_WATCHDOG_${main_pid}_$watchdog_iteration"
      failure=""
      if ! stoka_lock_session_alive "$lock_pid"; then
        failure='Stoka deployment lock PostgreSQL session exited during watchdog monitoring.'
      elif ! printf '%s\n' \
        'select 1 as trada_deploy_lock_heartbeat;' \
        "\\warn $marker" >&8; then
        failure='Stoka deployment lock watchdog could not write its SQL heartbeat.'
      elif ! wait_for_lock_marker "$marker"; then
        failure='Stoka deployment lock watchdog did not receive its SQL heartbeat acknowledgement.'
      fi

      if [[ -n "$failure" ]]; then
        [[ ! -e "$stoka_lock_watchdog_stop" ]] || exit 0
        (umask 077; printf '%s\n' "$failure" > "$stoka_lock_watchdog_failure")
        kill -USR1 "$main_pid" 2>/dev/null || true
        exit 1
      fi
    done
  ) &
  stoka_lock_watchdog_pid=$!
}

stoka_lock_guard_failed() {
  [[ "$stoka_locks_acquired" == 1 ]] || return 0
  [[ ! -s "$stoka_lock_watchdog_failure" ]] || return 0
  [[ -n "$stoka_lock_watchdog_pid" ]] && kill -0 "$stoka_lock_watchdog_pid" 2>/dev/null || return 0
  [[ -n "$stoka_lock_pid" ]] && stoka_lock_session_alive "$stoka_lock_pid" || return 0
  return 1
}

report_stoka_lock_guard_failure() {
  [[ ! -s "$stoka_lock_watchdog_failure" ]] || cat "$stoka_lock_watchdog_failure" >&2
  echo 'Stoka deployment lock guard failed; interrupting the active deployment operation.' >&2
}

terminate_stoka_guard_child() {
  local child_pid="$stoka_guard_child_pid"
  [[ -n "$child_pid" ]] || return 0
  if kill -0 "$child_pid" 2>/dev/null; then
    kill -TERM -- "-$child_pid" 2>/dev/null || kill -TERM "$child_pid" 2>/dev/null || true
    for ((attempt = 1; attempt <= 20; attempt += 1)); do
      kill -0 "$child_pid" 2>/dev/null || break
      sleep 0.1
    done
  fi
  if kill -0 "$child_pid" 2>/dev/null; then
    kill -KILL -- "-$child_pid" 2>/dev/null || kill -KILL "$child_pid" 2>/dev/null || true
  fi
  wait "$child_pid" 2>/dev/null || true
  stoka_guard_child_pid=""
}

run_with_stoka_lock_watchdog() {
  local monitor_was_enabled=0
  local child_status=0
  if stoka_lock_guard_failed; then
    report_stoka_lock_guard_failure
    return 98
  fi

  [[ "$-" != *m* ]] || monitor_was_enabled=1
  set -m
  "$@" &
  stoka_guard_child_pid=$!
  [[ "$monitor_was_enabled" == 1 ]] || set +m

  while kill -0 "$stoka_guard_child_pid" 2>/dev/null; do
    if stoka_lock_guard_failed; then
      report_stoka_lock_guard_failure
      terminate_stoka_guard_child
      return 98
    fi
    sleep 0.1
  done

  if wait "$stoka_guard_child_pid"; then
    child_status=0
  else
    child_status=$?
  fi
  stoka_guard_child_pid=""
  return "$child_status"
}

release_stoka_deploy_locks() {
  local allow_exited_session_status="${1:-0}"
  local status=0
  local session_was_alive=0
  stop_stoka_lock_watchdog
  if [[ -n "$stoka_lock_input_fd" ]]; then
    exec 8>&- || status=1
    stoka_lock_input_fd=""
  fi

  if [[ -n "$stoka_lock_pid" ]]; then
    stoka_lock_session_alive "$stoka_lock_pid" && session_was_alive=1
    for ((attempt = 1; attempt <= 50; attempt += 1)); do
      stoka_lock_session_alive "$stoka_lock_pid" || break
      sleep 0.1
    done
    if stoka_lock_session_alive "$stoka_lock_pid"; then
      kill -TERM "$stoka_lock_pid" 2>/dev/null || true
      for ((attempt = 1; attempt <= 20; attempt += 1)); do
        stoka_lock_session_alive "$stoka_lock_pid" || break
        sleep 0.1
      done
    fi
    if stoka_lock_session_alive "$stoka_lock_pid"; then
      kill -KILL "$stoka_lock_pid" 2>/dev/null || true
      status=1
    fi
    if ! wait "$stoka_lock_pid" 2>/dev/null; then
      [[ "$allow_exited_session_status" == 1 && "$session_was_alive" == 0 ]] || status=1
    fi
    stoka_lock_pid=""
  fi

  stoka_locks_acquired=0
  if [[ "$status" == 0 ]]; then
    rm -rf -- "$stoka_lock_root"
  else
    echo "Stoka deployment lock cleanup was not clean; bounded server timeout is ${stoka_lock_max_seconds}s and evidence remains at $stoka_lock_root" >&2
  fi
  return "$status"
}

acquire_stoka_deploy_locks() {
  local lock_attempt=1
  local marker_status=0
  local lock_conflict=0
  local write_status=0
  while ((lock_attempt <= 2)); do
  rm -rf -- "$stoka_lock_root"
  install -d -m 700 -- "$stoka_lock_root"
  : > "$stoka_lock_output"
  : > "$stoka_lock_error"
  chmod 600 "$stoka_lock_output" "$stoka_lock_error"
  mkfifo -m 600 "$stoka_lock_fifo"

  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" \
    -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    exec -T postgres psql -X -v ON_ERROR_STOP=1 -U stoka -d stoka \
    < "$stoka_lock_fifo" > "$stoka_lock_output" 2> "$stoka_lock_error" &
  stoka_lock_pid=$!
  exec 8>"$stoka_lock_fifo"
  stoka_lock_input_fd=8

  if (
    trap '' PIPE
    printf '%s\n' \
    "set application_name = 'trada-deploy-$release_id';" \
    "set statement_timeout = '30s';" \
    "set lock_timeout = '5s';" \
    "set idle_session_timeout = '${stoka_lock_max_seconds}s';" \
    "select pg_try_advisory_lock(hashtext('stoka_restore'), hashtext('run')) as legacy_restore_lock \\gset" \
    '\if :legacy_restore_lock' \
    '  select pg_try_advisory_lock(821074002) as restore_lock \gset' \
    '  \if :restore_lock' \
    '    select pg_try_advisory_lock(821074001) as backup_lock \gset' \
    '    \if :backup_lock' \
    "      with recovered as (update backup_files set status = 'failed', completed_at = now(), message = '备份进程中断，已自动结束' where status = 'running' and created_at <= now() - interval '1 hour' returning id, created_by, backup_type), audit as (insert into operation_logs (id, user_id, action_type, object_type, object_id, old_value, new_value, reason) select 'LOG-BACKUP-INTERRUPTED-' || id, created_by, 'backup_interrupted', 'backup', id, null, jsonb_build_object('backupType', backup_type, 'status', 'failed'), '部署门禁自动恢复超时运行备份' from recovered on conflict (id) do nothing returning object_id) select count(*) as recovered_stale_backups from audit;" \
    "      select exists(select 1 from restore_jobs where status = 'running') as restore_running \\gset" \
    "      select exists(select 1 from backup_files where status = 'running') as backup_running \\gset" \
    '      \if :restore_running' \
    '        \warn TRADA_DEPLOY_RUNNING_JOB_CONFLICT restore=:restore_running backup=:backup_running' \
    '        \quit 76' \
    '      \elif :backup_running' \
    '        \warn TRADA_DEPLOY_RUNNING_JOB_CONFLICT restore=:restore_running backup=:backup_running' \
    '        \quit 76' \
    '      \else' \
    '        \warn TRADA_DEPLOY_LOCK_READY' \
    '      \endif' \
    '    \else' \
    '      select pg_advisory_unlock(821074002);' \
    "      select pg_advisory_unlock(hashtext('stoka_restore'), hashtext('run'));" \
    '      \warn TRADA_DEPLOY_LOCK_CONFLICT' \
    '      \quit 75' \
    '    \endif' \
    '  \else' \
    "    select pg_advisory_unlock(hashtext('stoka_restore'), hashtext('run'));" \
    '    \warn TRADA_DEPLOY_LOCK_CONFLICT' \
    '    \quit 75' \
    '  \endif' \
    '\else' \
    '  \warn TRADA_DEPLOY_LOCK_CONFLICT' \
    '  \quit 75' \
      '\endif' \
      >&"$stoka_lock_input_fd"
  ); then
    write_status=0
  else
    write_status=$?
  fi

  if [[ "$write_status" == 0 ]]; then
    if wait_for_lock_marker TRADA_DEPLOY_LOCK_READY; then
      stoka_locks_acquired=1
      start_stoka_lock_watchdog
      return 0
    else
      marker_status=$?
    fi
  else
    marker_status=1
    [[ ! -s "$stoka_lock_output" ]] || sed 's/^/Stoka lock stdout: /' "$stoka_lock_output" >&2
    [[ ! -s "$stoka_lock_error" ]] || cat "$stoka_lock_error" >&2
    echo 'Stoka deployment lock session closed while its lock request was being written.' >&2
  fi
  lock_conflict=0
  if grep -Eq 'TRADA_DEPLOY_(RUNNING_JOB_)?LOCK_CONFLICT|TRADA_DEPLOY_RUNNING_JOB_CONFLICT' \
    "$stoka_lock_output" "$stoka_lock_error" 2>/dev/null; then
    lock_conflict=1
  fi
  release_stoka_deploy_locks 1 || true
  if [[ "$marker_status" == 1 && "$lock_conflict" == 0 && "$lock_attempt" == 1 ]]; then
    echo 'Retrying Stoka deployment lock session once after an unexplained startup exit.' >&2
    lock_attempt=$((lock_attempt + 1))
    sleep 1
    continue
  fi
  echo 'Stoka restore/backup/deployment locks are unavailable; refusing production cutover.' >&2
  return 1
  done
}

assert_stoka_deploy_locks_held() {
  if [[ -s "$stoka_lock_watchdog_failure" ]]; then
    cat "$stoka_lock_watchdog_failure" >&2
    echo 'Stoka deployment lock watchdog reported a failure; refusing to continue.' >&2
    return 1
  fi
  if [[ -z "$stoka_lock_watchdog_pid" ]] || ! kill -0 "$stoka_lock_watchdog_pid" 2>/dev/null; then
    echo 'Stoka deployment lock watchdog is no longer alive; refusing to continue.' >&2
    return 1
  fi
  if [[ "$stoka_locks_acquired" != 1 || -z "$stoka_lock_pid" ]] || ! stoka_lock_session_alive "$stoka_lock_pid"; then
    [[ ! -s "$stoka_lock_error" ]] || cat "$stoka_lock_error" >&2
    echo 'Stoka deployment lock session is no longer alive; refusing to continue.' >&2
    return 1
  fi
  stoka_lock_heartbeat=$((stoka_lock_heartbeat + 1))
  local marker="TRADA_DEPLOY_LOCK_HEARTBEAT_$stoka_lock_heartbeat"
  if ! printf '%s\n' \
    'select 1 as trada_deploy_lock_heartbeat;' \
    "\\warn $marker" >&"$stoka_lock_input_fd"; then
    echo 'Stoka deployment lock heartbeat could not be sent; refusing to continue.' >&2
    return 1
  fi
  wait_for_lock_marker "$marker" || return 1
  if [[ "${stoka_projection_phase:-0}" == 1 ]]; then verify_stoka_projection_locks assert; fi
}

wait_for_systemd() {
  local service="$1"
  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if sudo systemctl is-active --quiet "$service"; then return 0; fi
    if ((attempt < health_attempts)); then sleep 1; fi
  done
  sudo systemctl status "$service" --no-pager >&2 || true
  echo "Service did not become active: $service" >&2
  return 1
}

wait_for_http_status() {
  local name="$1" url="$2" accepted="$3" tls_mode="${4:-verify}"
  local status="" curl_status=0
  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if [[ "$tls_mode" == "insecure" ]]; then
      status="$(curl -k -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "$url")" && curl_status=0 || curl_status=$?
    elif status="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "$url")"; then
      curl_status=0
    else
      curl_status=$?
    fi
    case " $accepted " in
      *" $status ") [[ "$curl_status" == 0 ]] && return 0 ;;
    esac
    if ((attempt < health_attempts)); then sleep 1; fi
  done
  echo "Health check failed for $name at $url; expected [$accepted], got ${status:-request-error} (curl exit $curl_status)" >&2
  case "$name" in
    richer|rollback-richer|stoka|rollback-stoka)
      local project="$richer_project"
      [[ "$name" != *stoka ]] || project="$stoka_project"
      sudo install -d -m 700 -- "$deploy_root/diagnostics/$release_id" || true
      sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs" diagnose \
        "$project" "$deploy_root/diagnostics/$release_id/$name.startup.json" || true
      ;;
  esac
  return 1
}

wait_for_http_redirect() {
  local name="$1" url="$2" expected_location="$3" tls_mode="${4:-verify}"
  local result="" curl_status=0
  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if [[ "$tls_mode" == "insecure" ]]; then
      result="$(curl -k -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-redirs 0 --connect-timeout 2 --max-time 5 "$url")" && curl_status=0 || curl_status=$?
    elif result="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-redirs 0 --connect-timeout 2 --max-time 5 "$url")"; then
      curl_status=0
    else
      curl_status=$?
    fi
    if [[ "$curl_status" == 0 && "$result" == "308 $expected_location" ]]; then return 0; fi
    if ((attempt < health_attempts)); then sleep 1; fi
  done
  echo "Redirect check failed for $name at $url; expected [308 $expected_location], got ${result:-request-error} (curl exit $curl_status)" >&2
  return 1
}

wait_for_expenses_health() {
  local name="$1" url="$2"
  local status="" curl_status=0
  for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
    if status="$(sudo bash -c 'set -euo pipefail
env_file="$1"
url="$2"
set -a; source "$env_file"; set +a
token="${TRADA_INTERNAL_TOKEN:-}"
[[ -n "$token" ]] || { echo "TRADA_INTERNAL_TOKEN is required for Expenses health check" >&2; exit 1; }
curl -sS -o /dev/null -w "%{http_code}" --connect-timeout 2 --max-time 5 -H "x-trada-internal-token: $token" "$url"
' bash "$expenses_env_file" "$url")"; then
      curl_status=0
    else
      curl_status=$?
    fi
    if [[ "$curl_status" == 0 && "$status" == 200 ]]; then return 0; fi
    if ((attempt < health_attempts)); then sleep 1; fi
  done
  echo "Health check failed for $name at $url; expected [200], got ${status:-request-error} (curl exit $curl_status)" >&2
  return 1
}

capture_service_state() {
  local service="$1"
  local enabled active unit="$service"
  [[ "$service" != folio ]] || unit=trada-folio
  [[ "$service" != buttercheck ]] || unit=trada-buttercheck
  [[ "$service" != label ]] || unit=trada-label
  enabled="$(sudo systemctl is-enabled "$unit" 2>/dev/null || true)"
  active="$(sudo systemctl is-active "$unit" 2>/dev/null || true)"
  printf '%s\n%s\n' "${enabled:-not-found}" "${active:-inactive}" > "$rollback_root/$service.state"
}

restore_service_state() {
  local service="$1" enabled active unit="$1"
  [[ "$service" != folio ]] || unit=trada-folio
  [[ "$service" != buttercheck ]] || unit=trada-buttercheck
  [[ "$service" != label ]] || unit=trada-label
  local status=0
  enabled="$(sed -n '1p' "$rollback_root/$service.state")"
  active="$(sed -n '2p' "$rollback_root/$service.state")"
  case "$enabled" in
    enabled|enabled-runtime|linked|linked-runtime|alias) sudo systemctl enable "$unit" >/dev/null || status=1 ;;
    masked|masked-runtime) sudo systemctl mask "$unit" >/dev/null || status=1 ;;
    *) sudo systemctl disable "$unit" >/dev/null 2>&1 || status=1 ;;
  esac
  if [[ "$active" == "active" ]]; then
    sudo systemctl restart "$unit" || status=1
  else
    sudo systemctl stop "$unit" >/dev/null 2>&1 || status=1
  fi
  return "$status"
}

stage_web_root() {
  local source="$1" live="$2" variable_prefix="$3"
  local parent base stage old live_present=0
  parent="$(dirname -- "$live")"
  base="$(basename -- "$live")"
  stage="$parent/.${base}.trada-stage-$release_id"
  old="$parent/.${base}.trada-old-$release_id"
  sudo install -d -- "$parent"
  sudo rm -rf -- "$stage" "$old"
  sudo install -d -- "$stage"
  sudo rsync -a --delete "$source/" "$stage/"
  sudo node "$release_root/trada/tooling/scripts/ops/public-static-files.mjs" prepare "$stage"
  sudo -u www-data node --input-type=module - "$stage" < <(cat "$release_root/trada/tooling/scripts/ops/public-static-files.mjs"; printf '\nverifyPublicStatic(process.argv[2]);\n')
  if sudo test -e "$live"; then live_present=1; fi
  printf -v "${variable_prefix}_stage" '%s' "$stage"
  printf -v "${variable_prefix}_old" '%s' "$old"
  printf -v "${variable_prefix}_live_present" '%s' "$live_present"
}

swap_web_root() {
  local live="$1" stage="$2" old="$3" flag="$4"
  printf -v "$flag" '%s' 1
  if sudo test -e "$live"; then sudo mv -- "$live" "$old"; fi
  sudo mv -- "$stage" "$live"
}

restore_one_web_root() {
  local live="$1" old="$2" live_was_present="$3"
  local status=0
  if sudo test -e "$old"; then
    sudo rm -rf -- "$live" || status=1
    sudo mv -- "$old" "$live" || status=1
  elif [[ "$live_was_present" != 1 ]]; then
    sudo rm -rf -- "$live" || status=1
  fi
  return "$status"
}

paths_overlap() {
  local left="$1" right="$2"
  [[ "$left" == "$right" || "$left" == "$right/"* || "$right" == "$left/"* ]]
}

# Retired paths remain optional detection hints for older private configurations.
# No retirement, backup or restoration of Fapiao is permitted by this release.
assert_fapiaorule_retired() {
  local candidate
  # The retired installation's canonical paths remain guarded even after its
  # optional private configuration is removed or points at another old layout.
  for candidate in "$systemd_unit_dir/fapiaorule.service" \
    /var/www/fapiaorule /var/lib/fapiaorule/fapiaorule.sqlite \
    /var/lib/fapiaorule/fapiaorule.sqlite-wal /var/lib/fapiaorule/fapiaorule.sqlite-shm \
    /var/lib/fapiaorule/fapiaorule.sqlite-journal /var/lib/fapiaorule/uploads \
    "$remote_root/backend/apps/fapiaorule" "$remote_root/frontend/apps/fapiaorule" \
    "$fapiaorule_web_root" "$fapiaorule_sqlite_path" "$fapiaorule_storage_dir"; do
    [[ -n "$candidate" ]] || continue
    if sudo test -e "$candidate" || sudo test -L "$candidate"; then
      echo 'Retired Fapiao artifact remains; deployment requires separate offline reconciliation.' >&2
      return 1
    fi
  done
  if [[ -n "$fapiaorule_sqlite_path" ]]; then
    for candidate in "$fapiaorule_sqlite_path-wal" "$fapiaorule_sqlite_path-shm" "$fapiaorule_sqlite_path-journal"; do
      if sudo test -e "$candidate" || sudo test -L "$candidate"; then
        echo 'Retired Fapiao SQLite sidecar remains; deployment refused.' >&2
        return 1
      fi
    done
  fi
  local load_state
  load_state="$(sudo systemctl show fapiaorule.service --property=LoadState --value)" || return 1
  if [[ "$load_state" != not-found ]] || sudo systemctl is-active --quiet fapiaorule; then
    echo 'Retired Fapiao service remains registered or active; deployment refused.' >&2
    return 1
  fi
}

restore_web_roots() {
  local status=0
  [[ "$passauth_swapped" != 1 ]] || restore_one_web_root "$passauth_web_root" "$passauth_old" "${passauth_live_present:-1}" || status=1
  [[ "$selector_swapped" != 1 ]] || restore_one_web_root "$trada_selector_root" "$selector_old" "${selector_live_present:-1}" || status=1
  [[ "$formdesk_swapped" != 1 ]] || restore_one_web_root "$formdesk_web_root" "$formdesk_old" "${formdesk_live_present:-1}" || status=1
  [[ "$seal_swapped" != 1 ]] || restore_one_web_root "$seal_web_root" "$seal_old" "${seal_live_present:-1}" || status=1
  [[ "$expenses_swapped" != 1 ]] || restore_one_web_root "$expenses_web_root" "$expenses_old" "${expenses_live_present:-1}" || status=1
  [[ "$richer_swapped" != 1 ]] || restore_one_web_root "$richer_web_root" "$richer_old" "${richer_live_present:-1}" || status=1
  [[ "$calculator_swapped" != 1 ]] || restore_one_web_root "$calculator_web_root" "$calculator_old" "${calculator_live_present:-1}" || status=1
  [[ "$folio_swapped" != 1 ]] || restore_one_web_root "$folio_web_root" "$folio_old" "${folio_live_present:-1}" || status=1
  [[ "$buttercheck_swapped" != 1 ]] || restore_one_web_root "$buttercheck_web_root" "$buttercheck_old" "${buttercheck_live_present:-1}" || status=1
  [[ "$label_swapped" != 1 ]] || restore_one_web_root "$label_web_root" "$label_old" "${label_live_present:-1}" || status=1
  [[ "$stoka_swapped" != 1 ]] || restore_one_web_root "$stoka_web_root" "$stoka_old" "${stoka_live_present:-1}" || status=1
  return "$status"
}

restore_systemd_units() {
  local service live old live_was_present_variable live_was_present
  local status=0
  for service in passauth formdesk seal expenses calculator folio buttercheck label; do
    local flag="${service}_unit_swapped"
    [[ "${!flag}" == 1 ]] || continue
    local unit="$service"; [[ "$service" != folio ]] || unit=trada-folio
    [[ "$service" != buttercheck ]] || unit=trada-buttercheck
  [[ "$service" != label ]] || unit=trada-label
    live="$systemd_unit_dir/$unit.service"
    old="$systemd_unit_dir/.$unit.service.trada-old-$release_id"
    live_was_present_variable="${service}_unit_live_present"
    live_was_present="${!live_was_present_variable:-1}"
    if sudo test -e "$old"; then
      sudo rm -f -- "$live" || status=1
      sudo mv -- "$old" "$live" || status=1
    elif [[ "$live_was_present" != 1 ]]; then
      sudo systemctl disable --now "$unit" >/dev/null 2>&1 || status=1
      sudo rm -f -- "$live" || status=1
    fi
  done
  sudo systemctl daemon-reload || status=1
  restore_service_state passauth || status=1
  if [[ "$(sed -n '2p' "$rollback_root/passauth.state")" == active ]]; then
    wait_for_systemd passauth || status=1
    wait_for_http_status rollback-passauth http://127.0.0.1:5176/api/auth/me '200' || status=1
  fi
  restore_service_state formdesk || status=1
  restore_service_state seal || status=1
  restore_service_state expenses || status=1
  if [[ "$(sed -n '1p' "$rollback_root/calculator.state")" != not-found ]]; then
    restore_service_state calculator || status=1
  fi
  if [[ "$(sed -n '1p' "$rollback_root/folio.state")" != not-found ]]; then
    restore_service_state folio || status=1
  fi
  if [[ "$(sed -n '1p' "$rollback_root/buttercheck.state")" != not-found ]]; then
    restore_service_state buttercheck || status=1
  fi
  if [[ "$(sed -n '1p' "$rollback_root/label.state")" != not-found ]]; then
    restore_service_state label || status=1
  fi
  return "$status"
}

restore_stoka_environment() {
  if [[ "$stoka_env_mutated" == 1 ]]; then
    local stage="$stoka_env_file.trada-restore-$release_id"
    sudo cp -p -- "$rollback_root/stoka.env" "$stage" || return 1
    sudo mv -f -- "$stage" "$stoka_env_file" || return 1
  fi
}

restore_stoka_container() {
  if [[ "$stoka_stable_tag_mutated" == 1 ]]; then
    [[ -n "$previous_stoka_image" ]] || return 1
    sudo docker image tag "$previous_stoka_image" "$stoka_stable_image" || return 1
  fi
  [[ "$stoka_container_switch_attempted" == 1 || "$stoka_app_stopped" == 1 || "$stoka_retirement_app_stopped" == 1 ]] || return 0
  verify_postgres_runtime || return 1
  local preserved_status=0
  start_preserved_app_container "$previous_stoka_container" "$previous_stoka_image" "$stoka_project" || preserved_status=$?
  [[ "$preserved_status" != 0 ]] || return 0
  [[ "$preserved_status" == 2 && "$stoka_container_switch_attempted" == 1 ]] || return 1
  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" \
    -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" \
    up -d --no-deps --no-build app
}

start_preserved_app_container() {
  local original_id="$1" original_image="$2" project="$3" actual_id actual_image running_app_ids
  actual_id="$(sudo docker ps -aq --no-trunc --filter "id=$original_id")" || return 1
  [[ -n "$actual_id" ]] || return 2
  [[ "$actual_id" == "$original_id" ]] || return 1
  actual_image="$(sudo docker inspect --format '{{.Image}}' "$original_id")" || return 1
  [[ "$actual_image" == "$original_image" ]] || return 1
  running_app_ids="$(sudo docker ps -q --no-trunc --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=app')" || return 1
  [[ -z "$running_app_ids" || "$running_app_ids" == "$original_id" ]] || return 1
  sudo docker start "$original_id"
}

verify_postgres_runtime() {
  [[ "$postgres_runtime_captured" == 1 ]] || return 1
  sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs" verify "$rollback_root/stoka.postgres.json" || return 1
  sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs" verify "$rollback_root/richer.postgres.json"
}

retirement_node() {
  node "$release_root/trada/tooling/scripts/ops/stoka-retirement-release.mjs" "$@"
}

assert_stoka_retirement_topology() {
  local services
  services="$(sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    config --services | LC_ALL=C sort)"
  [[ "$services" == $'app\npostgres' ]] || {
    echo "Controlled Stoka retirement requires exactly app and postgres compose services; found: $services" >&2
    return 1
  }
}

assert_stoka_retirement_stopped_and_quiet() {
  local running other_connections
  running="$(sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    ps --services --status running | LC_ALL=C sort)"
  [[ "$running" == postgres ]] || {
    echo "Controlled Stoka retirement requires only postgres to remain running; found: $running" >&2
    return 1
  }
  other_connections="$(sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    exec -T -e "PGAPPNAME=trada-retirement-connection-check-$release_id" postgres \
    psql -X -v ON_ERROR_STOP=1 -Atq -U stoka -d stoka -c \
    "select count(*) from pg_stat_activity where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid() and application_name <> 'trada-deploy-$release_id';")"
  [[ "$other_connections" == 0 ]] || {
    echo "Controlled Stoka retirement found $other_connections unexpected database connection(s) after stopping the sole app writer." >&2
    return 1
  }
}

capture_stoka_snapshot_receipt() {
  local output="$1" work_root="$2"
  local names_file="$work_root/table-names.txt"
  local rows_root="$work_root/table-rows"
  local table index=0 row_file
  rm -rf -- "$work_root"
  install -d -m 700 -- "$work_root" "$rows_root"
  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    exec -T -e "PGAPPNAME=trada-retirement-snapshot-$release_id" postgres \
    psql -X -v ON_ERROR_STOP=1 -Atq -U stoka -d stoka -c \
    "select tablename from pg_tables where schemaname = 'public' order by tablename;" > "$names_file"
  chmod 600 "$names_file"
  while IFS= read -r table; do
    [[ "$table" =~ ^[a-z_][a-z0-9_]*$ ]] || {
      echo "Unsupported Stoka public table identifier during retirement snapshot: $table" >&2
      return 1
    }
    printf -v row_file '%s/%06d.rows' "$rows_root" "$index"
    # compose exec must not consume the table-name stream owned by this loop.
    sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
      --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
      exec -T -e "PGAPPNAME=trada-retirement-snapshot-$release_id" postgres \
      psql -X -v ON_ERROR_STOP=1 -Atq -U stoka -d stoka -c \
      "copy (select to_jsonb(t)::text from public.\"$table\" t order by to_jsonb(t)::text) to stdout;" < /dev/null > "$row_file"
    chmod 600 "$row_file"
    index=$((index + 1))
  done < "$names_file"
  retirement_node snapshot-receipt --output "$output" --release-id "$release_id" \
    --names-file "$names_file" --rows-directory "$rows_root"
  rm -rf -- "$work_root"
}

create_stoka_retirement_backup() {
  [[ ! -e "$stoka_retirement_backup_root" && ! -L "$stoka_retirement_backup_root" ]] || {
    echo "Stoka retirement backup already exists: $stoka_retirement_backup_root" >&2
    return 1
  }
  rm -rf -- "$stoka_retirement_backup_stage"
  install -d -m 700 -- "$stoka_retirement_backups_root" "$stoka_retirement_backup_stage"
  retirement_node expected-ledger "$previous_active_release" > "$stoka_retirement_backup_stage/expected-schema-migrations.txt"
  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" exec -T -e "PGAPPNAME=trada-retirement-ledger-check-$release_id" postgres psql -X -v ON_ERROR_STOP=1 -Atq -U stoka -d stoka -c "select migration_name from schema_migrations order by migration_name;" > "$stoka_retirement_backup_stage/actual-schema-migrations.txt"
  chmod 600 "$stoka_retirement_backup_stage/expected-schema-migrations.txt" "$stoka_retirement_backup_stage/actual-schema-migrations.txt"
  cmp -s "$stoka_retirement_backup_stage/expected-schema-migrations.txt" "$stoka_retirement_backup_stage/actual-schema-migrations.txt" || {
    echo 'Live Stoka migration ledger does not exactly match the admitted 0050 release.' >&2
    return 1
  }
  local unexpected_new_tables
  unexpected_new_tables="$(sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" exec -T -e "PGAPPNAME=trada-retirement-schema-check-$release_id" postgres psql -X -v ON_ERROR_STOP=1 -Atq -U stoka -d stoka -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p') and c.relname in ('retired_model_audit','plan_analysis_month_baselines');")"
  [[ "$unexpected_new_tables" == 0 ]] || {
    echo 'Controlled Stoka retirement found a post-0050 table before migration.' >&2
    return 1
  }
  capture_stoka_snapshot_receipt \
    "$stoka_retirement_backup_stage/snapshot-receipt.json" \
    "$rollback_root/stoka-retirement-snapshot-before"
  if ! (
    umask 077
    sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
      --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
      exec -T -e "PGAPPNAME=trada-retirement-backup-$release_id" postgres pg_dump \
      --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable \
      -U stoka -d stoka > "$stoka_retirement_backup_stage/stoka.sql"
  ); then
    echo 'Controlled Stoka retirement pg_dump failed.' >&2
    return 1
  fi
  chmod 600 "$stoka_retirement_backup_stage/stoka.sql"
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" app-manifest \
    --directory "$stoka_retirement_backup_stage" \
    --operation "stoka-controlled-retirement:$release_id" --apps stoka
  mv -- "$stoka_retirement_backup_stage" "$stoka_retirement_backup_root"
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" fsync-directory \
    --directory "$stoka_retirement_backups_root"
  assert_stoka_retirement_stopped_and_quiet
}

restore_stoka_retirement_database() {
  [[ "$stoka_retirement_traffic_may_open" != 1 ]] || {
    echo 'Traffic may have opened after Stoka retirement; refusing database rollback.' >&2
    return 1
  }
  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$release_root/backend/apps/stoka/docker-compose.yml" stop app || return 1
  assert_stoka_retirement_stopped_and_quiet || return 1
  assert_stoka_deploy_locks_held || return 1
  retirement_node assert-restorable --journal "$stoka_retirement_pending" --release-id "$release_id" --commit "$confirmed_release_head" --previous-root "$previous_active_release" --candidate-root "$release_root" --rollback-root "$rollback_root" --backup-root "$stoka_retirement_backup_root" || return 1
  {
    printf '%s\n' \
      'DROP TABLE IF EXISTS public.plan_analysis_month_baselines;' \
      'DROP TABLE IF EXISTS public.retired_model_audit;'
    cat -- "$stoka_retirement_backup_root/stoka.sql"
  } | sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
    --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
    exec -T -e "PGAPPNAME=trada-retirement-restore-$release_id" postgres \
    psql -X -v ON_ERROR_STOP=1 --single-transaction -U stoka -d stoka || return 1
  assert_stoka_deploy_locks_held || return 1
  assert_stoka_retirement_stopped_and_quiet || return 1
  capture_stoka_snapshot_receipt \
    "$stoka_retirement_restored_receipt" \
    "$rollback_root/stoka-retirement-snapshot-restored" || return 1
  retirement_node snapshot-verify --expected "$stoka_retirement_receipt" \
    --actual "$stoka_retirement_restored_receipt" || return 1
  retirement_node pending-update --journal "$stoka_retirement_pending" \
    --phase database-restored || return 1
  stoka_retirement_database_restored=1
}

preserve_post_traffic_retirement_failure() {
  local status=0
  if [[ "$maintenance_active" != 1 ]]; then
    if activate_trada_maintenance "$maintenance_rollback_backup"; then
      maintenance_active=1
    else
      echo 'Failed to restore maintenance after post-traffic Stoka retirement failure.' >&2
      status=1
    fi
  fi
  sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$release_root/backend/apps/stoka/docker-compose.yml" stop app || status=1
  stoka_retirement_app_stopped=1
  retirement_node pending-update --journal "$stoka_retirement_pending" \
    --phase recovery-required || status=1
  echo "Stoka retirement crossed the traffic boundary; candidate and recovery evidence remain under maintenance. Journal: $stoka_retirement_pending" >&2
  return "$status"
}

restore_richer_container() {
  [[ "$richer_container_switch_attempted" == 1 || "$richer_app_stopped" == 1 ]] || return 0
  verify_postgres_runtime || return 1
  if [[ "$previous_richer_running" == 1 ]]; then
    [[ -n "$previous_richer_image" ]] || return 1
    if [[ "$richer_stable_tag_mutated" == 1 ]]; then
      sudo docker image tag "$previous_richer_image" "$richer_stable_image" || return 1
    fi
    [[ "$richer_container_switch_attempted" == 1 || "$richer_app_stopped" == 1 ]] || return 0
    local preserved_status=0
    start_preserved_app_container "$previous_richer_container" "$previous_richer_image" "$richer_project" || preserved_status=$?
    [[ "$preserved_status" != 0 ]] || return 0
    [[ "$preserved_status" == 2 && "$richer_container_switch_attempted" == 1 ]] || return 1
    sudo env RICHER_APP_IMAGE="${previous_richer_image}" docker compose -p "$richer_project" \
      --env-file "$richer_env_file" \
      -f "$previous_active_release/backend/apps/richer/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" \
      up -d --no-deps --no-build app || return 1
  elif [[ "$richer_container_switch_attempted" == 1 ]]; then
    sudo env RICHER_APP_IMAGE="$richer_stable_image" docker compose -p "$richer_project" \
      --env-file "$richer_env_file" \
      -f "$release_root/backend/apps/richer/docker-compose.yml" \
      stop app || return 1
  fi
}

restore_nginx() {
  [[ "$nginx_mutated" != 1 ]] && return 0
  local status=0
  if [[ "$previous_nginx_present" == 1 ]]; then
    local stage
    if stage="$(sudo mktemp "$(dirname -- "$nginx_site")/.trada-nginx-restore.XXXXXX")"; then
      if sudo cp -p -- "$rollback_root/nginx.site" "$stage"; then
        sudo mv -f -- "$stage" "$nginx_site" || status=1
      else
        sudo rm -f -- "$stage" || true
        status=1
      fi
    else
      status=1
    fi
  else
    sudo rm -f -- "$nginx_site" || status=1
  fi
  if sudo nginx -t; then
    if sudo systemctl reload nginx; then
      maintenance_active=0
      if [[ "$folio_v2_cutover" == 1 ]]; then
        wait_for_http_status folio-v2-rollback-gate https://127.0.0.1/trada/folio/ '503' insecure || status=1
      fi
    else status=1; fi
  else
    status=1
  fi
  return "$status"
}

prepare_trada_maintenance() {
  [[ "$previous_nginx_present" == 1 ]] || {
    echo 'Live Nginx site is required to build the bounded Trada maintenance gate.' >&2
    return 1
  }
  # Preserve the privileged snapshot and expose only a private, deploy-user
  # copy to the Node verifiers. The live Nginx file may be root-only.
  (umask 077; sudo cat -- "$rollback_root/nginx.site" > "$nginx_readable_snapshot")
  if [[ -n "$folio_read_model_recovery_expected" ]]; then
    # The live site is already the verified maintenance gate. Reuse its exact
    # bytes; the normal generator rejects an existing reserved gate by design.
    cp -- "$nginx_readable_snapshot" "$maintenance_candidate"
  else
    node "$release_root/trada/tooling/scripts/ops/create-trada-maintenance-nginx.mjs" \
      "$nginx_readable_snapshot" "$maintenance_candidate"
  fi
  local verifier_args=(--allow-maintenance-gate)
  if [[ -n "$folio_read_model_recovery_expected" ]]; then
    verifier_args+=(--allow-live-maintenance-gate)
  fi
  node "$release_root/trada/tooling/scripts/ops/verify-preserved-nginx-locations.mjs" \
    "$nginx_readable_snapshot" "$maintenance_candidate" "${verifier_args[@]}"
}

activate_trada_maintenance() {
  local backup_path="$1"
  bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" \
    "$maintenance_candidate" "$nginx_site" "$backup_path"
  maintenance_active=1
  wait_for_http_status trada-maintenance https://127.0.0.1/trada/ '503' insecure
}

install_final_nginx() {
  bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" \
    "$release_root/docs/ops/nginx-trada-dual-app.conf" "$nginx_site" "$maintenance_live_backup" \
    --allow-managed-location-additions
  maintenance_active=0
}

verify_previous_services() {
  local service unit active
  local status=0
  for service in passauth formdesk seal expenses calculator folio buttercheck label; do
    active="$(sed -n '2p' "$rollback_root/$service.state")"
    unit="$service"
    [[ "$service" != folio ]] || unit=trada-folio
    [[ "$service" != buttercheck ]] || unit=trada-buttercheck
  [[ "$service" != label ]] || unit=trada-label
    if [[ "$active" == active ]]; then sudo systemctl is-active --quiet "$unit" || status=1; fi
  done
  wait_for_http_status rollback-passauth http://127.0.0.1:5176/api/auth/me '200' || status=1
  wait_for_http_status rollback-formdesk http://127.0.0.1:8791/api/bootstrap '401' || status=1
  wait_for_http_status rollback-stoka http://127.0.0.1:3000/api/health '200' || status=1
  if [[ "$(sed -n '2p' "$rollback_root/seal.state")" == active ]]; then
    wait_for_http_status rollback-seal http://127.0.0.1:8792/api/bootstrap '401' || status=1
  fi
  if [[ "$(sed -n '2p' "$rollback_root/expenses.state")" == active ]]; then
    wait_for_expenses_health rollback-expenses http://127.0.0.1:8794/internal/platform/health || status=1
  fi
  if [[ "$(sed -n '2p' "$rollback_root/calculator.state")" == active ]]; then
    wait_for_http_status rollback-calculator http://127.0.0.1:8796/api/bootstrap '401' || status=1
  fi
  if [[ "$(sed -n '2p' "$rollback_root/folio.state")" == active ]]; then
    wait_for_http_status rollback-folio http://127.0.0.1:8797/api/bootstrap '401' || status=1
  fi
  if [[ "$(sed -n '2p' "$rollback_root/buttercheck.state")" == active ]]; then
    wait_for_http_status rollback-buttercheck http://127.0.0.1:8798/api/bootstrap '401' || status=1
  fi
  if [[ "$(sed -n '2p' "$rollback_root/label.state")" == active ]]; then
    wait_for_http_status rollback-label http://127.0.0.1:8799/api/bootstrap '401' || status=1
  fi
  if [[ "$previous_richer_running" == 1 ]]; then
    wait_for_http_status rollback-richer http://127.0.0.1:8795/api/health '200' || status=1
  fi
  return "$status"
}

rollback_deployment() {
  [[ "${stoka_projection_phase_attempted:-0}" == 0 ]] || { echo "Projection phase entered; preserve candidate and database for recovery." >&2; return 1; }
  [[ "$rollback_running" == 1 ]] && return 1
  rollback_running=1
  set +e
  echo "Deployment failed after live mutation; restoring previous release." >&2
  local rollback_status=0
  if [[ "$folio_v2_cutover" == 1 ]]; then
    # The old Folio binary must never run its timer against a migrated DB/Base.
    sudo systemctl stop trada-folio || rollback_status=1
  fi
  if [[ "$nginx_mutated" == 1 && "$maintenance_active" != 1 ]]; then
    if ! activate_trada_maintenance "$maintenance_rollback_backup"; then
      echo 'Rollback maintenance gate could not be activated; refusing any further stack mutation.' >&2
      set -e
      return 1
    fi
    maintenance_active=1
  fi
  if [[ "$stoka_retirement_active" == 1 && "$stoka_retirement_migration_started" == 1 ]]; then
    if ! run_with_stoka_lock_watchdog restore_stoka_retirement_database; then
      retirement_node pending-update --journal "$stoka_retirement_pending" --phase recovery-required || true
      echo 'Stoka database restore failed; old application code will not be started.' >&2
      set -e
      return 1
    fi
  fi
  restore_stoka_environment || rollback_status=1
  restore_stoka_container || rollback_status=1
  restore_richer_container || rollback_status=1
  restore_web_roots || rollback_status=1
  restore_systemd_units || rollback_status=1
  verify_previous_services || rollback_status=1
  verify_postgres_runtime || rollback_status=1
  if [[ "$rollback_status" == 0 ]]; then
    restore_nginx || rollback_status=1
  else
    echo 'Previous stack restore or health verification failed; Trada maintenance remains active and Nginx is not restored.' >&2
  fi
  if [[ "$rollback_status" == 0 ]]; then
    if [[ "$previous_current_link_present" == 1 ]]; then
      ln -sfn -- "$previous_active_release" "$current_release_link" || rollback_status=1
    else
      rm -f -- "$current_release_link" || rollback_status=1
    fi
  fi
  checkpoint rollback-complete || rollback_status=$?
  if [[ "$rollback_status" == 0 && "$stoka_retirement_active" == 1 ]]; then
    rm -rf -- "$stoka_retirement_backup_stage" || rollback_status=1
    install -d -m 700 -- "$stoka_retirement_backup_root" || rollback_status=1
    if [[ "$rollback_status" == 0 ]]; then
      retirement_node pending-resolve --journal "$stoka_retirement_pending"         --archive "$stoka_retirement_backup_root/release-journal.json"         --phase rolled-back || rollback_status=1
    fi
  fi
  set -e
  return "$rollback_status"
}

cleanup_failed_release() {
  local cleanup_status=0 path
  for path in \
    "${passauth_stage:-}" "${selector_stage:-}" "${formdesk_stage:-}" "${seal_stage:-}" "${expenses_stage:-}" "${richer_stage:-}" "${calculator_stage:-}" "${folio_stage:-}" "${buttercheck_stage:-}" "${label_stage:-}" "${stoka_stage:-}" \
    "${passauth_unit_stage:-}" "${formdesk_unit_stage:-}" "${seal_unit_stage:-}" "${expenses_unit_stage:-}" "${calculator_unit_stage:-}" "${folio_unit_stage:-}" "${buttercheck_unit_stage:-}" "${label_unit_stage:-}" \
    "${stoka_sanitized_env:-}"; do
    [[ -z "$path" ]] && continue
    sudo rm -rf -- "$path" || cleanup_status=1
  done
  [[ -z "${systemd_unit_stage_dir:-}" ]] || sudo rm -rf -- "$systemd_unit_stage_dir" || cleanup_status=1
  rm -rf -- "$deployment_backup_stage" "$quiesced_backup_stage" || cleanup_status=1
  [[ "$expenses_storage_dir_created" == 1 ]] && sudo rmdir -- "$expenses_storage_dir" 2>/dev/null || true
  [[ "$expenses_data_dir_created" == 1 ]] && sudo rmdir -- "$expenses_data_dir" 2>/dev/null || true
  [[ "$calculator_data_dir_created" == 1 ]] && sudo rmdir -- "$calculator_data_dir" 2>/dev/null || true
  [[ "$folio_data_dir_created" == 1 ]] && sudo rmdir -- "$folio_data_dir" 2>/dev/null || true
  [[ "$label_data_dir_created" == 1 ]] && sudo rmdir -- "$label_data_dir" 2>/dev/null || true
  [[ "$buttercheck_data_dir_created" == 1 ]] && sudo rmdir -- "$buttercheck_data_dir" 2>/dev/null || true
  rm -rf -- "$incoming_release" "$release_root" "$rollback_root" || cleanup_status=1
  if [[ "$stoka_candidate_image_built" == 1 ]] &&
    ! sudo docker image rm "$stoka_candidate_image" >/dev/null 2>&1; then
    echo "Candidate image cleanup failed: $stoka_candidate_image" >&2
    cleanup_status=1
  fi
  if [[ "$stoka_rollback_tag_created" == 1 ]] &&
    ! sudo docker image rm "$stoka_rollback_image" >/dev/null 2>&1; then
    echo "Rollback image cleanup failed: $stoka_rollback_image" >&2
    cleanup_status=1
  fi
  if [[ "$richer_candidate_image_built" == 1 ]] &&
    ! sudo docker image rm "$richer_candidate_image" >/dev/null 2>&1; then
    echo "Candidate image cleanup failed: $richer_candidate_image" >&2
    cleanup_status=1
  fi
  if [[ "$richer_rollback_tag_created" == 1 ]] &&
    ! sudo docker image rm "$richer_rollback_image" >/dev/null 2>&1; then
    echo "Rollback image cleanup failed: $richer_rollback_image" >&2
    cleanup_status=1
  fi
  return "$cleanup_status"
}

cleanup_success_artifacts() {
  local cleanup_status=0 path
  for path in "$passauth_old" "$selector_old" "$formdesk_old" "$seal_old" "$expenses_old" "$richer_old" "$calculator_old" "$folio_old" "$buttercheck_old" "$label_old" "$stoka_old" \
    "$systemd_unit_dir/.passauth.service.trada-old-$release_id" \
    "$systemd_unit_dir/.formdesk.service.trada-old-$release_id" \
    "$systemd_unit_dir/.seal.service.trada-old-$release_id" \
    "$systemd_unit_dir/.expenses.service.trada-old-$release_id" \
    "$systemd_unit_dir/.calculator.service.trada-old-$release_id" "$systemd_unit_dir/.trada-folio.service.trada-old-$release_id" \
    "$systemd_unit_dir/.trada-buttercheck.service.trada-old-$release_id" "$systemd_unit_dir/.trada-label.service.trada-old-$release_id"; do
    sudo rm -rf -- "$path" || cleanup_status=1
  done
  [[ -z "${systemd_unit_stage_dir:-}" ]] || sudo rm -rf -- "$systemd_unit_stage_dir" || cleanup_status=1
  rm -rf -- "$rollback_root" || cleanup_status=1
  sudo docker image rm "$stoka_candidate_image" >/dev/null 2>&1 || cleanup_status=1
  [[ "$stoka_rollback_tag_created" != 1 ]] || sudo docker image rm "$stoka_rollback_image" >/dev/null 2>&1 || cleanup_status=1
  sudo docker image rm "$richer_candidate_image" >/dev/null 2>&1 || cleanup_status=1
  [[ "$richer_rollback_tag_created" != 1 ]] || sudo docker image rm "$richer_rollback_image" >/dev/null 2>&1 || cleanup_status=1

  local candidate candidates
  if candidates="$(find "$releases_root" -mindepth 1 -maxdepth 1 -type d -print)"; then
    while IFS= read -r candidate; do
      [[ -z "$candidate" ]] && continue
      if [[ "$candidate" -ef "$release_root" || "$candidate" -ef "$previous_active_release" ]] || grep -Fqx -- "$candidate" "$release_root/.trada-retained-backend-roots"; then
        continue
      fi
      rm -rf -- "$candidate" || cleanup_status=1
    done <<< "$candidates"
  else
    cleanup_status=1
  fi
  return "$cleanup_status"
}

acquire_identity_lifecycle_lock() {
  [[ ! -e "$identity_lock_control_dir" && ! -L "$identity_lock_control_dir" ]] || {
    echo 'Feishu identity lifecycle lock control directory already exists.' >&2
    return 1
  }
  install -d -m 700 -- "$identity_lock_control_dir"
  : > "$identity_lock_output"
  : > "$identity_lock_error"
  chmod 600 "$identity_lock_output" "$identity_lock_error"
  mkfifo -m 600 "$identity_lock_fifo"
  node "$release_root/trada/tooling/scripts/ops/feishu-identity-lifecycle.mjs" hold \
    --passauth-sqlite "$passauth_sqlite_path" \
    < "$identity_lock_fifo" > "$identity_lock_output" 2> "$identity_lock_error" &
  identity_lock_pid=$!
  exec 7>"$identity_lock_fifo"
  identity_lock_input_fd=7
  local attempt
  for ((attempt = 1; attempt <= 100; attempt += 1)); do
    if grep -Fqx ready "$identity_lock_output"; then return 0; fi
    if ! kill -0 "$identity_lock_pid" 2>/dev/null; then
      [[ ! -s "$identity_lock_error" ]] || cat "$identity_lock_error" >&2
      echo 'Feishu identity lifecycle lock holder exited before ready.' >&2
      return 1
    fi
    sleep 0.1
  done
  [[ ! -s "$identity_lock_error" ]] || cat "$identity_lock_error" >&2
  echo 'Timed out waiting for Feishu identity lifecycle lock.' >&2
  return 1
}

release_identity_lifecycle_lock() {
  [[ -n "$identity_lock_pid" ]] || return 0
  local status=0
  if kill -0 "$identity_lock_pid" 2>/dev/null; then
    if [[ -n "$identity_lock_input_fd" ]]; then
      printf 'release\n' >&7 || status=1
    fi
  else
    status=1
  fi
  if [[ -n "$identity_lock_input_fd" ]]; then
    exec 7>&- || status=1
    identity_lock_input_fd=""
  fi
  local attempt
  for ((attempt = 1; attempt <= 100; attempt += 1)); do
    kill -0 "$identity_lock_pid" 2>/dev/null || break
    sleep 0.1
  done
  if kill -0 "$identity_lock_pid" 2>/dev/null; then
    kill -TERM "$identity_lock_pid" 2>/dev/null || true
    status=1
  fi
  wait "$identity_lock_pid" || status=1
  identity_lock_pid=""
  if [[ "$status" == 0 ]] && grep -Fqx released "$identity_lock_output"; then
    rm -rf -- "$identity_lock_control_dir" || status=1
  else
    echo "Feishu identity lifecycle lock was not cleanly released; inspect $identity_lock_control_dir and the sidecar lock before retry." >&2
    status=1
  fi
  return "$status"
}

handle_stoka_lock_watchdog_signal() {
  report_stoka_lock_guard_failure
  terminate_stoka_guard_child
  echo 'Stoka deployment lock watchdog failed; refusing to continue.' >&2
  exit 98
}

handle_termination_signal() {
  local signal_name="$1" signal_status="$2"
  trap '' HUP INT TERM
  deployment_interrupted=1
  termination_signal="$signal_name"
  echo "Deployment interrupted by $signal_name" >&2
  terminate_stoka_guard_child
  exit "$signal_status"
}

handle_exit() {
  local status="$1"
  echo "Deploy timing: $deployment_stage $((SECONDS - deployment_stage_start))s; total $((SECONDS - deployment_timing_start))s; exit $status"
  local rollback_complete=0
  trap - ERR EXIT
  trap '' HUP INT TERM USR1
  terminate_stoka_guard_child
  # Atomic current is authoritative if a signal arrived just after rename.
  if [[ -L "$current_release_link" && "$(readlink -f "$current_release_link")" == "$release_root" ]]; then deployment_committed=1; fi
  if [[ "$status" != 0 && "$folio_v2_marker_seen" == 1 ]]; then
    # Verification itself can fail because the old timer restarted. Only the
    # exact committed cutover marker plus its migrated DB permits stopping it.
    if sudo node "$release_root/trada/tooling/scripts/ops/folio-catalog-v2-release.mjs" \
      guard-stop "$deploy_root" "$confirmed_release_head" "$folio_sqlite_path"; then
      sudo systemctl stop trada-folio || status=1
    else
      echo 'Folio v2 marker/database identity is uncertain; leaving service state unchanged for operator reconciliation.' >&2
      status=1
    fi
  fi
  if [[ "$status" != 0 && "$folio_read_model_fenced" == 1 && "$deployment_committed" != 1 ]]; then
    folio_read_model_preserve_failure || status=1
  elif [[ "$status" != 0 && "$stoka_retirement_active" == 1 && "$stoka_retirement_traffic_may_open" == 1 && "$deployment_committed" != 1 ]]; then
    preserve_post_traffic_retirement_failure || status=1
  elif [[ "$status" != 0 && "$maintenance_activation_failed" == 1 && "$deployment_committed" != 1 ]]; then
    echo 'Maintenance activation failed before application mutation; refusing rollback mutations and retaining evidence.' >&2
    status=1
  elif [[ "$status" != 0 && "$mutation_started" == 1 && "$deployment_committed" != 1 ]]; then
    if rollback_deployment; then
      rollback_complete=1
    else
      echo 'Rollback incomplete: one or more previous-release restore checks failed.' >&2
      status=1
    fi
  fi
  if [[ -n "$stoka_lock_pid" || -n "$stoka_lock_input_fd" ]]; then
    if ! release_stoka_deploy_locks; then
      echo 'Failed to cleanly release the Stoka deployment lock session.' >&2
      status=1
    fi
  fi
  if [[ "$status" != 0 && "$folio_read_model_fenced" == 1 && "$deployment_committed" != 1 ]]; then
    echo "Read-model candidate and rollback evidence retained at $release_root and $rollback_root" >&2
  elif [[ "$status" != 0 && "$deployment_interrupted" == 1 && "$mutation_started" == 1 && "$deployment_committed" != 1 ]]; then
    echo "Interruption evidence retained for ${termination_signal:-unknown-signal} at $rollback_root; release retained at $release_root" >&2
  elif [[ "$status" != 0 && "$maintenance_activation_failed" == 1 && "$deployment_committed" != 1 ]]; then
    echo "Maintenance activation evidence retained at $rollback_root; release retained at $release_root" >&2
  elif [[ "$status" != 0 && "$folio_v2_marker_seen" == 1 ]]; then
    echo "Folio v2 cutover remains pending; maintenance, candidate and recovery evidence must be reconciled. Marker: $deploy_root/folio-v2-pending.json" >&2
  elif [[ "$status" != 0 && "$deployment_committed" != 1 && ( "$mutation_started" != 1 || "$rollback_complete" == 1 ) ]]; then
    cleanup_failed_release || status=1
  elif [[ "$status" != 0 && "$mutation_started" == 1 && "$rollback_complete" != 1 ]]; then
    echo "Rollback evidence retained at $rollback_root; release retained at $release_root" >&2
  fi
  if ! release_identity_lifecycle_lock; then status=1; fi
  exit "$status"
}
trap 'handle_exit "$?"' EXIT
trap 'handle_termination_signal SIGHUP 129' HUP
trap 'handle_termination_signal SIGINT 130' INT
trap 'handle_termination_signal SIGTERM 143' TERM
trap 'handle_stoka_lock_watchdog_signal' USR1

mkdir -p -- "$deploy_root" "$releases_root"
install -d -m 700 -- "$rollback_root"
exec 9>"$deploy_root/deploy.lock"
if ! flock -n 9; then
  echo 'Another Trada deployment is already running; refusing concurrent cutover.' >&2
  exit 1
fi
[[ -d "$incoming_release" ]] || { echo "Incoming release is missing: $incoming_release" >&2; exit 1; }
mv -- "$incoming_release" "$release_root"

if [[ -L "$current_release_link" ]]; then
  previous_active_release="$(readlink -f -- "$current_release_link")"
  previous_current_link_present=1
fi
[[ -d "$previous_active_release" ]] || { echo "Previous active release is unavailable" >&2; exit 1; }
# The common flock covers both full and frontend releases. An interrupted static
# cutover must be recovered before either path can touch the active deployment.
[[ ! -e "$deploy_root/app-pending" && ! -L "$deploy_root/app-pending" ]] || { echo 'Interrupted App release requires recovery before deployment.' >&2; exit 1; }
[[ ! -e "$deploy_root/frontend-pending" ]] || { echo 'Interrupted frontend release requires recovery before deployment.' >&2; exit 1; }
[[ ! -e "$stoka_retirement_pending" && ! -L "$stoka_retirement_pending" ]] || { echo 'Interrupted Stoka retirement requires recovery before deployment.' >&2; exit 1; }
if sudo test -e "$deploy_root/folio-v2-pending.json" || sudo test -L "$deploy_root/folio-v2-pending.json"; then
  folio_v2_marker_seen=1
  [[ -f "$release_root/.trada-force-full" ]] || { echo 'Folio v2 pending cutover requires explicit --full release.' >&2; exit 1; }
  sudo node "$release_root/trada/tooling/scripts/ops/folio-catalog-v2-release.mjs" verify \
    "$deploy_root" "$confirmed_release_head" "$nginx_site" "$folio_sqlite_path"
  folio_v2_cutover=1
fi
folio_read_model_preflight
if [[ -n "$folio_read_model_recovery_expected" ]]; then
  folio_read_model_verify_failed_topology
  # The current symlink is the old logical release, while all inspected
  # services, images and static files belong to the failed candidate.
  # Keep that distinction alongside the new backup/rollback evidence.
  (umask 077
    printf 'schemaVersion=1\nlogicalCurrent=%s\nfailedCommit=%s\nfailedRelease=%s\nproof=systemd,docker,static-bytes,postgres,maintenance\n' \
      "$previous_active_release" "$folio_read_model_recovery_expected" "$folio_read_model_failed_release" \
      > "$rollback_root/folio-recovery-topology.txt")
  if [[ ! -f "$release_root/.trada-tools-only" ]]; then
    node "$release_root/trada/tooling/scripts/ops/tooling-release-state.mjs" proof \
      "$deploy_root" "$previous_active_release" "$confirmed_release_head"
  fi
fi
# All release modes require current maintenance/backup coverage, including tools-only.
# This is read-only: it neither runs retention nor creates/restores a backup.
sudo node "$release_root/trada/tooling/scripts/ops/verify-release-coverage.mjs" "$release_root" --installed

stoka_static_reserved=("$remote_root" "$passauth_web_root" "$trada_selector_root" "$formdesk_web_root" "$seal_web_root" "$expenses_web_root" "$richer_web_root" "$calculator_web_root" "$folio_web_root" "$buttercheck_web_root" "$label_web_root" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" "$expenses_data_dir" "$expenses_storage_dir" "$richer_storage_dir" "$richer_backup_dir" "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "$buttercheck_data_dir" "$formdesk_sqlite_path" "$seal_sqlite_path" "$expenses_sqlite_path" "$calculator_sqlite_path" "$folio_sqlite_path" "$label_sqlite_path" "$buttercheck_sqlite_path" "$nginx_site")
sudo node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" static-parent "$stoka_static_parent" "$previous_active_release" "${stoka_static_reserved[@]}"
if [[ -f "$release_root/.trada-tools-only" ]]; then
  [[ ! -f "$release_root/.trada-force-full" && ! -f "$release_root/.trada-app-scope" ]] || { echo 'Tooling approval cannot include application mutation.' >&2; exit 1; }
  node "$release_root/trada/tooling/scripts/ops/tooling-release-state.mjs" commit "$deploy_root" "$previous_active_release" "$release_root" "$confirmed_release_head"
  # The durable tooling receipt is committed before proof. A failed proof must
  # retain its immutable source directory for diagnosis and safe retry.
  deployment_committed=1
  node "$release_root/trada/tooling/scripts/ops/tooling-release-state.mjs" proof "$deploy_root" "$previous_active_release" "$confirmed_release_head"
  echo "TRADA_DEPLOY_RESULT tooling - $confirmed_release_head"
  exit 0
fi
source "$release_root/trada/tooling/scripts/ops/deploy-app-remote.sh"
source "$release_root/trada/tooling/scripts/ops/deploy-frontend-remote.sh"
try_frontend_release
folio_read_model_require_backend_mode
try_app_release
[[ -f "$release_root/.trada-force-full" ]] || { echo 'Full release requires explicit --full; no automatic scope widening.' >&2; exit 1; }
node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" candidate-paths "$label_web_root" \
  "$remote_root" "$passauth_web_root" "$trada_selector_root" "$formdesk_web_root" "$seal_web_root" \
  "$expenses_web_root" "$richer_web_root" "$calculator_web_root" "$folio_web_root" "$buttercheck_web_root" \
  "$stoka_static_parent" "$passauth_data_dir" "$formdesk_data_dir" "$seal_storage_dir" \
  "$expenses_data_dir" "$expenses_storage_dir" "$richer_storage_dir" "$richer_backup_dir" \
  "$calculator_data_dir" "$folio_data_dir" "$label_data_dir" "$buttercheck_data_dir" "$formdesk_sqlite_path" \
  "$seal_sqlite_path" "$expenses_sqlite_path" "$calculator_sqlite_path" "$folio_sqlite_path" \
  "$label_sqlite_path" "$buttercheck_sqlite_path" "$nginx_site"
node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" retained-backends "$previous_active_release" "$deploy_root/frontend-source.json" > "$release_root/.trada-retained-backend-roots"
if [[ -n "$folio_read_model_failed_release" ]]; then
  printf '%s\n' "$folio_read_model_failed_release" >> "$release_root/.trada-retained-backend-roots"
fi
[[ -r "$stoka_env_file" ]] || { echo "Stoka production env is not readable" >&2; exit 1; }
sudo bash -c '
set -euo pipefail
env_file="$1"
[[ -f "$env_file" && ! -L "$env_file" && -s "$env_file" ]]
[[ "$(stat -c %u -- "$env_file")" == 0 && "$(stat -c %a -- "$env_file")" == 600 ]]
set -a; source "$env_file"; set +a
[[ "${FOLIO_FEISHU_CONFIG_PATH:-}" == /* && "${FOLIO_PROJECTION_CONFIG_PATH:-}" == /* ]]
[[ -n "${FOLIO_FEISHU_APP_ID:-}" && -n "${FOLIO_FEISHU_APP_SECRET:-}" ]]
[[ "${FOLIO_SYNC_INTERVAL_MS:-}" =~ ^[1-9][0-9]*$ ]]
for config_file in "$FOLIO_FEISHU_CONFIG_PATH" "$FOLIO_PROJECTION_CONFIG_PATH"; do
  [[ -f "$config_file" && ! -L "$config_file" && -s "$config_file" ]]
  sudo -u ubuntu test -r "$config_file"
done
' bash "$folio_env_file" || { echo 'Folio production env and config files must exist, be private, and be readable by the service account' >&2; exit 1; }
sudo bash -c '
set -euo pipefail
label_env="$1"
folio_env="$2"
label_sqlite="$3"
[[ -f "$label_env" && ! -L "$label_env" && -s "$label_env" ]] || exit 1
[[ "$(stat -c %u -- "$label_env")" == 0 && "$(stat -c %a -- "$label_env")" == 600 ]] || exit 1
set -a; source "$label_env"; set +a
[[ -z "${SQLITE_PATH:-}" || "${SQLITE_PATH:-}" == "$label_sqlite" ]] || exit 1
[[ -z "${HOST:-}" || "${HOST:-}" == 127.0.0.1 ]] || exit 1
[[ -z "${PORT:-}" || "${PORT:-}" == 8799 ]] || exit 1
[[ -z "${NODE_ENV:-}" || "${NODE_ENV:-}" == production ]] || exit 1
[[ "${FOLIO_BASE_URL:-}" == http://127.0.0.1:8797 ]] || exit 1
[[ "${PLATFORM_AUTH_MODE:-}" == required ]] || exit 1
[[ "${PLATFORM_AUTH_VERIFY_URL:-}" == http://127.0.0.1:5176 ]] || exit 1
[[ "${PLATFORM_SESSION_COOKIE_NAME:-}" == passauth_session ]] || exit 1
label_token="${FOLIO_LABEL_TOKEN:-}"
[[ ${#label_token} -ge 32 ]] || exit 1
unset FOLIO_LABEL_TOKEN
set -a; source "$folio_env"; set +a
[[ -n "${FOLIO_LABEL_TOKEN:-}" && "$label_token" == "$FOLIO_LABEL_TOKEN" ]] || exit 1
' bash "$label_env_file" "$folio_env_file" "$label_sqlite_path" || { echo 'Label production env, runtime paths, and matching Folio service token are required' >&2; exit 1; }

verify_private_richer_env() {
  sudo bash -c 'set -euo pipefail
env_file="$1"
env_dir="$(dirname -- "$env_file")"
[[ -r "$env_file" && -f "$env_file" && ! -L "$env_file" ]]
[[ "$(stat -c %u -- "$env_file")" == 0 ]]
[[ "$(stat -c %a -- "$env_file")" == 600 ]]
[[ -d "$env_dir" && ! -L "$env_dir" ]]
[[ "$(stat -c %u -- "$env_dir")" == 0 ]]
env_dir_mode="$(stat -c %a -- "$env_dir")"
(( (8#$env_dir_mode & 0022) == 0 ))
' bash "$richer_env_file" || {
    echo "Richer production env must be a root-owned 0600 regular file in a root-owned non-writable directory" >&2
    return 1
  }
}

verify_private_richer_env

cd "$release_root"
export TRADA_RELEASE_COMMIT="$confirmed_release_head"
prebuilt_manifest_sha=""
prebuilt_audit_root="$deploy_root/prebuilt-imports/$release_id"
if [[ -e "$release_root/.trada-images-request.json" || -L "$release_root/.trada-images-request.json" ]]; then
  [[ -f "$release_root/.trada-force-full" && ! -e "$release_root/.trada-app-scope" ]] || { echo 'Prebuilt images require full release.' >&2; exit 1; }
  prebuilt_manifest_sha="$(python3 - "$release_root/.trada-images-request.json" "$confirmed_release_head" <<'PREBUILT_REQUEST'
import json,pathlib,re,sys
p=pathlib.Path(sys.argv[1])
assert p.is_file() and not p.is_symlink() and p.stat().st_size <= 1024
v=json.loads(p.read_text())
assert set(v)=={'schemaVersion','sourceCommit','manifestSha256'} and v['schemaVersion']==1
assert v['sourceCommit']==sys.argv[2] and re.fullmatch('[0-9a-f]{64}',v['manifestSha256'])
print(v['manifestSha256'])
PREBUILT_REQUEST
)"
  python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" \
    --bundle "$release_root/.trada-images" --source-root "$release_root" \
    --commit "$confirmed_release_head" --manifest-sha256 "$prebuilt_manifest_sha"
  install -d -m 700 -- "$deploy_root/prebuilt-imports"
  mkdir -m 700 -- "$prebuilt_audit_root"
  cp -- "$release_root/.trada-images/manifest.json" "$prebuilt_audit_root/manifest.json"
  cp -- "$release_root/.trada-images-request.json" "$prebuilt_audit_root/request.json"
fi
checkpoint install
npm ci
checkpoint build
npm run build
npm run verify:seal-production-layout

preflight_passauth_production_env() {
  sudo bash -c 'set -euo pipefail
env_file="$1"
release_root="$2"
service_uid="$3"
[[ -r "$env_file" ]] || { echo "PassAuth production env file is not readable" >&2; exit 1; }
unset TRADA_FEISHU_IDENTITY_ENABLED FEISHU_IDENTITY_SQLITE_PATH FEISHU_IDENTITY_SQLITE_OWNER_UID
set -a; source "$env_file"; set +a
[[ "${NODE_ENV:-production}" == production ]] || { echo "PassAuth production env must use NODE_ENV=production" >&2; exit 1; }
export NODE_ENV=production FEISHU_IDENTITY_SQLITE_OWNER_UID="$service_uid"
cd "$release_root"
node trada/tooling/scripts/ops/passauth-production-preflight.mjs
' bash "$passauth_env_file" "$release_root" "$feishu_identity_service_uid"
}

preflight_feishu_identity_storage() {
  sudo bash -c 'set -euo pipefail
passauth_env="$1"; seal_env="$2"; expenses_env="$3"; expected_path="$4"
read_enabled() {
  local env_file="$1"
  [[ -f "$env_file" && ! -L "$env_file" ]] || { echo "Feishu identity env is missing or symbolic" >&2; exit 1; }
  (
    unset TRADA_FEISHU_IDENTITY_ENABLED FEISHU_IDENTITY_SQLITE_PATH
    set -a; source "$env_file"; set +a
    value="${TRADA_FEISHU_IDENTITY_ENABLED:-0}"
    [[ "$value" == 0 || "$value" == 1 ]] || { echo "Feishu identity flag must be 0 or 1" >&2; exit 1; }
    [[ -z "${FEISHU_IDENTITY_SQLITE_PATH:-}" || "$FEISHU_IDENTITY_SQLITE_PATH" == "$expected_path" ]] || {
      echo "Feishu identity SQLite path differs from fixed sidecar" >&2; exit 1;
    }
    printf "%s" "$value"
  )
}
passauth_enabled="$(read_enabled "$passauth_env")"
seal_enabled="$(read_enabled "$seal_env")"
expenses_enabled="$(read_enabled "$expenses_env")"
[[ "$passauth_enabled" == "$seal_enabled" && "$passauth_enabled" == "$expenses_enabled" ]] || {
  echo "Feishu identity flag differs across PassAuth, Seal and Expenses" >&2; exit 1;
}
unset TRADA_FEISHU_IDENTITY_ENABLED FEISHU_IDENTITY_SQLITE_PATH PLATFORM_SQLITE_PATH
set -a; source "$passauth_env"; set +a
[[ -n "${PLATFORM_SQLITE_PATH:-}" ]] || { echo "PassAuth SQLite path is required" >&2; exit 1; }
[[ "$expected_path" == "$(dirname -- "$PLATFORM_SQLITE_PATH")/feishu-identity.sqlite" ]] || {
  echo "Feishu identity sidecar path differs from PassAuth SQLite directory" >&2; exit 1;
}
[[ -z "${FEISHU_IDENTITY_SQLITE_PATH:-}" || "$FEISHU_IDENTITY_SQLITE_PATH" == "$expected_path" ]] || {
  echo "Feishu identity SQLite path differs from fixed sidecar" >&2; exit 1;
}
[[ "$passauth_enabled" != 1 || "${FEISHU_IDENTITY_SQLITE_PATH:-}" == "$expected_path" ]] || {
  echo "Enabled Feishu identity storage requires the fixed SQLite path" >&2; exit 1;
}
if [[ -e "$expected_path" || -L "$expected_path" ]]; then
  [[ ! -L "$expected_path" ]] || { echo "Feishu identity SQLite must not be a symlink" >&2; exit 1; }
  if [[ "$passauth_enabled" == 1 ]]; then printf enabled-existing; else printf disabled-existing; fi
else
  [[ "$passauth_enabled" != 1 ]] || { echo "Enabled Feishu identity SQLite is missing" >&2; exit 1; }
  printf disabled-uninitialized
fi
' bash "$passauth_env_file" "$seal_auth_bridge_env_file" "$expenses_env_file" "$feishu_identity_sqlite_path"
}

preflight_expenses_production_env() {
  sudo bash -c 'set -euo pipefail
env_file="$1"
release_root="$2"
sqlite_path="$3"
storage_dir="$4"
[[ -r "$env_file" ]] || { echo "Expenses production env file is not readable" >&2; exit 1; }
set -a; source "$env_file"; set +a
export NODE_ENV=production HOST=127.0.0.1 PORT=8794
export SQLITE_PATH="$sqlite_path" EXPENSES_STORAGE_DIR="$storage_dir"
export PLATFORM_AUTH_MODE=required PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
export PLATFORM_SESSION_COOKIE_NAME=passauth_session
command -v pdftoppm >/dev/null || { echo "Expenses PDF preview dependency is missing: pdftoppm" >&2; exit 1; }
cd "$release_root"
node trada/tooling/scripts/ops/expenses-production-preflight.mjs
' bash "$expenses_env_file" "$release_root" "$expenses_sqlite_path" "$expenses_storage_dir"
}

preflight_richer_production_env() {
  verify_private_richer_env
  sudo bash -c 'set -euo pipefail
env_file="$1"
storage_dir="$2"
backup_dir="$3"
expected_project="$4"
[[ -r "$env_file" && ! -L "$env_file" ]] || { echo "Richer production env file is not readable" >&2; exit 1; }
set -a; source "$env_file"; set +a
[[ "${RICHER_DATABASE_NAME:-richer}" == *richer* ]] || { echo "Richer database name must identify Richer" >&2; exit 1; }
[[ "${RICHER_DATABASE_USER:-richer_app}" == *richer* ]] || { echo "Richer database user must identify Richer" >&2; exit 1; }
[[ "${RICHER_POSTGRES_PASSWORD:-}" =~ ^[A-Za-z0-9_-]{32,}$ ]] || { echo "RICHER_POSTGRES_PASSWORD must be a URL-safe secret of at least 32 characters" >&2; exit 1; }
[[ "${RICHER_STORAGE_DIR:-}" == "$storage_dir" ]] || { echo "RICHER_STORAGE_DIR does not match the deploy reservation" >&2; exit 1; }
[[ "${RICHER_BACKUP_DIR:-}" == "$backup_dir" ]] || { echo "RICHER_BACKUP_DIR does not match the deploy reservation" >&2; exit 1; }
[[ "${RICHER_COMPOSE_PROJECT:-richer}" == "$expected_project" ]] || { echo "Richer compose project does not match the deploy reservation" >&2; exit 1; }
[[ -d "$storage_dir" && ! -L "$storage_dir" ]] || { echo "Richer storage directory must be provisioned as a real directory" >&2; exit 1; }
[[ -d "$backup_dir" && ! -L "$backup_dir" ]] || { echo "Richer backup directory must be provisioned as a real directory" >&2; exit 1; }
' bash "$richer_env_file" "$richer_storage_dir" "$richer_backup_dir" "$richer_project"
}

read_passauth_sqlite_path() {
  sudo bash -c 'set -euo pipefail
env_file="$1"
release_root="$2"
set -a; source "$env_file"; set +a
sqlite_path="${PLATFORM_SQLITE_PATH:-}"
[[ -n "$sqlite_path" ]] || { echo "PassAuth PLATFORM_SQLITE_PATH is required for deployment backup" >&2; exit 1; }
[[ "$sqlite_path" == /* ]] || { echo "PassAuth PLATFORM_SQLITE_PATH must be absolute in production" >&2; exit 1; }
printf "%s" "$sqlite_path"
' bash "$passauth_env_file" "$release_root"
}

create_deployment_backups() {
  local passauth_sqlite_path="$1"
  local backup_stage="${2:-$deployment_backup_stage}"
  local backup_root="${3:-$deployment_backup_root}"
  local backup_operation="${4:-production-deploy:$release_id}"
  local richer_backup="${5:-}"
  local expenses_backup_created=1
  local calculator_backup_created=1
  local folio_backup_created=1
  local label_backup_created=1
  local buttercheck_backup_created=1
  [[ ! -e "$backup_root" && ! -L "$backup_root" ]] || { echo "Deployment backup already exists: $backup_root" >&2; return 1; }
  rm -rf -- "$backup_stage"
  install -d -m 700 -- "$deployment_backups_root" "$backup_stage"

  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
    --source "$passauth_sqlite_path" \
    --destination "$backup_stage/passauth.sqlite" \
    --database-identity passauth \
    --required-table shared_accounts
  if [[ "$feishu_identity_state" != disabled-uninitialized ]]; then
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" feishu-identity-sqlite \
      --source "$feishu_identity_sqlite_path" \
      --destination "$backup_stage/feishu-identity.sqlite"
  fi
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
    --source "$formdesk_sqlite_path" \
    --destination "$backup_stage/formdesk.sqlite" \
    --database-identity formdesk \
    --required-table users
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
    --source "$seal_sqlite_path" \
    --destination "$backup_stage/seal.sqlite" \
    --database-identity seal \
    --required-table seal_cases
  if [[ ! -e "$expenses_sqlite_path" ]]; then
    echo "Skipping Expenses deployment backup: database is not initialized yet ($expenses_sqlite_path)"
    expenses_backup_created=0
  elif node --input-type=module - "$expenses_sqlite_path" <<'NODE'
import { DatabaseSync } from 'node:sqlite'

const database = new DatabaseSync(process.argv[2], { readOnly: true })
try {
  const table = database.prepare(
    "select name from sqlite_master where type = 'table' and name = 'custom_rule_categories'",
  ).get()
  process.exit(table ? 0 : 2)
} finally {
  database.close()
}
NODE
  then
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
      --source "$expenses_sqlite_path" \
      --destination "$backup_stage/expenses.sqlite" \
      --database-identity expenses \
      --required-table custom_rule_categories
  else
    expenses_backup_status=$?
    if [[ "$expenses_backup_status" -eq 2 ]]; then
      echo "Skipping Expenses deployment backup: custom_rule_categories is not initialized yet ($expenses_sqlite_path)"
      expenses_backup_created=0
    else
      echo "Unable to inspect Expenses database before deployment backup: $expenses_sqlite_path" >&2
      return "$expenses_backup_status"
    fi
  fi

  if [[ ! -e "$calculator_sqlite_path" ]]; then
    echo "Skipping Calculator deployment backup: database is not initialized yet ($calculator_sqlite_path)"
    calculator_backup_created=0
  else
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
      --source "$calculator_sqlite_path" \
      --destination "$backup_stage/calculator.sqlite" \
      --database-identity calculator \
      --required-table calculator_saved_calculations
  fi
  if [[ ! -e "$folio_sqlite_path" ]]; then
    if [[ "$(sed -n '1p' "$rollback_root/folio.state")" != not-found ]]; then
      echo "Folio service exists but its SQLite database is missing; refusing production cutover." >&2
      return 1
    fi
    echo "Skipping Folio deployment backup: database is not initialized yet ($folio_sqlite_path)"
    folio_backup_created=0
  else
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
      --source "$folio_sqlite_path" \
      --destination "$backup_stage/folio.sqlite" \
      --database-identity folio \
      --required-table folio_records
  fi
  if [[ -L "$buttercheck_sqlite_path" ]]; then
    echo 'Buttercheck permissions database must not be a symbolic link.' >&2; return 1
  elif [[ -e "$buttercheck_sqlite_path" ]]; then
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
      --source "$buttercheck_sqlite_path" --destination "$backup_stage/buttercheck.sqlite" \
      --database-identity buttercheck --required-table buttercheck_capability_overrides
  elif sudo grep -q '^Environment="SQLITE_PATH=' "$systemd_unit_dir/trada-buttercheck.service" 2>/dev/null; then
    echo 'Buttercheck permissions database is missing; refusing to reset grants.' >&2; return 1
  else
    buttercheck_backup_created=0
  fi
  if [[ -L "$label_sqlite_path" ]]; then
    echo 'Label SQLite database path must not be a symbolic link.' >&2
    return 1
  fi
  if [[ ! -e "$label_sqlite_path" ]]; then
    if [[ "$(sed -n '1p' "$rollback_root/label.state")" != not-found ]]; then
      echo 'Label service exists but its SQLite database is missing; refusing production cutover.' >&2
      return 1
    fi
    label_backup_created=0
  else
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" sqlite \
      --source "$label_sqlite_path" \
      --destination "$backup_stage/label.sqlite" \
      --database-identity label \
      --required-table label_user_templates
  fi

  if ! (
    umask 077
    sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" \
      --env-file "$stoka_env_file" \
      -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" \
      exec -T postgres pg_dump \
      --format=p --clean --if-exists --no-owner --no-privileges --serializable-deferrable \
      -U stoka -d stoka > "$backup_stage/stoka.sql"
  ); then
    echo 'Consistent Stoka pg_dump failed; refusing production cutover.' >&2
    return 1
  fi
  chmod 600 "$backup_stage/stoka.sql"

  local manifest_args=(manifest --directory "$backup_stage" --operation "$backup_operation"
    --feishu-identity-state "$feishu_identity_state")
  if [[ "$expenses_backup_created" -eq 0 ]]; then
    manifest_args+=(--optional-database-identities expenses)
  fi
  if [[ "$calculator_backup_created" -eq 0 ]]; then
    manifest_args+=(--optional-database-identities calculator)
  fi
  if [[ "$folio_backup_created" -eq 0 ]]; then
    manifest_args+=(--optional-database-identities folio)
  fi
  if [[ "$buttercheck_backup_created" -eq 0 ]]; then
    manifest_args+=(--optional-database-identities buttercheck)
  fi
  if [[ "$label_backup_created" -eq 0 ]]; then
    manifest_args+=(--optional-database-identities label)
  fi
  if [[ -n "$richer_backup" ]]; then
    manifest_args+=(--richer-backup "$richer_backup")
    # Richer owns a root-only backup directory; only manifest verification needs root.
    sudo node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" "${manifest_args[@]}"
  else
    node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" "${manifest_args[@]}"
  fi
  [[ -s "$backup_stage/backup-manifest.json" ]] || { echo 'Deployment backup manifest is missing' >&2; return 1; }
  mv -- "$backup_stage" "$backup_root"
  node "$release_root/trada/tooling/scripts/ops/create-deploy-backups.mjs" fsync-directory \
    --directory "$deployment_backups_root"
  echo "Verified deployment database backup retained at $backup_root"
}

create_richer_deployment_backup() {
  [[ "$previous_richer_running" == 1 ]] || return 0
  [[ ! -e "$richer_backup_path" && ! -L "$richer_backup_path" ]] || {
    echo "Richer deployment backup already exists: $richer_backup_path" >&2
    return 1
  }
  sudo bash "$release_root/backend/apps/richer/scripts/backup-production.sh" \
    "$richer_env_file" "$richer_backup_path"
  sudo test -s "$richer_backup_path/backup-manifest.json" || {
    echo 'Verified Richer deployment backup manifest is missing.' >&2
    return 1
  }
}

create_quiesced_deployment_backup() {
  local quiesced_feishu_identity_state
  quiesced_feishu_identity_state="$(preflight_feishu_identity_storage)"
  [[ "$quiesced_feishu_identity_state" == "$feishu_identity_state" ]] || {
    echo 'Feishu identity storage state changed between baseline and quiesced backup.' >&2
    return 1
  }
  local richer_backup=""
  if [[ "$previous_richer_running" == 1 ]]; then
    richer_backup="$richer_backup_path"
  fi
  create_deployment_backups "$passauth_sqlite_path" "$quiesced_backup_stage" "$quiesced_backup_root" \
    "production-deploy-quiesced:$release_id" "$richer_backup"
}

passauth_sqlite_path="$(read_passauth_sqlite_path)"
feishu_identity_sqlite_path="$(dirname -- "$passauth_sqlite_path")/feishu-identity.sqlite"
feishu_identity_service_uid="$(id -u ubuntu)"
acquire_identity_lifecycle_lock
feishu_identity_state="$(preflight_feishu_identity_storage)"
preflight_passauth_production_env
folio_read_model_probe_preflight
folio_primary_backup_preflight
preflight_expenses_production_env
preflight_richer_production_env
sudo test -s "$formdesk_auth_bridge_env_file" || { echo 'FormDesk auth bridge env must exist before deployment' >&2; exit 1; }
sudo test -s "$seal_auth_bridge_env_file" || { echo 'Seal auth bridge env must exist before deployment' >&2; exit 1; }
sudo bash -c '
set -euo pipefail
set -a
source "$1"
FOLIO_PREFLIGHT_FORMDESK_TOKEN="${FOLIO_SERVICE_TOKEN:-}"
FOLIO_PREFLIGHT_FORMDESK_MANAGED="${FOLIO_MANAGED_SOURCES_PATH:-}"
source "$2"
FOLIO_PREFLIGHT_STOKA_TOKEN="${FOLIO_SERVICE_TOKEN:-}"
FOLIO_PREFLIGHT_STOKA_MANAGED="${FOLIO_MANAGED_SOURCES_PATH:-}"
source "$3"
FOLIO_PREFLIGHT_RICHER_TOKEN="${FOLIO_SERVICE_TOKEN:-}"
FOLIO_PREFLIGHT_RICHER_MANAGED="${FOLIO_MANAGED_SOURCES_PATH:-}"
source "$4"
export FOLIO_PREFLIGHT_FORMDESK_TOKEN FOLIO_PREFLIGHT_FORMDESK_MANAGED
export FOLIO_PREFLIGHT_STOKA_TOKEN FOLIO_PREFLIGHT_STOKA_MANAGED
export FOLIO_PREFLIGHT_RICHER_TOKEN FOLIO_PREFLIGHT_RICHER_MANAGED
export FOLIO_PREFLIGHT_PROJECTIONS="${FOLIO_PROJECTION_CONFIG_PATH:-}"
for managed_file in "$FOLIO_PREFLIGHT_FORMDESK_MANAGED" "$FOLIO_PREFLIGHT_STOKA_MANAGED" "$FOLIO_PREFLIGHT_RICHER_MANAGED"; do
  [[ -n "$managed_file" && "$managed_file" == /* ]]
  sudo -u ubuntu test -r "$managed_file"
done
sudo -u ubuntu test -r "$6"
cd "$5"
node trada/tooling/scripts/ops/folio-production-preflight.mjs "$6"
' bash "$formdesk_auth_bridge_env_file" "$stoka_env_file" "$richer_env_file" "$folio_env_file" "$release_root" "$folio_sqlite_path" || {
  echo 'Folio production projection identity preflight failed; no application data or service changed.' >&2
  exit 1
}
command -v soffice >/dev/null 2>&1 || { echo 'LibreOffice soffice is required before deployment' >&2; exit 1; }

sudo node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" init-static-parent "$stoka_static_parent" "$previous_active_release" "${stoka_static_reserved[@]}"
node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" static-topology "$release_root/.trada-static-topology.json" "$stoka_static_parent"
stage_web_root "$release_root/frontend/apps/stoka/dist" "$stoka_web_root" stoka
stage_web_root "$release_root/frontend/apps/platform/dist" "$passauth_web_root" passauth
stage_web_root "$release_root/frontend/apps/platform/dist-selector" "$trada_selector_root" selector
stage_web_root "$release_root/frontend/apps/formdesk/dist" "$formdesk_web_root" formdesk
stage_web_root "$release_root/frontend/apps/seal/dist" "$seal_web_root" seal
stage_web_root "$release_root/frontend/apps/expenses/dist" "$expenses_web_root" expenses
stage_web_root "$release_root/frontend/apps/richer/dist" "$richer_web_root" richer
stage_web_root "$release_root/frontend/apps/calculator/dist" "$calculator_web_root" calculator
stage_web_root "$release_root/frontend/apps/folio/dist" "$folio_web_root" folio
stage_web_root "$release_root/frontend/apps/buttercheck/dist" "$buttercheck_web_root" buttercheck
stage_web_root "$release_root/frontend/apps/label/dist" "$label_web_root" label

sudo node "$release_root/trada/tooling/scripts/ops/prepare-capability-env.mjs" "$passauth_env_file" "$capability_env_file"
capability_env_file_unit="$(systemd_escape "$capability_env_file")"
release_root_unit="$(systemd_escape "$release_root")"
passauth_env_file_unit="$(systemd_escape "$passauth_env_file")"
passauth_data_dir_unit="$(systemd_escape "$passauth_data_dir")"
formdesk_sqlite_path_unit="$(systemd_escape "$formdesk_sqlite_path")"
formdesk_auth_bridge_env_file_unit="$(systemd_escape "$formdesk_auth_bridge_env_file")"
formdesk_data_dir_unit="$(systemd_escape "$formdesk_data_dir")"
seal_sqlite_path_unit="$(systemd_escape "$seal_sqlite_path")"
seal_storage_dir_unit="$(systemd_escape "$seal_storage_dir")"
seal_auth_bridge_env_file_unit="$(systemd_escape "$seal_auth_bridge_env_file")"
expenses_sqlite_path_unit="$(systemd_escape "$expenses_sqlite_path")"
expenses_storage_dir_unit="$(systemd_escape "$expenses_storage_dir")"
expenses_env_file_unit="$(systemd_escape "$expenses_env_file")"
calculator_sqlite_path_unit="$(systemd_escape "$calculator_sqlite_path")"
folio_sqlite_path_unit="$(systemd_escape "$folio_sqlite_path")"
folio_env_file_unit="$(systemd_escape "$folio_env_file")"
label_sqlite_path_unit="$(systemd_escape "$label_sqlite_path")"
label_env_file_unit="$(systemd_escape "$label_env_file")"
sudo install -d -- "$systemd_unit_dir"
systemd_unit_stage_dir="$systemd_unit_dir/.trada-stage-$release_id"
sudo install -d -m 700 -- "$systemd_unit_stage_dir"
passauth_unit_stage="$systemd_unit_stage_dir/passauth.service"
formdesk_unit_stage="$systemd_unit_stage_dir/formdesk.service"
seal_unit_stage="$systemd_unit_stage_dir/seal.service"
expenses_unit_stage="$systemd_unit_stage_dir/expenses.service"
calculator_unit_stage="$systemd_unit_stage_dir/calculator.service"
folio_unit_stage="$systemd_unit_stage_dir/trada-folio.service"
buttercheck_unit_stage="$systemd_unit_stage_dir/trada-buttercheck.service"
label_unit_stage="$systemd_unit_stage_dir/trada-label.service"

# Final atomic target: sudo tee /etc/systemd/system/passauth.service
sudo tee "$passauth_unit_stage" >/dev/null <<PASSAUTH_UNIT
[Unit]
Description=PassAuth API
After=network.target
[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$release_root_unit
EnvironmentFile=$passauth_env_file_unit
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm --workspace ./backend/apps/platform run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$passauth_data_dir_unit" /tmp
[Install]
WantedBy=multi-user.target
PASSAUTH_UNIT

# Final atomic target: sudo tee /etc/systemd/system/formdesk.service
sudo tee "$formdesk_unit_stage" >/dev/null <<FORMDESK_UNIT
[Unit]
Description=FormDesk API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8791
Environment="SQLITE_PATH=$formdesk_sqlite_path_unit"
Environment=SESSION_COOKIE_NAME=formdesk_session
Environment=SESSION_COOKIE_PATH=/
Environment=SESSION_COOKIE_SECURE=true
Environment=CHROME_BIN=/usr/bin/google-chrome
EnvironmentFile=-$formdesk_auth_bridge_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/formdesk run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$formdesk_data_dir_unit" /tmp
[Install]
WantedBy=multi-user.target
FORMDESK_UNIT

# SEAL_UNIT_CONTENT
sudo tee "$seal_unit_stage" >/dev/null <<SEAL_UNIT
[Unit]
Description=Seal API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8792
Environment="SQLITE_PATH=$seal_sqlite_path_unit"
Environment="SEAL_STORAGE_DIR=$seal_storage_dir_unit"
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
Environment=LIBREOFFICE_BIN=/usr/bin/soffice
EnvironmentFile=-$seal_auth_bridge_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/seal run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$(dirname "$seal_sqlite_path")")" "$seal_storage_dir_unit" /tmp
[Install]
WantedBy=multi-user.target
SEAL_UNIT
# SEAL_UNIT_CONTENT_END

# EXPENSES_UNIT_CONTENT
sudo tee "$expenses_unit_stage" >/dev/null <<EXPENSES_UNIT
[Unit]
Description=Expenses API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8794
Environment="SQLITE_PATH=$expenses_sqlite_path_unit"
Environment="EXPENSES_STORAGE_DIR=$expenses_storage_dir_unit"
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
EnvironmentFile=$expenses_env_file_unit
EnvironmentFile=$capability_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/expenses run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$(dirname "$expenses_sqlite_path")")" "$expenses_storage_dir_unit" /tmp
[Install]
WantedBy=multi-user.target
EXPENSES_UNIT
# EXPENSES_UNIT_CONTENT_END

# CALCULATOR_UNIT_CONTENT
sudo tee "$calculator_unit_stage" >/dev/null <<CALCULATOR_UNIT
[Unit]
Description=Calculator API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
UMask=0077
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8796
Environment="SQLITE_PATH=$calculator_sqlite_path_unit"
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
EnvironmentFile=$capability_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/calculator run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$calculator_data_dir")" /tmp
[Install]
WantedBy=multi-user.target
CALCULATOR_UNIT
# CALCULATOR_UNIT_CONTENT_END

# FOLIO_UNIT_CONTENT
sudo tee "$folio_unit_stage" >/dev/null <<FOLIO_UNIT
[Unit]
Description=Folio API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
UMask=0077
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8797
Environment="SQLITE_PATH=$folio_sqlite_path_unit"
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
EnvironmentFile=$folio_env_file_unit
EnvironmentFile=$capability_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$folio_data_dir")" /tmp
[Install]
WantedBy=multi-user.target
FOLIO_UNIT
# FOLIO_UNIT_CONTENT_END

# ButterCheck is memory-only. It has no database, upload directory or env file;
# PrivateTmp and the application memory cap bound its transient evidence.
sudo tee "$buttercheck_unit_stage" >/dev/null <<BUTTERCHECK_UNIT
[Unit]
Description=ButterCheck API
After=network.target passauth.service
Wants=passauth.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
UMask=0077
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8798
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
Environment=BUTTERCHECK_MAX_MEMORY_MIB=256
Environment="SQLITE_PATH=$(systemd_escape "$buttercheck_sqlite_path")"
EnvironmentFile=$capability_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/buttercheck run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$buttercheck_data_dir")" /tmp
MemoryMax=1024M
MemorySwapMax=0
LimitCORE=0
[Install]
WantedBy=multi-user.target
BUTTERCHECK_UNIT

sudo tee "$label_unit_stage" >/dev/null <<LABEL_UNIT
[Unit]
Description=Label API
After=network.target passauth.service trada-folio.service
Wants=passauth.service trada-folio.service
[Service]
Type=simple
User=ubuntu
Group=ubuntu
UMask=0077
WorkingDirectory=$release_root_unit
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8799
Environment="SQLITE_PATH=$label_sqlite_path_unit"
Environment=PLATFORM_AUTH_MODE=required
Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session
EnvironmentFile=$label_env_file_unit
EnvironmentFile=$capability_env_file_unit
ExecStart=/usr/bin/npm --workspace ./backend/apps/label run start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths="$(systemd_escape "$label_data_dir")" /tmp
[Install]
WantedBy=multi-user.target
LABEL_UNIT

sudo systemd-analyze verify \
  "$passauth_unit_stage" "$formdesk_unit_stage" "$seal_unit_stage" "$expenses_unit_stage" "$calculator_unit_stage" "$folio_unit_stage" "$buttercheck_unit_stage" "$label_unit_stage"

for service in passauth formdesk seal expenses calculator folio buttercheck label; do capture_service_state "$service"; done
previous_seal_enabled_state="$(sed -n '1p' "$rollback_root/seal.state")"
previous_expenses_enabled_state="$(sed -n '1p' "$rollback_root/expenses.state")"
previous_calculator_enabled_state="$(sed -n '1p' "$rollback_root/calculator.state")"
previous_folio_enabled_state="$(sed -n '1p' "$rollback_root/folio.state")"
previous_buttercheck_enabled_state="$(sed -n '1p' "$rollback_root/buttercheck.state")"
previous_label_enabled_state="$(sed -n '1p' "$rollback_root/label.state")"
assert_fapiaorule_retired
if sudo test -e "$nginx_site"; then
  sudo cp -p -- "$nginx_site" "$rollback_root/nginx.site"
  previous_nginx_present=1
fi

previous_stoka_container="$(sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" ps -q app)"
[[ -n "$previous_stoka_container" ]] || { echo 'Running Stoka app container was not found' >&2; exit 1; }
previous_stoka_image="$(sudo docker inspect --format '{{.Image}}' "$previous_stoka_container")"
[[ -n "$previous_stoka_image" ]] || { echo 'Running Stoka app image was not found' >&2; exit 1; }

sudo env RICHER_APP_IMAGE="$richer_stable_image" docker compose -p "$richer_project" \
  --env-file "$richer_env_file" \
  -f "$release_root/backend/apps/richer/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" \
  config --quiet
previous_richer_container="$(sudo env RICHER_APP_IMAGE="$richer_stable_image" docker compose -p "$richer_project" \
  --env-file "$richer_env_file" \
  -f "$release_root/backend/apps/richer/docker-compose.yml" \
  ps -q app)"
if [[ -n "$previous_richer_container" ]]; then
  previous_richer_running=1
  previous_richer_image="$(sudo docker inspect --format '{{.Image}}' "$previous_richer_container")"
  [[ -n "$previous_richer_image" ]] || { echo 'Running Richer app image was not found' >&2; exit 1; }
fi

# Database provisioning and logging changes have a separate lifecycle. Capture
# the exact existing containers, including stopped duplicates, before maintenance.
sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs" capture "$stoka_project" "$rollback_root/stoka.postgres.json"
sudo node "$release_root/trada/tooling/scripts/ops/container-runtime-proof.mjs" capture "$richer_project" "$rollback_root/richer.postgres.json"
postgres_runtime_captured=1

stoka_sanitized_env="$stoka_env_file.trada-sanitized-$release_id"
sudo install -m 600 /dev/null "$stoka_sanitized_env"
sudo awk '!/^STOKA_INITIAL_ADMIN_PASSWORD=/' "$stoka_env_file" | sudo tee "$stoka_sanitized_env" >/dev/null
sudo chown --reference="$stoka_env_file" "$stoka_sanitized_env"
sudo chmod 600 "$stoka_sanitized_env"
sudo cp -p -- "$stoka_env_file" "$rollback_root/stoka.env"
if sudo grep -q '^STOKA_INITIAL_ADMIN_PASSWORD=' "$stoka_env_file"; then stoka_env_had_legacy=1; fi

sudo systemctl is-active --quiet passauth
sudo systemctl is-active --quiet formdesk
sudo systemctl is-active --quiet seal
wait_for_http_status baseline-passauth http://127.0.0.1:5176/api/auth/me '200'
wait_for_http_status baseline-formdesk http://127.0.0.1:8791/api/bootstrap '401'
wait_for_http_status baseline-seal http://127.0.0.1:8792/api/bootstrap '401'
if sudo systemctl is-active --quiet expenses; then
  wait_for_expenses_health baseline-expenses http://127.0.0.1:8794/internal/platform/health
elif sudo test -e "$systemd_unit_dir/expenses.service"; then
  echo 'Existing Expenses unit is inactive; refusing deployment.' >&2
  exit 1
fi
if sudo systemctl is-active --quiet calculator; then
  wait_for_http_status baseline-calculator http://127.0.0.1:8796/api/bootstrap '401'
elif sudo test -e "$systemd_unit_dir/calculator.service"; then
  echo 'Existing Calculator unit is inactive; refusing deployment.' >&2
  exit 1
fi
if [[ "$folio_v2_cutover" == 1 ]]; then
  sudo systemctl is-active --quiet trada-folio && { echo 'Old Folio timer must remain stopped throughout v2 cutover.' >&2; exit 1; }
elif sudo systemctl is-active --quiet trada-folio; then
  wait_for_http_status baseline-folio http://127.0.0.1:8797/api/bootstrap '401'
elif [[ -n "$folio_read_model_recovery_expected" ]]; then
  # An exact journal and PID-zero preflight established the intentionally
  # stopped failed candidate. No other release gets this exception.
  :
elif sudo test -e "$systemd_unit_dir/trada-folio.service"; then
  echo 'Existing Folio unit is inactive; refusing deployment.' >&2
  exit 1
fi
if sudo systemctl is-active --quiet trada-buttercheck; then
  wait_for_http_status baseline-buttercheck http://127.0.0.1:8798/api/bootstrap '401'
elif sudo test -e "$systemd_unit_dir/trada-buttercheck.service"; then
  echo 'Existing ButterCheck unit is inactive; refusing deployment.' >&2
  exit 1
else
  echo 'ButterCheck is not installed yet; this full release will establish its first service and static baseline.'
fi
if sudo systemctl is-active --quiet trada-label; then
  wait_for_http_status baseline-label http://127.0.0.1:8799/api/bootstrap '401'
elif sudo test -e "$systemd_unit_dir/trada-label.service"; then
  echo 'Existing Label unit is inactive; refusing deployment.' >&2
  exit 1
else
  echo 'Label is not installed yet; this full release will establish its first service and static baseline.'
fi
wait_for_http_status baseline-stoka http://127.0.0.1:3000/api/health '200'
if [[ "$previous_richer_running" == 1 ]]; then
  wait_for_http_status baseline-richer http://127.0.0.1:8795/api/health '200'
fi

sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_sanitized_env" -f "$release_root/backend/apps/stoka/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" config --quiet
if [[ -n "$prebuilt_manifest_sha" ]]; then
  checkpoint prebuilt-stoka-image
  sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" \
    --bundle "$release_root/.trada-images" --source-root "$release_root" \
    --commit "$confirmed_release_head" --manifest-sha256 "$prebuilt_manifest_sha" \
    --load-app stoka --candidate-tag "$stoka_candidate_image" --journal "$prebuilt_audit_root/stoka-attempt.json" > "$prebuilt_audit_root/stoka-receipt.json"
  stoka_candidate_image_built=1
  checkpoint prebuilt-richer-image
  sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" \
    --bundle "$release_root/.trada-images" --source-root "$release_root" \
    --commit "$confirmed_release_head" --manifest-sha256 "$prebuilt_manifest_sha" \
    --load-app richer --candidate-tag "$richer_candidate_image" --journal "$prebuilt_audit_root/richer-attempt.json" > "$prebuilt_audit_root/richer-receipt.json"
  richer_candidate_image_built=1
  # Only new transport copies are removed. Import audit lives outside release
  # cleanup; preserve imported images, preexisting caches/backups/recovery points.
  rm -- "$release_root/.trada-images/stoka.image.tar.gz" "$release_root/.trada-images/richer.image.tar.gz"
else
checkpoint stoka-image
sudo docker build \
  --build-arg TRADA_RELEASE_COMMIT="$TRADA_RELEASE_COMMIT" \
  --label "org.opencontainers.image.revision=$confirmed_release_head" \
  --file "$release_root/backend/apps/stoka/Dockerfile" \
  --tag "$stoka_candidate_image" \
  "$release_root"
stoka_candidate_image_built=1
checkpoint richer-image
sudo docker build \
  --build-arg VITE_API_BASE_PATH=/trada/richer/api \
  --build-arg TRADA_RELEASE_COMMIT="$TRADA_RELEASE_COMMIT" \
  --label "org.opencontainers.image.revision=$confirmed_release_head" \
  --file "$release_root/backend/apps/richer/Dockerfile" \
  --tag "$richer_candidate_image" \
  "$release_root"
richer_candidate_image_built=1
fi
checkpoint schema-and-backup
stoka_release_mode="$(node "$release_root/trada/tooling/scripts/ops/stoka-retirement-release.mjs" mode   "$previous_active_release" "$release_root")"
[[ "$stoka_release_mode" == ordinary || "$stoka_release_mode" == controlled-retirement ]] || {
  echo "Unknown Stoka release mode: $stoka_release_mode" >&2
  exit 1
}
acquire_stoka_deploy_locks
run_with_stoka_lock_watchdog create_deployment_backups "$passauth_sqlite_path"
assert_stoka_deploy_locks_held

[[ "$expenses_storage_dir" == /* ]] || { echo "Expenses storage directory must be absolute: $expenses_storage_dir" >&2; exit 2; }
if ! sudo test -d "$expenses_data_dir"; then
  expenses_data_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$expenses_data_dir"
fi
sudo -u ubuntu test -w "$expenses_data_dir" || {
  echo "Expenses data directory must be writable by ubuntu: $expenses_data_dir" >&2
  exit 1
}
if ! sudo test -d "$expenses_storage_dir"; then
  expenses_storage_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$expenses_storage_dir"
fi
sudo -u ubuntu test -w "$expenses_storage_dir" || {
  echo "Expenses storage directory must be writable by ubuntu: $expenses_storage_dir" >&2
  exit 1
}

[[ "$calculator_data_dir" == /* ]] || { echo "Calculator data directory must be absolute: $calculator_data_dir" >&2; exit 2; }
if sudo test -L "$calculator_data_dir"; then
  echo "Calculator data directory must not be a symbolic link: $calculator_data_dir" >&2
  exit 1
fi
if ! sudo test -d "$calculator_data_dir"; then
  calculator_data_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$calculator_data_dir"
fi
sudo -u ubuntu test -w "$calculator_data_dir" || {
  echo "Calculator data directory must be writable by ubuntu: $calculator_data_dir" >&2
  exit 1
}

[[ "$buttercheck_data_dir" == /* ]] || { echo "Buttercheck data directory must be absolute: $buttercheck_data_dir" >&2; exit 2; }
if sudo test -L "$buttercheck_data_dir"; then
  echo "Buttercheck data directory must not be a symbolic link: $buttercheck_data_dir" >&2
  exit 1
fi
if ! sudo test -d "$buttercheck_data_dir"; then
  buttercheck_data_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$buttercheck_data_dir"
fi
sudo -u ubuntu test -w "$buttercheck_data_dir" || {
  echo "Buttercheck data directory must be writable by ubuntu: $buttercheck_data_dir" >&2
  exit 1
}

if [[ ! -e "$buttercheck_sqlite_path" ]]; then
  if sudo grep -q '^Environment="SQLITE_PATH=' "$systemd_unit_dir/trada-buttercheck.service" 2>/dev/null; then
    echo 'Buttercheck permissions database is missing; explicit recovery required.' >&2; exit 1
  fi
  sudo -u ubuntu node "$release_root/backend/apps/buttercheck/dist-server/server/initializePermissions.js" "$buttercheck_sqlite_path"
fi

[[ "$folio_data_dir" == /* ]] || { echo "Folio data directory must be absolute: $folio_data_dir" >&2; exit 2; }
if sudo test -L "$folio_data_dir"; then
  echo "Folio data directory must not be a symbolic link: $folio_data_dir" >&2
  exit 1
fi
if ! sudo test -d "$folio_data_dir"; then
  folio_data_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$folio_data_dir"
fi
sudo -u ubuntu test -w "$folio_data_dir" || {
  echo "Folio data directory must be writable by ubuntu: $folio_data_dir" >&2
  exit 1
}

[[ "$label_data_dir" == /* ]] || { echo "Label data directory must be absolute: $label_data_dir" >&2; exit 2; }
if sudo test -L "$label_data_dir"; then
  echo "Label data directory must not be a symbolic link: $label_data_dir" >&2
  exit 1
fi
if ! sudo test -d "$label_data_dir"; then
  label_data_dir_created=1
  sudo install -d -o ubuntu -g ubuntu -m 700 -- "$label_data_dir"
fi
sudo -u ubuntu test -w "$label_data_dir" || {
  echo "Label data directory must be writable by ubuntu: $label_data_dir" >&2
  exit 1
}

checkpoint preflight-complete
prepare_trada_maintenance

mutation_started=1
nginx_mutated=1
checkpoint mutation-started
if ! run_with_stoka_lock_watchdog activate_trada_maintenance "$nginx_site_bak"; then
  maintenance_activation_failed=1
  echo 'Trada maintenance gate activation failed; no application stack mutation was attempted.' >&2
  exit 1
fi
maintenance_active=1
checkpoint maintenance-active
run_with_stoka_lock_watchdog sudo systemctl stop formdesk
if sudo systemctl is-active --quiet formdesk; then
  echo 'FormDesk remained active after the quiesce stop.' >&2
  exit 1
fi
if [[ "$stoka_release_mode" == controlled-retirement ]]; then
  stoka_retirement_active=1
  retirement_node pending-create --journal "$stoka_retirement_pending"     --release-id "$release_id" --commit "$confirmed_release_head"     --previous-root "$previous_active_release" --candidate-root "$release_root"     --rollback-root "$rollback_root" --backup-root "$stoka_retirement_backup_root"
  assert_stoka_retirement_topology
  stoka_retirement_app_stopped=1
else
  stoka_app_stopped=1
fi
run_with_stoka_lock_watchdog sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project"     --env-file "$stoka_env_file" -f "$previous_active_release/backend/apps/stoka/docker-compose.yml" stop app
run_with_stoka_lock_watchdog assert_stoka_retirement_stopped_and_quiet
if [[ "$stoka_retirement_active" == 1 ]]; then
  retirement_node pending-update --journal "$stoka_retirement_pending" --phase stoka-stopped
fi
if [[ "$previous_richer_running" == 1 ]]; then
  richer_app_stopped=1
  run_with_stoka_lock_watchdog sudo env RICHER_APP_IMAGE="$previous_richer_image" docker compose -p "$richer_project" \
    --env-file "$richer_env_file" \
    -f "$release_root/backend/apps/richer/docker-compose.yml" \
    stop app
  if [[ -n "$(sudo env RICHER_APP_IMAGE="$previous_richer_image" docker compose -p "$richer_project" \
    --env-file "$richer_env_file" \
    -f "$release_root/backend/apps/richer/docker-compose.yml" \
    ps --status running -q app)" ]]; then
    echo 'Richer remained active after the quiesce stop.' >&2
    exit 1
  fi
fi
if [[ "$folio_v2_cutover" != 1 && "$(sed -n '2p' "$rollback_root/folio.state")" == active ]]; then
  run_with_stoka_lock_watchdog sudo systemctl stop trada-folio
fi
if sudo systemctl is-active --quiet trada-folio; then
  echo 'Folio remained active after its consumers were stopped.' >&2
  exit 1
fi
run_with_stoka_lock_watchdog sudo systemctl stop seal
if sudo systemctl is-active --quiet seal; then
  echo 'Seal remained active after the quiesce stop.' >&2
  exit 1
fi
if [[ "$(sed -n '2p' "$rollback_root/expenses.state")" == active ]]; then
  run_with_stoka_lock_watchdog sudo systemctl stop expenses
fi
if sudo systemctl is-active --quiet expenses; then
  echo 'Expenses remained active after the quiesce stop.' >&2
  exit 1
fi
run_with_stoka_lock_watchdog sudo systemctl stop passauth
if sudo systemctl is-active --quiet passauth; then
  echo 'PassAuth remained active after its consumers were stopped.' >&2
  exit 1
fi
checkpoint consumers-quiesced
if [[ "$stoka_retirement_active" == 1 ]]; then
  run_with_stoka_lock_watchdog create_stoka_retirement_backup
  retirement_node pending-update --journal "$stoka_retirement_pending" --phase backup-verified
fi
if [[ "$previous_richer_running" == 1 ]]; then
  run_with_stoka_lock_watchdog create_richer_deployment_backup
fi
checkpoint after-richer-backup
run_with_stoka_lock_watchdog create_quiesced_deployment_backup
assert_stoka_deploy_locks_held
checkpoint after-quiesced-backup
if [[ "$folio_read_model_requested" == 1 ]]; then folio_read_model_fenced=1; fi
run_with_stoka_lock_watchdog folio_read_model_prepare
swap_web_root "$passauth_web_root" "$passauth_stage" "$passauth_old" passauth_swapped
checkpoint after-passauth-swap
swap_web_root "$trada_selector_root" "$selector_stage" "$selector_old" selector_swapped
checkpoint after-selector-swap
swap_web_root "$formdesk_web_root" "$formdesk_stage" "$formdesk_old" formdesk_swapped
checkpoint after-formdesk-swap
swap_web_root "$seal_web_root" "$seal_stage" "$seal_old" seal_swapped
checkpoint after-seal-swap
swap_web_root "$expenses_web_root" "$expenses_stage" "$expenses_old" expenses_swapped
checkpoint after-expenses-swap
swap_web_root "$richer_web_root" "$richer_stage" "$richer_old" richer_swapped
checkpoint after-richer-swap
swap_web_root "$calculator_web_root" "$calculator_stage" "$calculator_old" calculator_swapped
checkpoint after-calculator-swap
swap_web_root "$folio_web_root" "$folio_stage" "$folio_old" folio_swapped
checkpoint after-folio-swap
swap_web_root "$buttercheck_web_root" "$buttercheck_stage" "$buttercheck_old" buttercheck_swapped
checkpoint after-buttercheck-swap
swap_web_root "$label_web_root" "$label_stage" "$label_old" label_swapped
checkpoint after-label-swap
checkpoint before-stoka-static-swap
swap_web_root "$stoka_web_root" "$stoka_stage" "$stoka_old" stoka_swapped
checkpoint after-stoka-static-swap

for service in passauth formdesk seal expenses calculator folio buttercheck label; do
  unit="$service"; [[ "$service" != folio ]] || unit=trada-folio
  [[ "$service" != buttercheck ]] || unit=trada-buttercheck
  [[ "$service" != label ]] || unit=trada-label
  live="$systemd_unit_dir/$unit.service"
  stage_variable="${service}_unit_stage"
  old="$systemd_unit_dir/.$unit.service.trada-old-$release_id"
  live_present_variable="${service}_unit_live_present"
  if sudo test -e "$live"; then
    printf -v "$live_present_variable" '%s' 1
  else
    printf -v "$live_present_variable" '%s' 0
  fi
  flag="${service}_unit_swapped"
  printf -v "$flag" '%s' 1
  if [[ "${!live_present_variable}" == 1 ]]; then sudo mv -- "$live" "$old"; fi
  sudo mv -- "${!stage_variable}" "$live"
  checkpoint "after-$service-unit-swap"
done

remove_legacy_stoka_initial_admin_password() {
  stoka_env_mutated=1
  sudo mv -f -- "$stoka_sanitized_env" "$stoka_env_file"
  stoka_sanitized_env=""
}
remove_legacy_stoka_initial_admin_password

run_with_stoka_lock_watchdog sudo systemctl daemon-reload
run_with_stoka_lock_watchdog sudo systemctl enable seal >/dev/null
run_with_stoka_lock_watchdog sudo systemctl enable expenses >/dev/null
run_with_stoka_lock_watchdog sudo systemctl enable calculator >/dev/null
run_with_stoka_lock_watchdog sudo systemctl enable trada-folio >/dev/null
run_with_stoka_lock_watchdog sudo systemctl enable trada-buttercheck >/dev/null
run_with_stoka_lock_watchdog sudo systemctl enable trada-label >/dev/null
run_with_stoka_lock_watchdog sudo systemctl restart passauth
run_with_stoka_lock_watchdog wait_for_systemd passauth
run_with_stoka_lock_watchdog wait_for_http_status passauth http://127.0.0.1:5176/api/auth/me '200'
run_with_stoka_lock_watchdog sudo systemctl restart formdesk seal expenses calculator trada-buttercheck trada-label
run_with_stoka_lock_watchdog wait_for_systemd formdesk
run_with_stoka_lock_watchdog wait_for_systemd seal
run_with_stoka_lock_watchdog wait_for_systemd expenses
run_with_stoka_lock_watchdog wait_for_systemd calculator
run_with_stoka_lock_watchdog wait_for_systemd trada-buttercheck
run_with_stoka_lock_watchdog wait_for_systemd trada-label
run_with_stoka_lock_watchdog wait_for_http_status formdesk http://127.0.0.1:8791/api/bootstrap '401'
run_with_stoka_lock_watchdog wait_for_http_status seal http://127.0.0.1:8792/api/bootstrap '401'
run_with_stoka_lock_watchdog wait_for_expenses_health expenses http://127.0.0.1:8794/internal/platform/health
run_with_stoka_lock_watchdog wait_for_http_status calculator http://127.0.0.1:8796/api/bootstrap '401'
run_with_stoka_lock_watchdog wait_for_http_status buttercheck http://127.0.0.1:8798/api/bootstrap '401'
run_with_stoka_lock_watchdog wait_for_http_status label http://127.0.0.1:8799/api/bootstrap '401'
run_with_stoka_lock_watchdog wait_for_http_status label-health http://127.0.0.1:8799/api/health '200'
if sudo systemctl is-active --quiet fapiaorule; then
  echo 'Retired Fapiao service became active during deployment.' >&2
  exit 1
fi
echo 'Deploy risk: FormDesk login smoke test required after Secure cookie cutover behind Nginx TLS.'
assert_stoka_deploy_locks_held

if [[ "$previous_richer_running" == 1 ]]; then
  richer_rollback_tag_created=1
  run_with_stoka_lock_watchdog sudo docker image tag "$previous_richer_image" "$richer_rollback_image"
fi
richer_stable_tag_mutated=1
if [[ -n "$prebuilt_manifest_sha" ]]; then
  run_with_stoka_lock_watchdog sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" \
    --bundle "$release_root/.trada-images" --source-root "$release_root" \
    --commit "$confirmed_release_head" --manifest-sha256 "$prebuilt_manifest_sha" \
    --verify-app richer --candidate-tag "$richer_candidate_image" --receipt "$prebuilt_audit_root/richer-receipt.json"
fi
run_with_stoka_lock_watchdog sudo docker image tag "$richer_candidate_image" "$richer_stable_image"
run_with_stoka_lock_watchdog verify_postgres_runtime
richer_container_switch_attempted=1
run_with_stoka_lock_watchdog sudo env RICHER_APP_IMAGE="$richer_stable_image" docker compose -p "$richer_project" \
  --env-file "$richer_env_file" \
  -f "$release_root/backend/apps/richer/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" \
  up -d --no-deps --no-build app
run_with_stoka_lock_watchdog wait_for_http_status richer http://127.0.0.1:8795/api/health '200'
run_with_stoka_lock_watchdog verify_postgres_runtime
assert_stoka_deploy_locks_held

run_with_stoka_lock_watchdog sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$release_root/backend/apps/stoka/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" config --quiet
stoka_rollback_tag_created=1
run_with_stoka_lock_watchdog sudo docker image tag "$previous_stoka_image" "$stoka_rollback_image"
stoka_stable_tag_mutated=1
if [[ -n "$prebuilt_manifest_sha" ]]; then
  run_with_stoka_lock_watchdog sudo python3 "$release_root/trada/tooling/scripts/ops/prebuilt-container-bundle.py" \
    --bundle "$release_root/.trada-images" --source-root "$release_root" \
    --commit "$confirmed_release_head" --manifest-sha256 "$prebuilt_manifest_sha" \
    --verify-app stoka --candidate-tag "$stoka_candidate_image" --receipt "$prebuilt_audit_root/stoka-receipt.json"
fi
run_with_stoka_lock_watchdog sudo docker image tag "$stoka_candidate_image" "$stoka_stable_image"
if [[ "$stoka_retirement_active" == 1 ]]; then
  retirement_node pending-update --journal "$stoka_retirement_pending" --phase migration-started
  stoka_retirement_migration_started=1
fi
run_with_stoka_lock_watchdog verify_postgres_runtime
stoka_container_switch_attempted=1
run_with_stoka_lock_watchdog sudo env STOKA_STATIC_PARENT="$stoka_static_parent" docker compose -p "$stoka_project" --env-file "$stoka_env_file" -f "$release_root/backend/apps/stoka/docker-compose.yml" -f "$release_root/docs/ops/postgres-logging.override.yml" up -d --no-deps --no-build app
run_with_stoka_lock_watchdog wait_for_http_status stoka http://127.0.0.1:3000/api/health '200'
run_with_stoka_lock_watchdog verify_postgres_runtime
assert_stoka_deploy_locks_held
checkpoint consumers-healthy
folio_read_model_allow_projections
run_with_stoka_lock_watchdog folio_primary_initialize
run_with_stoka_lock_watchdog sudo systemctl restart trada-folio
run_with_stoka_lock_watchdog wait_for_systemd trada-folio
run_with_stoka_lock_watchdog wait_for_http_status folio http://127.0.0.1:8797/api/bootstrap '401'
checkpoint folio-started
run_with_stoka_lock_watchdog folio_read_model_verify_ready
run_with_stoka_lock_watchdog record_full_backend_baseline
if [[ "$stoka_retirement_active" == 1 ]]; then
  retirement_node pending-update --journal "$stoka_retirement_pending" --phase candidate-healthy
  checkpoint stoka-retirement-candidate-healthy
  stoka_retirement_traffic_may_open=1
  retirement_node pending-update --journal "$stoka_retirement_pending" --phase traffic-may-open
  checkpoint stoka-retirement-traffic-may-open
fi
# Delegation contract: bash trada/tooling/scripts/ops/install-nginx-config.sh
if [[ "$folio_v2_cutover" == 1 ]]; then
  node "$release_root/trada/tooling/scripts/ops/create-app-maintenance-nginx.mjs" \
    "$release_root/docs/ops/nginx-trada-dual-app.conf" "$folio_v2_release_gate" folio formdesk stoka richer
  run_with_stoka_lock_watchdog bash "$release_root/trada/tooling/scripts/ops/install-nginx-config.sh" \
    "$folio_v2_release_gate" "$nginx_site" "$maintenance_live_backup" --allow-managed-location-additions
  maintenance_active=1
  checkpoint folio-v2-maintenance-retained
else
  maintenance_active=0
  run_with_stoka_lock_watchdog install_final_nginx
  checkpoint maintenance-released
fi
run_with_stoka_lock_watchdog wait_for_http_status fapiao-retired-edge https://127.0.0.1/trada/fapiao/ '404' insecure
run_with_stoka_lock_watchdog wait_for_http_status fapiaorule-retired-edge https://127.0.0.1/trada/fapiaorule/ '404' insecure
run_with_stoka_lock_watchdog wait_for_http_status trada-selector https://127.0.0.1/trada/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status passauth-edge https://127.0.0.1/trada/passauth/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status formdesk-edge https://127.0.0.1/trada/formdesk/ "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)" insecure
run_with_stoka_lock_watchdog wait_for_http_status stoka-edge https://127.0.0.1/trada/stoka/ "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)" insecure
run_with_stoka_lock_watchdog wait_for_http_status seal-edge https://127.0.0.1/trada/seal/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status expenses-edge https://127.0.0.1/trada/expenses/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status richer-edge https://127.0.0.1/trada/richer/ "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)" insecure
run_with_stoka_lock_watchdog wait_for_http_status calculator-edge https://127.0.0.1/trada/calculator/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status calculator-api-edge https://127.0.0.1/trada/calculator/api/bootstrap '401' insecure
run_with_stoka_lock_watchdog wait_for_http_status folio-edge https://127.0.0.1/trada/folio/ "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)" insecure
run_with_stoka_lock_watchdog wait_for_http_status folio-api-edge https://127.0.0.1/trada/folio/api/bootstrap "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 401)" insecure
run_with_stoka_lock_watchdog wait_for_http_status buttercheck-edge https://127.0.0.1/trada/buttercheck/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status buttercheck-api-edge https://127.0.0.1/trada/buttercheck/api/bootstrap '401' insecure
run_with_stoka_lock_watchdog wait_for_http_status label-edge https://127.0.0.1/trada/label/ '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status label-api-edge https://127.0.0.1/trada/label/api/bootstrap '401' insecure
run_with_stoka_lock_watchdog wait_for_http_status label-health-edge https://127.0.0.1/trada/label/api/health '200' insecure
run_with_stoka_lock_watchdog wait_for_http_status label-internal-edge https://127.0.0.1/trada/label/internal/ '404' insecure
run_with_stoka_lock_watchdog wait_for_http_status public-trada-selector "$public_origin/trada/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-passauth "$public_origin/trada/passauth/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-formdesk "$public_origin/trada/formdesk/" "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)"
run_with_stoka_lock_watchdog wait_for_http_status public-stoka "$public_origin/trada/stoka/" "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)"
run_with_stoka_lock_watchdog wait_for_http_status public-seal "$public_origin/trada/seal/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-expenses "$public_origin/trada/expenses/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-richer "$public_origin/trada/richer/" "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)"
run_with_stoka_lock_watchdog wait_for_http_status public-calculator "$public_origin/trada/calculator/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-calculator-api "$public_origin/trada/calculator/api/bootstrap" '401'
run_with_stoka_lock_watchdog wait_for_http_status public-folio "$public_origin/trada/folio/" "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 200)"
run_with_stoka_lock_watchdog wait_for_http_status public-folio-api "$public_origin/trada/folio/api/bootstrap" "$([[ "$folio_v2_cutover" == 1 ]] && echo 503 || echo 401)"
run_with_stoka_lock_watchdog wait_for_http_status public-buttercheck "$public_origin/trada/buttercheck/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-buttercheck-api "$public_origin/trada/buttercheck/api/bootstrap" '401'
run_with_stoka_lock_watchdog wait_for_http_status public-label "$public_origin/trada/label/" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-label-api "$public_origin/trada/label/api/bootstrap" '401'
run_with_stoka_lock_watchdog wait_for_http_status public-label-health "$public_origin/trada/label/api/health" '200'
run_with_stoka_lock_watchdog wait_for_http_status public-label-internal "$public_origin/trada/label/internal/" '404'
run_with_stoka_lock_watchdog wait_for_http_status public-fapiao-retired "$public_origin/trada/fapiao/" '404'
run_with_stoka_lock_watchdog wait_for_http_status public-fapiaorule-retired "$public_origin/trada/fapiaorule/" '404'
assert_stoka_deploy_locks_held
checkpoint late-health
run_with_stoka_lock_watchdog node "$release_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" backend-verify "$release_root/.trada-backends.json" "$deploy_root"

commit_current_release() {
  local stage="$deploy_root/.current.trada-stage-$release_id"
  ln -s -- "$release_root" "$stage"
  mv -Tf -- "$stage" "$current_release_link"
}
commit_current_release
if [[ "$folio_v2_cutover" == 1 ]]; then
  sudo node "$release_root/trada/tooling/scripts/ops/folio-catalog-v2-release.mjs" mark-deployed \
    "$deploy_root" "$confirmed_release_head" "$nginx_site" \
    "$release_root/docs/ops/nginx-trada-dual-app.conf" "$release_root"
fi
deployment_committed=1
if [[ "$stoka_retirement_active" == 1 ]]; then
  retirement_node pending-resolve --journal "$stoka_retirement_pending" --archive "$stoka_retirement_backup_root/release-journal.json" --phase committed
fi
# A complete release replaces every frontend. Reset even a malformed optional
# overlay, so it cannot keep forcing subsequent small changes onto the full path.
rm -f -- "$deploy_root/frontend-source.json" "$deploy_root/tooling-source.json" "$deploy_root/tooling-source.previous.json"
if ! release_stoka_deploy_locks; then
  echo 'Production release is committed and healthy, but Stoka deployment-lock cleanup needs operator attention; rollback was not attempted.' >&2
  exit 1
fi
if [[ "$folio_v2_cutover" == 1 ]]; then
  echo "Folio v2 candidate committed under maintenance; keep recovery evidence at $rollback_root until explicit completion."
elif [[ "$folio_read_model_requested" == 1 ]]; then
  if ! folio_read_model_cleanup_releases; then
    echo 'Release committed; bounded source cleanup needs attention. Fence and recovery evidence remain intact.' >&2
    exit 1
  fi
  echo "Read-model release committed; obsolete committed sources retired; durable fence and recovery evidence retained."
elif ! cleanup_success_artifacts; then
  echo 'Release committed, but bounded rollback artifact cleanup needs operator attention.' >&2
  exit 1
fi
if ! release_identity_lifecycle_lock; then
  echo 'Release committed, but Feishu identity lifecycle lock cleanup needs operator attention.' >&2
  exit 1
fi
printf 'TRADA_DEPLOY_RESULT full - %s\n' "$confirmed_release_head"
if [[ "$folio_v2_cutover" == 1 ]]; then
  printf 'TRADA_FOLIO_V2_MAINTENANCE_PENDING %s\n' "$confirmed_release_head"
fi
echo "Production release committed: $release_id"
