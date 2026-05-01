import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const packageJson = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

describe('package scripts', () => {
  it('starts the production server from compiled JavaScript', () => {
    expect(packageJson.scripts['build:server']).toBe('tsc -p tsconfig.server.json')
    expect(packageJson.scripts['start:server']).toBe('node dist-server/server/index.js')
  })

  it('runs tests without file parallelism for process-level server fixtures', () => {
    expect(packageJson.scripts['test:run']).toContain('--fileParallelism=false')
  })
})
