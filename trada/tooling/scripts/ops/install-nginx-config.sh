#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: install-nginx-config.sh <candidate> <live-site> <backup> [--allow-managed-location-additions | --restore-verified-sha256 <sha256:hex>]" >&2
  exit 2
}

if [[ "$#" -lt 3 || "$#" -gt 5 ]]; then
  usage
fi

candidate="$1"
live_site="$2"
backup="$3"
allow_managed_location_additions=""
restore_verified_sha256=""

if [[ "$#" -eq 4 ]]; then
  if [[ "$4" == "--allow-managed-location-additions" ]]; then
    allow_managed_location_additions="$4"
  else
    usage
  fi
elif [[ "$#" -eq 5 ]]; then
  if [[ "$4" == "--restore-verified-sha256" && "$5" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    restore_verified_sha256="$5"
  else
    usage
  fi
fi
live_dir="$(dirname -- "$live_site")"
live_base="$(basename -- "$live_site")"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
had_live_site=0
candidate_stage=""
restore_stage=""
live_snapshot=""

cleanup_stages() {
  if [[ -n "$candidate_stage" ]]; then
    sudo rm -f -- "$candidate_stage" >/dev/null 2>&1 || true
  fi
  if [[ -n "$restore_stage" ]]; then
    sudo rm -f -- "$restore_stage" >/dev/null 2>&1 || true
  fi
  if [[ -n "$live_snapshot" ]]; then
    rm -f -- "$live_snapshot" >/dev/null 2>&1 || true
  fi
}
trap cleanup_stages EXIT

require_verified_restore_digest() {
  if [[ -z "$restore_verified_sha256" ]]; then
    return 0
  fi
  local actual_sha256
  if ! actual_sha256="$(node -e 'const fs=require("node:fs"),crypto=require("node:crypto");process.stdout.write("sha256:"+crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$candidate")"; then
    echo "Nginx restore target digest calculation failed for $candidate" >&2
    return 1
  fi
  if [[ "$actual_sha256" != "$restore_verified_sha256" ]]; then
    echo "Nginx restore target digest mismatch: expected $restore_verified_sha256, got $actual_sha256" >&2
    return 1
  fi
}

require_preserved_non_trada_locations() {
  local verifier_args=()
  if ! live_snapshot="$(mktemp "${TMPDIR:-/tmp}/trada-live-config.XXXXXX")"; then
    echo "Nginx live config comparison staging failed" >&2
    return 1
  fi
  if ! sudo cat -- "$live_site" > "$live_snapshot"; then
    echo "Nginx live config comparison read failed for $live_site" >&2
    return 1
  fi
  if [[ -n "$restore_verified_sha256" ]]; then
    # Restoring a digest-verified archive from this deploy reverses the forward cutover:
    # verify that live_snapshot was a valid forward transition from the archived target,
    # preserving all non-Trada blocks and (when restoring a maintenance gate) exact 503 policy.
    if grep -q 'TRADA_MAINTENANCE_UNIVERSAL_GATE' "$candidate"; then
      verifier_args+=(--allow-live-maintenance-gate)
    fi
    if grep -q 'TRADA_MAINTENANCE_UNIVERSAL_GATE' "$live_snapshot"; then
      verifier_args+=(--allow-maintenance-gate)
    fi
    verifier_args+=(--allow-managed-location-additions)
    node "$script_dir/verify-preserved-nginx-locations.mjs" \
      "$candidate" "$live_snapshot" "${verifier_args[@]}"
    return $?
  fi
  if grep -q 'TRADA_MAINTENANCE_UNIVERSAL_GATE' "$candidate"; then
    verifier_args+=(--allow-maintenance-gate)
  fi
  if grep -q 'TRADA_MAINTENANCE_UNIVERSAL_GATE' "$live_snapshot"; then
    verifier_args+=(--allow-live-maintenance-gate)
  fi
  if [[ "$allow_managed_location_additions" == "--allow-managed-location-additions" ]]; then
    verifier_args+=(--allow-managed-location-additions)
  fi
  if ((${#verifier_args[@]} > 0)); then
    node "$script_dir/verify-preserved-nginx-locations.mjs" \
      "$live_snapshot" "$candidate" "${verifier_args[@]}"
  else
    node "$script_dir/verify-preserved-nginx-locations.mjs" \
      "$live_snapshot" "$candidate"
  fi
}

restore_previous_live_site() {
  if [[ "$had_live_site" == "1" ]]; then
    if ! restore_stage="$(sudo mktemp "$live_dir/.${live_base}.trada-restore.XXXXXX")"; then
      echo "Nginx live-config restore staging failed for $live_site" >&2
      return 1
    fi
    if ! sudo cp -f -- "$backup" "$restore_stage"; then
      echo "Nginx live-config restore failed for $live_site" >&2
      return 1
    fi
    if ! sudo mv -f -- "$restore_stage" "$live_site"; then
      echo "Nginx live-config atomic restore failed for $live_site" >&2
      return 1
    fi
    restore_stage=""
    return 0
  fi

  if ! sudo rm -f -- "$live_site"; then
    echo "Nginx failed-candidate cleanup failed for $live_site" >&2
    return 1
  fi
}

require_verified_restore_digest || exit 1

if sudo test -e "$live_site"; then
  if ! sudo cp -f -- "$live_site" "$backup"; then
    echo "Nginx live-config backup failed; refusing to overwrite $live_site" >&2
    exit 1
  fi
  had_live_site=1
  require_preserved_non_trada_locations || exit 1
elif ! sudo test ! -e "$live_site"; then
  echo "Nginx live-config existence check failed for $live_site" >&2
  exit 1
fi

if ! candidate_stage="$(sudo mktemp "$live_dir/.${live_base}.trada-candidate.XXXXXX")"; then
  echo "Nginx candidate staging failed for $live_site" >&2
  exit 1
fi

if ! sudo cp -f -- "$candidate" "$candidate_stage"; then
  echo "Nginx candidate copy to same-directory staging failed for $live_site" >&2
  exit 1
fi

if ! sudo mv -f -- "$candidate_stage" "$live_site"; then
  echo "Nginx candidate atomic install failed for $live_site" >&2
  exit 1
fi
candidate_stage=""

if ! sudo nginx -t; then
  echo "Nginx config test failed; restoring the previous live config" >&2
  restore_previous_live_site || exit 1
  if ! sudo nginx -t; then
    echo "Nginx restored live config failed validation for $live_site" >&2
  fi
  exit 1
fi

if ! sudo systemctl reload nginx; then
  echo "Nginx reload failed; restoring and reloading the previous live config" >&2
  restore_previous_live_site || exit 1
  if ! sudo nginx -t; then
    echo "Nginx restored live config failed validation for $live_site" >&2
    exit 1
  fi
  if ! sudo systemctl reload nginx; then
    echo "Nginx restored live config reload failed for $live_site" >&2
    exit 1
  fi
  exit 1
fi
