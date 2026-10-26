import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

const rootPackage = JSON.parse(await readFile(new URL('../../../../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

const platformPackage = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

describe('PassAuth package metadata', () => {
  it('declares a Node version with node:sqlite support at root and platform package levels', () => {
    expect(rootPackage.engines?.node).toBe('>=22.16.0')
    expect(platformPackage.engines?.node).toBe('>=22.16.0')
  })

  it('keeps root test scripts aligned with the split frontend/backend workspaces', () => {
    expect(rootPackage.scripts?.test).toBe(
      'npm run check:file-size && npm run verify:architecture && npm run test:web:prepared && npm run test:api:prepared && npm run test:ops:prepared',
    )
    expect(rootPackage.scripts?.['test:ops']).toBe('npm run test:ops:core && npm run test:packages')
    expect(rootPackage.scripts?.['test:platform']).toBe(
      'node frontend/apps/platform/static/index.test.mjs && node docs/ops/nginx-trada-dual-app.test.mjs && node docs/ops/stoka-compose-topology.test.mjs && node --test docs/ops/stoka-static-bindmount.test.mjs && node --test --test-concurrency=1 trada/tooling/scripts/ops/check-compat-retirement-gates.test.mjs && npm run test:delete-auth && npm --workspace ./backend/apps/platform run test:run && npm --workspace ./frontend/apps/platform run test:run',
    )
    expect(platformPackage.scripts?.['test:run']).toBe('vitest run --fileParallelism=false')
  })
})
