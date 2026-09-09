#!/usr/bin/env bash
# Compatibility entry; no deployment or environment policy lives here.
exec bash "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/../../trada/tooling/scripts/ops/deploy-production-remote.sh" "$@"
