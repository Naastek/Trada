import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, LastActivePlatformAdminError, type PlatformRepository } from '../../server/db/repository'
import { PlatformAdminOperationLockReleaseError } from '../../server/db/adminOperationLock'
import { type ModuleProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { deferred, createAccount, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-atomic-writes-'))
  sqlitePath = join(tempDir, 'platform.sqlite')
  repository = createRepository({ sqlitePath })
})

afterEach(async () => {
  await testServerRegistry.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth atomic writes', () => {

  it('serializes admins demoting each other and rejects the stale actor', async () => {
    const first = createAccount('first-admin', { isPlatformAdmin: true })
    const second = createAccount('second-admin', { isPlatformAdmin: true })
    repository.setModuleGrant(first.id, 'formdesk', true)
    repository.setModuleGrant(second.id, 'formdesk', true)
    const firstStarted = deferred()
    const release = deferred()
    let firstForwardCall = true
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (firstForwardCall) {
            firstForwardCall = false
            firstStarted.resolve()
            await release.promise
          }
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const firstAgent = request.agent(await testServerRegistry.listen(app))
    const secondAgent = request.agent(await testServerRegistry.listen(app))
    await login(firstAgent, 'first-admin')
    await login(secondAgent, 'second-admin')

    const firstRequest = firstAgent
      .patch(`/api/passauth/accounts/${second.id}/profile`)
      .send({ displayName: 'second-admin', accountType: 'standard', confirmation: 'second-admin' })
      .then((response) => response)
    const secondRequest = secondAgent
      .patch(`/api/passauth/accounts/${first.id}/profile`)
      .send({ displayName: 'first-admin', accountType: 'standard', confirmation: 'first-admin' })
      .then((response) => response)
    await firstStarted.promise
    let secondSettled = false
    void secondRequest.then(() => {
      secondSettled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const secondSettledBeforeRelease = secondSettled
    release.resolve()

    const responses = await Promise.all([firstRequest, secondRequest])
    expect(secondSettledBeforeRelease).toBe(false)
    expect(responses.map((response) => response.status).sort()).toEqual([200, 403])
    expect(responses.find((response) => response.status === 403)?.body).toEqual({
      message: '管理员权限已发生变化，请刷新后重试',
    })
    expect(repository.countActivePlatformAdmins()).toBe(1)
  })

  it('keeps one active admin when a profile demotion overlaps a status disable', async () => {
    const first = createAccount('first-admin', { isPlatformAdmin: true })
    const second = createAccount('second-admin', { isPlatformAdmin: true })
    repository.setModuleGrant(second.id, 'formdesk', true)
    const profileStarted = deferred()
    const release = deferred()
    let firstCall = true
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (firstCall) {
            firstCall = false
            profileStarted.resolve()
            await release.promise
          }
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const firstAgent = request.agent(await testServerRegistry.listen(app))
    const secondAgent = request.agent(await testServerRegistry.listen(app))
    await login(firstAgent, 'first-admin')
    await login(secondAgent, 'second-admin')

    const profileRequest = firstAgent
      .patch(`/api/passauth/accounts/${second.id}/profile`)
      .send({ accountType: 'standard', confirmation: 'second-admin' })
      .then((response) => response)
    await profileStarted.promise
    let statusSettled = false
    const statusRequest = secondAgent
      .patch(`/api/passauth/accounts/${first.id}/status`)
      .send({ status: 'disabled', confirmation: 'first-admin' })
      .then((response) => {
        statusSettled = true
        return response
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const statusSettledBeforeRelease = statusSettled
    release.resolve()
    const [profileResponse, statusResponse] = await Promise.all([profileRequest, statusRequest])

    expect(statusSettledBeforeRelease).toBe(false)
    expect(profileResponse.status).toBe(200)
    expect(statusResponse.status).toBe(403)
    expect(statusResponse.body).toEqual({ message: '管理员权限已发生变化，请刷新后重试' })
    expect(repository.countActivePlatformAdmins()).toBe(1)
  })

  it('serializes an actor demotion behind the actor\'s in-flight admin mutation', async () => {
    const actor = createAccount('actor-admin', { isPlatformAdmin: true })
    createAccount('peer-admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const actorAgent = request.agent(await testServerRegistry.listen(app))
    const peerAgent = request.agent(await testServerRegistry.listen(app))
    await login(actorAgent, 'actor-admin')
    await login(peerAgent, 'peer-admin')

    const actorMutation = actorAgent
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'changed-before-demotion' })
      .then((response) => response)
    await profileStarted.promise
    let demotionSettled = false
    const demotion = peerAgent
      .patch(`/api/passauth/accounts/${actor.id}/profile`)
      .send({ accountType: 'standard', confirmation: 'actor-admin' })
      .then((response) => {
        demotionSettled = true
        return response
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    const demotionSettledBeforeRelease = demotionSettled
    releaseProfile.resolve()

    const [mutationResponse, demotionResponse] = await Promise.all([actorMutation, demotion])
    expect(demotionSettledBeforeRelease).toBe(false)
    expect(mutationResponse.status).toBe(200)
    expect(demotionResponse.status).toBe(200)
    expect(repository.getAccountById(target.id)?.displayName).toBe('changed-before-demotion')
    expect(repository.getAccountById(actor.id)?.isPlatformAdmin).toBe(false)
  })

  it('serializes an actor disable behind the actor\'s in-flight admin mutation', async () => {
    const actor = createAccount('actor-admin', { isPlatformAdmin: true })
    createAccount('peer-admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const actorAgent = request.agent(await testServerRegistry.listen(app))
    const peerAgent = request.agent(await testServerRegistry.listen(app))
    await login(actorAgent, 'actor-admin')
    await login(peerAgent, 'peer-admin')

    const actorMutation = actorAgent
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'changed-before-disable' })
      .then((response) => response)
    await profileStarted.promise
    let disableSettled = false
    const disable = peerAgent
      .patch(`/api/passauth/accounts/${actor.id}/status`)
      .send({ status: 'disabled', confirmation: 'actor-admin' })
      .then((response) => {
        disableSettled = true
        return response
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    const disableSettledBeforeRelease = disableSettled
    releaseProfile.resolve()

    const [mutationResponse, disableResponse] = await Promise.all([actorMutation, disable])
    expect(disableSettledBeforeRelease).toBe(false)
    expect(mutationResponse.status).toBe(200)
    expect(disableResponse.status).toBe(200)
    expect(repository.getAccountById(target.id)?.displayName).toBe('changed-before-disable')
    expect(repository.getAccountById(actor.id)?.status).toBe('disabled')
  })

  it('serializes an actor demotion behind an in-flight profile mutation across independent apps', async () => {
    const actor = createAccount('actor-admin', { isPlatformAdmin: true })
    createAccount('peer-admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createRepository({ sqlitePath })
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const actorApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const peerApp = createApp(independentRepository)
    const actorAgent = request.agent(await testServerRegistry.listen(actorApp))
    const peerAgent = request.agent(await testServerRegistry.listen(peerApp))
    await login(actorAgent, 'actor-admin')
    await login(peerAgent, 'peer-admin')

    try {
      const actorMutation = actorAgent
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'changed-before-cross-app-demotion' })
        .then((response) => response)
      await profileStarted.promise

      let demotionSettled = false
      const demotion = peerAgent
        .patch(`/api/passauth/accounts/${actor.id}/profile`)
        .send({ accountType: 'standard', confirmation: 'actor-admin' })
        .then((response) => {
          demotionSettled = true
          return response
        })

      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(demotionSettled).toBe(false)
      releaseProfile.resolve()

      const [mutationResponse, demotionResponse] = await Promise.all([actorMutation, demotion])
      expect(mutationResponse.status).toBe(200)
      expect(demotionResponse.status).toBe(200)
      expect(repository.getAccountById(target.id)?.displayName).toBe('changed-before-cross-app-demotion')
      expect(repository.getAccountById(actor.id)?.isPlatformAdmin).toBe(false)
    } finally {
      releaseProfile.resolve()
      independentRepository.close()
    }
  })

  it('serializes an actor disable behind a pure remote permission mutation across independent apps', async () => {
    const actor = createAccount('actor-admin', { isPlatformAdmin: true })
    createAccount('peer-admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const independentRepository = createRepository({ sqlitePath })
    const permissionMutationStarted = deferred()
    const releasePermissionMutation = deferred()
    const actorApp = createApp(repository, {
      moduleAdminClient: {
        setFormDeskCustomerPermissions: async (authUserId: string) => {
          permissionMutationStarted.resolve()
          await releasePermissionMutation.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: 'operator',
            displayName: 'operator',
            customerIds: ['customer-1'],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const peerApp = createApp(independentRepository)
    const actorAgent = request.agent(await testServerRegistry.listen(actorApp))
    const peerAgent = request.agent(await testServerRegistry.listen(peerApp))
    await login(actorAgent, 'actor-admin')
    await login(peerAgent, 'peer-admin')

    try {
      const permissionMutation = actorAgent
        .put(`/api/passauth/accounts/${target.id}/business-permissions/formdesk/customer-permissions`)
        .send({ customerIds: ['customer-1'], confirmation: 'operator' })
        .then((response) => response)
      await permissionMutationStarted.promise

      let disableSettled = false
      const disable = peerAgent
        .patch(`/api/passauth/accounts/${actor.id}/status`)
        .send({ status: 'disabled', confirmation: 'actor-admin' })
        .then((response) => {
          disableSettled = true
          return response
        })

      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(disableSettled).toBe(false)
      releasePermissionMutation.resolve()

      const [permissionResponse, disableResponse] = await Promise.all([permissionMutation, disable])
      expect(permissionResponse.status).toBe(200)
      expect(disableResponse.status).toBe(200)
      expect(repository.getAccountById(actor.id)?.status).toBe('disabled')
    } finally {
      releasePermissionMutation.resolve()
      independentRepository.close()
    }
  })

  it('returns a stable retryable 503 when an independent app cannot acquire the global admin lock', async () => {
    const actor = createAccount('actor-admin', { isPlatformAdmin: true })
    createAccount('peer-admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createRepository({
      sqlitePath,
      adminOperationLockOptions: {
        acquisitionTimeoutMs: 25,
        retryIntervalMs: 2,
      },
    })
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const actorApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const peerApp = createApp(independentRepository)
    const actorAgent = request.agent(await testServerRegistry.listen(actorApp))
    const peerAgent = request.agent(await testServerRegistry.listen(peerApp))
    await login(actorAgent, 'actor-admin')
    await login(peerAgent, 'peer-admin')

    try {
      const actorMutation = actorAgent
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'changed-before-timeout' })
        .then((response) => response)
      await profileStarted.promise

      const timeoutResponse = await peerAgent
        .patch(`/api/passauth/accounts/${actor.id}/status`)
        .send({ status: 'disabled', confirmation: 'actor-admin' })
        .expect(503)
      expect(timeoutResponse.body).toEqual({
        message: '管理员操作繁忙，请稍后重试',
        code: 'PASSAUTH_ADMIN_OPERATION_LOCK_TIMEOUT',
        retryable: true,
      })
      expect(repository.getAccountById(actor.id)?.status).toBe('active')

      releaseProfile.resolve()
      expect((await actorMutation).status).toBe(200)
    } finally {
      releaseProfile.resolve()
      independentRepository.close()
    }
  })

  it('bounds the full same-app account queue wait and lets a later request recover after timeout', async () => {
    const boundedPath = join(tempDir, 'bounded-account-queue.sqlite')
    const boundedRepository = createRepository({
      sqlitePath: boundedPath,
      adminOperationLockOptions: {
        acquisitionTimeoutMs: 25,
        retryIntervalMs: 2,
      },
    })
    const actor = boundedRepository.createAccount({
      username: 'bounded-admin',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const target = boundedRepository.createAccount({
      username: 'bounded-target',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      isPlatformAdmin: false,
    })
    boundedRepository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const app = createApp(boundedRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, actor.username)

    try {
      const firstMutation = admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'first-profile-change' })
        .then((response) => response)
      await profileStarted.promise

      const startedAt = Date.now()
      const timeoutResponse = await admin
        .patch(`/api/passauth/accounts/${target.id}/status`)
        .send({ status: 'disabled', confirmation: target.username })
      const elapsedMs = Date.now() - startedAt

      expect(timeoutResponse.status).toBe(503)
      expect(timeoutResponse.body).toEqual({
        message: '管理员操作繁忙，请稍后重试',
        code: 'PASSAUTH_ADMIN_OPERATION_LOCK_TIMEOUT',
        retryable: true,
      })
      expect(elapsedMs).toBeLessThan(2_000)
      expect(boundedRepository.getAccountById(target.id)?.status).toBe('active')

      releaseProfile.resolve()
      expect((await firstMutation).status).toBe(200)
      await admin
        .patch(`/api/passauth/accounts/${target.id}/status`)
        .send({ status: 'disabled', confirmation: target.username })
        .expect(200)
      expect(boundedRepository.getAccountById(target.id)?.status).toBe('disabled')
    } finally {
      releaseProfile.resolve()
      boundedRepository.close()
    }
  })

  it('reports committed non-retryable semantics after business success when lock release fails', async () => {
    const releasePath = join(tempDir, 'release-failure.sqlite')
    const releaseRepository = createRepository({
      sqlitePath: releasePath,
      adminOperationLock: {
        async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
          await operation()
          throw new PlatformAdminOperationLockReleaseError(new Error('credential=release-secret'))
        },
        close() {},
      },
    })
    const adminAccount = releaseRepository.createAccount({
      username: 'release-admin',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const target = releaseRepository.createAccount({
      username: 'release-target',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      isPlatformAdmin: false,
    })
    const app = createApp(releaseRepository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, adminAccount.username)

    try {
      const response = await admin
        .put(`/api/passauth/accounts/${target.id}/platform-role-label`)
        .send({ roleLabel: '值班管理员' })
        .expect(503)

      expect(response.body).toEqual({
        message: '操作已完成，但全局操作锁释放失败；请勿重复操作，请联系管理员检查服务状态',
        code: 'PASSAUTH_ADMIN_OPERATION_LOCK_RELEASE_FAILED',
        committed: true,
        retryable: false,
      })
      expect(releaseRepository.getAccountById(target.id)?.platformRoleLabel).toBe('值班管理员')
      expect(JSON.stringify(response.body)).not.toContain('release-secret')
    } finally {
      releaseRepository.close()
    }
  })

  it('enforces the final-admin invariant across independent SQLite connections', () => {
    const first = createAccount('first-admin', { isPlatformAdmin: true })
    const second = createAccount('second-admin', { isPlatformAdmin: true })
    const independentRepository = createRepository({ sqlitePath })

    try {
      repository.setAccountProfileWithAudit(first.id, {
        displayName: first.displayName,
        isPlatformAdmin: false,
      }, repository.getProfileSyncTarget(first.id)!.snapshot, {
        actorAccountId: second.id,
        targetAccountId: first.id,
        action: 'update_shared_account_profile',
      })

      expect(() => independentRepository.setAccountStatusWithAudit(second.id, 'disabled', {
        actorAccountId: first.id,
        targetAccountId: second.id,
        action: 'update_shared_account_status',
      })).toThrow(LastActivePlatformAdminError)
      expect(independentRepository.getAccountById(second.id)?.status).toBe('active')
      expect(independentRepository.countActivePlatformAdmins()).toBe(1)
    } finally {
      independentRepository.close()
    }
  })
})
