import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

const rootPackage = JSON.parse(await readFile(new URL('../../../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

const platformPackage = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

describe('PassAuth package metadata', () => {
  it('declares a Node version with node:sqlite support at root and platform package levels', () => {
    expect(rootPackage.engines?.node).toBe('>=22.5.0')
    expect(platformPackage.engines?.node).toBe('>=22.5.0')
  })

  it('keeps root test from running platform Vitest twice while preserving platform and ops static checks', () => {
    expect(rootPackage.scripts?.test).toBe(
      'npm --workspace ./apps/formdesk run test:run && npm --workspace ./apps/stoka run test:run && npm run test:platform',
    )
    expect(rootPackage.scripts?.['test:platform']).toBe(
      'node apps/platform/static/index.test.mjs && node docs/ops/nginx-trada-dual-app.test.mjs && node docs/ops/stoka-compose-topology.test.mjs && node --test scripts/ops/check-compat-retirement-gates.test.mjs scripts/ops/delete-auth-user.test.mjs && npm --workspace ./apps/platform run test:run',
    )
    expect(platformPackage.scripts?.['test:run']).toBe('vitest run --fileParallelism=false')
  })
})
