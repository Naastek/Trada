#!/usr/bin/env node
// Compatibility entry; implementation lives in trada/tooling.
import { forwardCli } from '../../trada/tooling/scripts/compat-cli.mjs'
await forwardCli(import.meta.url, new URL('../../trada/tooling/scripts/ops/run-delete-auth-user-tests.mjs', import.meta.url))
