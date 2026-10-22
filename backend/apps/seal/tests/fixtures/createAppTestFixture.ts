import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../../server/createApp.js'
import { createRepository, type Repository } from '../../server/repository.js'
import { createTestServerRegistry } from '../../server/testServer.js'

export function createSealApiFixture() {
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
    'base64',
  )

  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository = null as unknown as Repository

  async function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  async function setup() {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-api-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-user-1', {
      username: 'operator',
      displayName: 'Operator',
    })
  }

  async function cleanup() {
    await testServers.closeAll()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  }

  return {
    get runtimeDir() { return runtimeDir },
    get repository() { return repository },
    pngBytes,
    createTestApp,
    setup,
    cleanup,
  }
}
