// @vitest-environment node
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  scripts?: Record<string, string>
}

describe('Stoka package metadata', () => {
  it('starts the production server and database boot steps from compiled JavaScript', () => {
    expect(packageJson.scripts?.build).toBe('npm --prefix ../../../trada/foundation/contracts run build && npm --prefix ../../../trada/foundation/shared run build && npm --prefix ../../../trada/foundation/backend-kit run build && npm --prefix ../../../packages/trada-core-db run build && npm run build:workspace')
    expect(packageJson.scripts?.['build:workspace']).toBe('tsc -p tsconfig.json')
    expect(packageJson.scripts?.start).toBe('node dist-server/server/index.js')
    expect(packageJson.scripts?.['db:migrate:server']).toBe('node dist-server/server/db/migrate.js')
    expect(packageJson.scripts?.['db:seed:server']).toBe('node dist-server/server/db/seed.js')
  })

  it('keeps tsx out of the production dependency graph', () => {
    expect(packageJson.dependencies).not.toHaveProperty('tsx')
    expect(packageJson.devDependencies?.tsx).toBeDefined()
  })
})
