#!/usr/bin/env node
// Compatibility entry; implementation lives in trada/tooling.
export * from '../../trada/tooling/scripts/ops/verify-forward-compatible-schema.mjs'
import { forwardCli } from '../../trada/tooling/scripts/compat-cli.mjs'
await forwardCli(import.meta.url, new URL('../../trada/tooling/scripts/ops/verify-forward-compatible-schema.mjs', import.meta.url))
