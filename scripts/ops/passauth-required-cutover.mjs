#!/usr/bin/env node
// Compatibility entry; implementation lives in trada/tooling.
export * from '../../trada/tooling/scripts/ops/passauth-required-cutover.mjs'
import { forwardCli } from '../../trada/tooling/scripts/compat-cli.mjs'
await forwardCli(import.meta.url, new URL('../../trada/tooling/scripts/ops/passauth-required-cutover.mjs', import.meta.url))
