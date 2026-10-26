import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const packageJson = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

describe('package scripts', () => {
  it('starts the production server from compiled JavaScript', () => {
    expect(packageJson.scripts.build).toContain('npm run build:workspace')
    expect(packageJson.scripts['build:workspace']).toBe('tsc -p tsconfig.json')
    expect(packageJson.scripts.start).toBe('node dist-server/server/index.js')
  })

  it('runs tests without file parallelism for process-level server fixtures', () => {
    expect(packageJson.scripts['test:run']).toBe('npm --prefix ../../../packages/formdesk-domain run build && npm run test:prepared')
    expect(packageJson.scripts['test:prepared']).toBe('vitest run --fileParallelism=false')
  })
})
