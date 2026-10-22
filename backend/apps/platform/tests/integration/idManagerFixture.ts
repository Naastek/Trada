import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'

export function createIdManagerFixture() {
  let tempDir = ''
  let repository = null as unknown as PlatformRepository
  const servers = createTestServerRegistry()

  async function createTestApp(...args: Parameters<typeof createApp>) {
    return servers.listen(createApp(...args))
  }

  async function createTestRepository() {
    tempDir = await mkdtemp(join(tmpdir(), 'platform-id-manager-'))
    repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
  }

  async function createAccount(
    username: string,
    options: { password?: string; status?: 'active' | 'disabled'; isPlatformAdmin?: boolean; displayName?: string } = {},
  ) {
    return repository.createAccount({
      username,
      displayName: options.displayName,
      passwordHash: hashPassword(options.password ?? 'correct-password'),
      status: options.status ?? 'active',
      isPlatformAdmin: options.isPlatformAdmin ?? false,
    })
  }

  async function login(agent: request.Agent, username: string, password = 'correct-password') {
    await agent.post('/api/auth/login').send({ username, password }).expect(200)
  }

  function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>((resolvePromise) => {
      resolve = resolvePromise
    })
    return { promise, resolve }
  }

  return {
    get repository() { return repository },
    get tempDir() { return tempDir },
    createTestApp,
    createAccount,
    login,
    deferred,
    async setup() { await createTestRepository() },
    async cleanup() {
      await servers.closeAll()
      repository.close()
      await rm(tempDir, { recursive: true, force: true })
    },
  }
}
