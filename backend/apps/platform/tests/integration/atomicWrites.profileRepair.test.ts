import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { ModuleAdminHttpError, type ModuleProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { deferred, installAuditFailure, createAccount, createUnserializedRepository, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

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

  it('rejects a stale profile write instead of restoring admin access changed by another connection', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator-admin', { isPlatformAdmin: true })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createRepository({ sqlitePath })
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const remoteDisplayNames: string[] = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayNames.push(input.displayName)
          if (input.displayName === 'new-display-name') {
            profileStarted.resolve()
            await releaseProfile.promise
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
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    try {
      const staleProfileRequest = admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'new-display-name' })
        .then((response) => response)
      await profileStarted.promise
      independentRepository.setAccountProfileWithAudit(target.id, {
        displayName: target.displayName,
        isPlatformAdmin: false,
      }, independentRepository.getProfileSyncTarget(target.id)!.snapshot, {
        actorAccountId: repository.getAccountByUsername('admin')?.id ?? '',
        targetAccountId: target.id,
        action: 'concurrent_profile_demotion',
      })
      releaseProfile.resolve()

      const response = await staleProfileRequest
      expect(response.status).toBe(409)
      expect(response.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)).toMatchObject({
        displayName: 'operator-admin',
        isPlatformAdmin: false,
      })
      expect(remoteDisplayNames).toEqual(['new-display-name', 'operator-admin'])
    } finally {
      independentRepository.close()
    }
  })

  it('compensates a display-only profile conflict to the current value across independent apps', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createUnserializedRepository()
    const firstProfileStarted = deferred()
    const releaseFirstProfile = deferred()
    const remoteCalls: string[] = []
    let remoteDisplayName = 'old-display'
    const firstApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(`first:${input.displayName}`)
          if (input.displayName === 'request-new') {
            firstProfileStarted.resolve()
            await releaseFirstProfile.promise
          }
          remoteDisplayName = input.displayName
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const secondApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(`second:${input.displayName}`)
          remoteDisplayName = input.displayName
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const firstAdmin = request.agent(await testServerRegistry.listen(firstApp))
    const secondAdmin = request.agent(await testServerRegistry.listen(secondApp))
    await login(firstAdmin, 'admin')
    await login(secondAdmin, 'admin')

    try {
      const firstRequest = firstAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'request-new' })
        .then((response) => response)
      await firstProfileStarted.promise

      await secondAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'concurrent-new' })
        .expect(200)
      expect(remoteDisplayName).toBe('concurrent-new')

      releaseFirstProfile.resolve()
      const response = await firstRequest

      expect(response.status).toBe(409)
      expect(response.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('concurrent-new')
      expect(remoteDisplayName).toBe('concurrent-new')
      expect(remoteCalls).toEqual([
        'first:request-new',
        'second:concurrent-new',
        'second:concurrent-new',
        'first:concurrent-new',
      ])
      expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
        targetAccountId: target.id,
        action: 'sync_shared_account_profile_failed',
        detail: expect.objectContaining({
          errorCategory: 'concurrent_account_change',
          status: 409,
        }),
      }))
    } finally {
      releaseFirstProfile.resolve()
      independentRepository.close()
    }
  })

  it('repairs a failed forward profile sync to the current profile across independent apps', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createUnserializedRepository()
    const firstForwardStarted = deferred()
    const releaseFirstForward = deferred()
    const firstRepairStarted = deferred()
    const releaseFirstRepair = deferred()
    let remoteDisplayName = 'old-display'
    const profileResult = (authUserId: string, input: ModuleProfileProvisionInput) => ({
      authUserId,
      id: `formdesk-${authUserId}`,
      username: input.username,
      displayName: input.displayName,
      customerIds: [],
      updatedAt: '2026-07-10T00:00:00.000Z',
    })
    const firstApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'request-new') {
            remoteDisplayName = input.displayName
            firstForwardStarted.resolve()
            await releaseFirstForward.promise
            throw new ModuleAdminHttpError(502, 'credential=forward-secret')
          }
          if (input.displayName === 'concurrent-new') {
            firstRepairStarted.resolve()
            await releaseFirstRepair.promise
          }
          remoteDisplayName = input.displayName
          return profileResult(authUserId, input)
        },
      } as never,
    })
    const secondApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          return profileResult(authUserId, input)
        },
      } as never,
    })
    const firstAdmin = request.agent(await testServerRegistry.listen(firstApp))
    const secondAdmin = request.agent(await testServerRegistry.listen(secondApp))
    await login(firstAdmin, 'admin')
    await login(secondAdmin, 'admin')

    try {
      const firstRequest = firstAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'request-new' })
        .then((response) => response)
      await firstForwardStarted.promise

      await secondAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'concurrent-new' })
        .expect(200)
      expect(repository.getAccountById(target.id)?.displayName).toBe('concurrent-new')

      releaseFirstForward.resolve()
      await firstRepairStarted.promise
      await secondAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'latest-new' })
        .expect(200)
      expect(remoteDisplayName).toBe('latest-new')
      releaseFirstRepair.resolve()
      const response = await firstRequest

      expect(response.status).toBe(502)
      expect(response.body).toEqual({ message: '模块服务请求失败' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('latest-new')
      expect(remoteDisplayName).toBe('latest-new')
      expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
        targetAccountId: target.id,
        action: 'sync_shared_account_profile_failed',
        detail: expect.objectContaining({
          errorCategory: 'module_error',
          status: 502,
        }),
      }))
      expect(JSON.stringify(response.body)).not.toContain('forward-secret')
    } finally {
      releaseFirstForward.resolve()
      releaseFirstRepair.resolve()
      independentRepository.close()
    }
  })

  it('returns sanitized reconciliation-required when current-value compensation fails after a profile conflict', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('sync_shared_account_profile_reconciliation_required')
    const independentRepository = createUnserializedRepository()
    const firstProfileStarted = deferred()
    const releaseFirstProfile = deferred()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const firstApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'request-sensitive-display') {
            firstProfileStarted.resolve()
            await releaseFirstProfile.promise
          }
          if (input.displayName === 'concurrent-sensitive-display') {
            throw new ModuleAdminHttpError(502, 'credential=current-compensation-secret')
          }
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const secondApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => ({
          authUserId,
          id: `formdesk-${authUserId}`,
          username: input.username,
          displayName: input.displayName,
          customerIds: [],
          updatedAt: '2026-07-10T00:00:00.000Z',
        }),
      } as never,
    })
    const firstAdmin = request.agent(await testServerRegistry.listen(firstApp))
    const secondAdmin = request.agent(await testServerRegistry.listen(secondApp))
    await login(firstAdmin, 'admin')
    await login(secondAdmin, 'admin')

    try {
      const firstRequest = firstAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'request-sensitive-display' })
        .then((response) => response)
      await firstProfileStarted.promise

      await secondAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'concurrent-sensitive-display' })
        .expect(200)
      releaseFirstProfile.resolve()

      const response = await firstRequest
      expect(response.status).toBe(503)
      expect(response.body).toEqual({ message: '账号资料同步需要人工核对，请稍后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('concurrent-sensitive-display')
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_transaction',
        category: 'reconciliation_required',
        status: 503,
      })
      expect(serializedEvent).not.toContain('current-compensation-secret')
      expect(serializedEvent).not.toContain('request-sensitive-display')
      expect(serializedEvent).not.toContain('concurrent-sensitive-display')
      expect(JSON.stringify(response.body)).not.toContain('secret')
    } finally {
      releaseFirstProfile.resolve()
      consoleError.mockRestore()
      independentRepository.close()
    }
  })

  it('requires reconciliation without stale compensation when the account disappears during profile sync', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const remoteDisplayNames: string[] = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayNames.push(input.displayName)
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const profileRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'request-new' })
      .then((response) => response)
    await profileStarted.promise
    const independentDatabase = new DatabaseSync(sqlitePath)
    independentDatabase.exec('pragma foreign_keys = on')
    independentDatabase.prepare('delete from shared_accounts where id = ?').run(target.id)
    independentDatabase.close()
    releaseProfile.resolve()

    const response = await profileRequest
    expect(response.status).toBe(503)
    expect(response.body).toEqual({ message: '账号资料同步需要人工核对，请稍后重试' })
    expect(repository.getAccountById(target.id)).toBeNull()
    expect(remoteDisplayNames).toEqual(['request-new'])
    expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
      targetAccountId: target.id,
      action: 'sync_shared_account_profile_reconciliation_required',
      detail: expect.objectContaining({
        compensatedModuleKeys: [],
        compensationFailedModuleKeys: ['formdesk'],
        status: 503,
      }),
    }))
  })

  it('requires sanitized reconciliation when the current profile cannot be read after forward failure', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    let failCurrentRead = false
    const readFailingRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'getAccountById') {
          return (accountId: string) => {
            if (failCurrentRead && accountId === target.id) {
              throw new Error('credential=read-secret')
            }
            return source.getAccountById(accountId)
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const app = createApp(readFailingRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async () => {
          failCurrentRead = true
          throw new ModuleAdminHttpError(502, 'credential=forward-secret')
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const response = await admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'sensitive-display' })
      .expect(503)

    expect(response.body).toEqual({ message: '账号资料同步需要人工核对，请稍后重试' })
    const evidence = repository.listAuditLogs().find(
      (log) => log.action === 'sync_shared_account_profile_reconciliation_required',
    )
    expect(evidence).toEqual(expect.objectContaining({
      targetAccountId: target.id,
      detail: expect.objectContaining({
        attemptedModuleKeys: ['formdesk'],
        compensationFailedModuleKeys: ['formdesk'],
        errorCategory: 'reconciliation_required',
        status: 503,
      }),
    }))
    expect(JSON.stringify(response.body)).not.toContain('secret')
    expect(JSON.stringify(evidence)).not.toContain('secret')
    expect(JSON.stringify(evidence)).not.toContain('sensitive-display')
  })
})
