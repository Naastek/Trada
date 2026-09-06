// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createHttpModuleAdminClient } from '../../server/moduleAdminClient'
import { createTestServerRegistry } from '../fixtures/testServer'

let tempDir = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()

function createAccount(username: string, isPlatformAdmin = false) {
  return repository.createAccount({
    username,
    passwordHash: hashPassword('correct-password'),
    isPlatformAdmin,
  })
}

async function login(agent: request.Agent, username: string) {
  await agent.post('/api/auth/login').send({ username, password: 'correct-password' }).expect(200)
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-seal-status-bridge-'))
  repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await testServerRegistry.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth Seal status bridge', () => {
  it('treats a platform admin as active without rewriting an inactive Seal profile', async () => {
    createAccount('admin', true)
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'seal', true)
    let storedStatus: 'active' | 'inactive' = 'inactive'
    const statusMutations: unknown[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: {
        getSealProfile: async (authUserId: string) => ({
          authUserId,
          username: 'operator',
          displayName: 'Operator',
          role: 'operator',
          status: storedStatus,
          createdAt: '2026-09-06T00:00:00.000Z',
          updatedAt: '2026-09-06T00:00:00.000Z',
        }),
        setSealStatus: async (_authUserId: string, input: unknown) => {
          statusMutations.push(input)
          storedStatus = 'active'
          throw new Error('module access status must not mutate the Seal profile')
        },
      } as never,
    }))
    const admin = request.agent(app)
    await login(admin, 'admin')

    const ordinaryStatus = await admin
      .get(`/api/passauth/accounts/${target.id}/module-access-status`)
      .expect(200)
    expect(ordinaryStatus.body.seal).toEqual({
      moduleKey: 'seal',
      grantEnabled: true,
      profileLinked: true,
      localStatus: 'inactive',
      canOpen: false,
      blockingReason: 'Seal 本地状态停用，模块仍不可进入',
    })

    repository.setAccountProfile(target.id, {
      displayName: target.displayName,
      isPlatformAdmin: true,
    })
    const promotedStatus = await admin
      .get(`/api/passauth/accounts/${target.id}/module-access-status`)
      .expect(200)
    expect(promotedStatus.body.seal).toEqual({
      moduleKey: 'seal',
      grantEnabled: true,
      profileLinked: true,
      localStatus: 'active',
      canOpen: true,
      blockingReason: null,
    })

    repository.setAccountProfile(target.id, {
      displayName: target.displayName,
      isPlatformAdmin: false,
    })
    const demotedStatus = await admin
      .get(`/api/passauth/accounts/${target.id}/module-access-status`)
      .expect(200)
    expect(demotedStatus.body.seal).toEqual(ordinaryStatus.body.seal)
    expect(repository.getModuleGrant(target.id, 'seal').enabled).toBe(true)
    expect(storedStatus).toBe('inactive')
    expect(statusMutations).toEqual([])
  })

  it('forwards an exact status update with actor context after username confirmation', async () => {
    const actor = createAccount('admin', true)
    const target = createAccount('operator')
    const calls: unknown[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: {
        setSealStatus: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input })
          return {
            profile: {
              authUserId,
              username: 'operator',
              displayName: 'Operator',
              role: 'operator',
              status: 'inactive',
              createdAt: '2026-09-06T00:00:00.000Z',
              updatedAt: '2026-09-06T00:00:01.000Z',
            },
          }
        },
      } as never,
    }))
    const admin = request.agent(app)
    await login(admin, 'admin')

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/business-permissions/seal/status`)
      .send({ status: 'inactive', confirmation: 'operator' })
      .expect(200)

    expect(response.body.profile).toEqual(expect.objectContaining({
      authUserId: target.id,
      status: 'inactive',
    }))
    expect(calls).toEqual([{
      authUserId: target.id,
      input: {
        actorAuthUserId: actor.id,
        actorUsername: 'admin',
        actorDisplayName: 'admin',
        targetIsPlatformAdmin: false,
        status: 'inactive',
      },
    }])
  })

  it('rejects missing confirmation, invalid status, ordinary actors, and platform-admin targets', async () => {
    createAccount('admin', true)
    createAccount('operator')
    const target = createAccount('target')
    const targetAdmin = createAccount('target-admin', true)
    const calls: unknown[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: {
        setSealStatus: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input })
          throw new Error('unexpected Seal status mutation')
        },
      } as never,
    }))
    const admin = request.agent(app)
    const operator = request.agent(app)
    await login(admin, 'admin')
    await login(operator, 'operator')

    await admin
      .put(`/api/passauth/accounts/${target.id}/business-permissions/seal/status`)
      .send({ status: 'inactive', confirmation: 'wrong' })
      .expect(400, { message: '请确认目标账号用户名' })
    await admin
      .put(`/api/passauth/accounts/${target.id}/business-permissions/seal/status`)
      .send({ status: ' inactive ', confirmation: 'target' })
      .expect(400, { message: 'Seal 本地状态无效' })
    await operator
      .put(`/api/passauth/accounts/${target.id}/business-permissions/seal/status`)
      .send({ status: 'inactive', confirmation: 'target' })
      .expect(403)
    await admin
      .put(`/api/passauth/accounts/${targetAdmin.id}/business-permissions/seal/status`)
      .send({ status: 'inactive', confirmation: 'target-admin' })
      .expect(409)

    expect(calls).toEqual([])
  })

  it('uses the dedicated Seal internal status endpoint without persisting app state in PassAuth', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      profile: {
        authUserId: 'auth user 1',
        username: 'operator',
        displayName: 'Operator',
        role: 'operator',
        status: 'inactive',
        createdAt: '2026-09-06T00:00:00.000Z',
        updatedAt: '2026-09-06T00:00:01.000Z',
      },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const client = createHttpModuleAdminClient({
      sealBaseUrl: 'http://127.0.0.1:8792/internal/platform',
      internalToken: 'internal-secret',
    })

    const result = await client?.setSealStatus?.('auth user 1', {
      status: 'inactive',
      targetIsPlatformAdmin: false,
      actorAuthUserId: 'admin-1',
      actorUsername: 'admin',
      actorDisplayName: 'Administrator',
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8792/internal/platform/users/auth%20user%201/status',
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ 'x-trada-internal-token': 'internal-secret' }),
        body: JSON.stringify({
          status: 'inactive',
          targetIsPlatformAdmin: false,
          actorAuthUserId: 'admin-1',
          actorUsername: 'admin',
          actorDisplayName: 'Administrator',
        }),
      }),
    )
    expect(result?.profile.status).toBe('inactive')
  })
})
