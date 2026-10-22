import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { ModuleAdminHttpError, type ModuleProfileProvisionInput, type StokaProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { deferred, createAccount, createUnserializedRepository, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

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

  it('requires reconciliation when the target is deleted during grant provisioning', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const grantForwardStarted = deferred()
    const releaseGrantForward = deferred()
    const remoteCalls: string[] = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(input.displayName)
          grantForwardStarted.resolve()
          await releaseGrantForward.promise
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

    const grantRequest = admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .then((response) => response)
    await grantForwardStarted.promise
    const independentDatabase = new DatabaseSync(sqlitePath)
    independentDatabase.exec('pragma foreign_keys = on')
    independentDatabase.prepare('delete from shared_accounts where id = ?').run(target.id)
    independentDatabase.close()
    releaseGrantForward.resolve()

    const response = await grantRequest
    expect(response.status).toBe(503)
    expect(response.body).toEqual({ message: '账号资料同步需要人工核对，请稍后重试' })
    expect(remoteCalls).toEqual(['operator'])
    expect(repository.getAccountById(target.id)).toBeNull()
    expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
      targetAccountId: target.id,
      action: 'sync_shared_account_profile_reconciliation_required',
      detail: expect.objectContaining({
        attemptedModuleKeys: ['formdesk'],
        compensationFailedModuleKeys: ['formdesk'],
        status: 503,
      }),
    }))
  })

  it('reports a committed non-retryable reconciliation when profile finalization fails', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const remoteCalls: string[] = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(input.displayName)
          if (remoteCalls.length === 2) {
            throw new ModuleAdminHttpError(502, 'credential=finalize-secret')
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
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const response = await admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'committed-display' })
      .expect(503)

    expect(response.body).toEqual({
      message: '账号资料同步需要人工核对，请稍后重试',
      committed: true,
      retryable: false,
    })
    expect(repository.getAccountById(target.id)?.displayName).toBe('committed-display')
    expect(remoteCalls).toEqual(['committed-display', 'committed-display'])
    expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
      targetAccountId: target.id,
      action: 'sync_shared_account_profile_reconciliation_required',
      detail: expect.objectContaining({
        attemptedModuleKeys: ['formdesk'],
        committed: true,
        failureStage: 'post_commit_finalize',
        status: 503,
      }),
    }))
    expect(JSON.stringify(response.body)).not.toContain('finalize-secret')
    expect(JSON.stringify(repository.listAuditLogs())).not.toContain('finalize-secret')
  })

  it('repairs a committed profile when current changes during finalization', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createUnserializedRepository()
    const firstFinalizeStarted = deferred()
    const releaseFirstFinalize = deferred()
    const firstCalls: string[] = []
    let remoteDisplayName = 'operator'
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
          firstCalls.push(input.displayName)
          if (firstCalls.length === 2) {
            firstFinalizeStarted.resolve()
            await releaseFirstFinalize.promise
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
      await firstFinalizeStarted.promise

      await secondAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'concurrent-final' })
        .expect(200)
      expect(remoteDisplayName).toBe('concurrent-final')

      releaseFirstFinalize.resolve()
      const firstResponse = await firstRequest
      expect(firstResponse.status).toBe(200)
      expect(repository.getAccountById(target.id)?.displayName).toBe('concurrent-final')
      expect(remoteDisplayName).toBe('concurrent-final')
      expect(firstCalls).toEqual(['request-new', 'request-new', 'concurrent-final'])
    } finally {
      releaseFirstFinalize.resolve()
      independentRepository.close()
    }
  })

  it('reports a committed non-retryable reconciliation when grant finalization fails', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const remoteCalls: string[] = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(input.displayName)
          if (remoteCalls.length === 2) {
            throw new ModuleAdminHttpError(502, 'credential=grant-finalize-secret')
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
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(503)

    expect(response.body).toEqual({
      message: '账号资料同步需要人工核对，请稍后重试',
      committed: true,
      retryable: false,
    })
    expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(true)
    expect(remoteCalls).toEqual(['operator', 'operator'])
    expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
      targetAccountId: target.id,
      action: 'sync_shared_account_profile_reconciliation_required',
      detail: expect.objectContaining({
        attemptedModuleKeys: ['formdesk'],
        committed: true,
        failureStage: 'post_commit_finalize',
        status: 503,
      }),
    }))
    expect(JSON.stringify(response.body)).not.toContain('grant-finalize-secret')
    expect(JSON.stringify(repository.listAuditLogs())).not.toContain('grant-finalize-secret')
  })

  it.each([
    ['access-status GET', 'access-status'],
  ] as const)('repairs deferred %s provisioning after an independent profile commit', async (_label, route) => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createUnserializedRepository()
    const getProvisionStarted = deferred()
    const releaseGetProvision = deferred()
    let delayOldProfile = true
    let remoteDisplayName = 'old-display'
    const provisionProfile = async (authUserId: string, input: ModuleProfileProvisionInput) => {
      if (input.displayName === 'old-display' && delayOldProfile) {
        delayOldProfile = false
        getProvisionStarted.resolve()
        await releaseGetProvision.promise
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
    }
    const getApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: provisionProfile,
        getFormDeskProfile: async (authUserId: string) => ({
          authUserId,
          id: `formdesk-${authUserId}`,
          username: 'operator',
          displayName: remoteDisplayName,
          customerIds: [],
          updatedAt: '2026-07-10T00:00:00.000Z',
        }),
      } as never,
    })
    const profileApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: provisionProfile,
      } as never,
    })
    const getAdmin = request.agent(await testServerRegistry.listen(getApp))
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    await login(getAdmin, 'admin')
    await login(profileAdmin, 'admin')

    try {
      const getRequest = route === 'access-status'
        ? getAdmin
            .get(`/api/passauth/accounts/${target.id}/module-access-status`)
            .then((response) => response)
        : getAdmin
            .post(`/api/passauth/accounts/${target.id}/permission-debug/formdesk`)
            .send({})
            .then((response) => response)
      await getProvisionStarted.promise

      await profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .expect(200)
      expect(remoteDisplayName).toBe('profile-new')

      releaseGetProvision.resolve()
      const getResponse = await getRequest
      expect(getResponse.status).toBe(200)
      expect(remoteDisplayName).toBe('profile-new')
      expect(repository.getAccountById(target.id)?.displayName).toBe('profile-new')
    } finally {
      releaseGetProvision.resolve()
      independentRepository.close()
    }
  })

  it('repairs deferred business-permissions provisioning after an independent profile commit', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'formdesk', true)
    const independentRepository = createUnserializedRepository()
    const getProvisionStarted = deferred()
    const releaseGetProvision = deferred()
    let delayOldProfile = true
    let remoteDisplayName = 'old-display'
    const provisionProfile = async (authUserId: string, input: ModuleProfileProvisionInput) => {
      if (input.displayName === 'old-display' && delayOldProfile) {
        delayOldProfile = false
        getProvisionStarted.resolve()
        await releaseGetProvision.promise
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
    }
    const getApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: provisionProfile,
        getFormDeskPermissions: async (authUserId: string) => ({
          profile: {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: 'operator',
            displayName: remoteDisplayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          },
          customers: [],
        }),
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [], customers: [] }),
      } as never,
    })
    const profileApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: provisionProfile,
      } as never,
    })
    const getAdmin = request.agent(await testServerRegistry.listen(getApp))
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    await login(getAdmin, 'admin')
    await login(profileAdmin, 'admin')

    try {
      const getRequest = getAdmin
        .get(`/api/passauth/accounts/${target.id}/business-permissions`)
        .then((response) => response)
      await getProvisionStarted.promise

      await profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .expect(200)
      releaseGetProvision.resolve()

      const getResponse = await getRequest
      expect(getResponse.status).toBe(200)
      expect(remoteDisplayName).toBe('profile-new')
      expect(repository.getAccountById(target.id)?.displayName).toBe('profile-new')
    } finally {
      releaseGetProvision.resolve()
      independentRepository.close()
    }
  })

  it.each([
    ['business permissions', 'business-permissions'],
    ['module access status', 'module-access-status'],
  ] as const)('keeps the admin-operation lock until every %s profile provision settles', async (_label, route) => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    repository.setModuleGrant(target.id, 'stoka', true)
    const formDeskReconciliationStarted = deferred()
    const stokaProvisionStarted = deferred()
    const releaseStokaProvision = deferred()
    const secondAdminOperationEntered = deferred()
    let adminOperationCount = 0
    const trackedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'runPlatformAdminOperation') {
          return (operation: () => Promise<unknown>) => source.runPlatformAdminOperation(async () => {
            adminOperationCount += 1
            if (adminOperationCount === 2) secondAdminOperationEntered.resolve()
            return operation()
          })
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    let formDeskProvisionAttempts = 0
    const formDeskFailure = async () => {
      formDeskProvisionAttempts += 1
      if (formDeskProvisionAttempts === 2) formDeskReconciliationStarted.resolve()
      throw new ModuleAdminHttpError(502, 'forced profile provision failure')
    }
    const stokaProfile = (authUserId: string, input: StokaProfileProvisionInput) => ({
      authUserId,
      id: `stoka-${authUserId}`,
      username: input.username,
      displayName: input.displayName,
      role: input.defaultRole,
      status: 'active' as const,
      modulePermissions: { mode: 'role-only' as const, role: input.defaultRole, permissions: [] },
      updatedAt: '2026-07-10T00:00:00.000Z',
    })
    const app = createApp(trackedRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: formDeskFailure,
        getFormDeskProfile: async () => null,
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          stokaProvisionStarted.resolve()
          await releaseStokaProvision.promise
          return { profile: stokaProfile(authUserId, input), rolePermissions: [] }
        },
        getStokaProfile: async (authUserId: string) => stokaProfile(authUserId, {
          username: 'operator',
          displayName: 'operator',
          actorAuthUserId: 'admin',
          defaultRole: 'dashboard_viewer',
        }),
        getStokaPermissions: async (authUserId: string) => ({
          profile: stokaProfile(authUserId, {
            username: 'operator',
            displayName: 'operator',
            actorAuthUserId: 'admin',
            defaultRole: 'dashboard_viewer',
          }),
          rolePermissions: [],
          customers: [],
        }),
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const aggregateRequest = admin
      .get(`/api/passauth/accounts/${target.id}/${route}`)
      .then((response) => response)
    await Promise.all([formDeskReconciliationStarted.promise, stokaProvisionStarted.promise])
    const labelRequest = admin
      .put(`/api/passauth/accounts/${target.id}/platform-role-label`)
      .send({ roleLabel: '排队中的管理员操作' })
      .then((response) => response)

    try {
      const enteredBeforeProvisionSettled = await Promise.race([
        secondAdminOperationEntered.promise.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 200)),
      ])
      expect(enteredBeforeProvisionSettled).toBe(false)
    } finally {
      releaseStokaProvision.resolve()
    }

    const [aggregateResponse, labelResponse] = await Promise.all([aggregateRequest, labelRequest])
    expect(aggregateResponse.status).toBe(503)
    expect(labelResponse.status).toBe(200)
  })

  it('returns a reconciliation-required error and persists sanitized evidence when compensation fails', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create trigger fail_profile_audit_for_reconciliation
      before insert on platform_audit_logs
      when new.action = 'update_shared_account_profile'
      begin
        select raise(abort, 'credential=secret forced final rejection');
      end;
    `)
    db.close()
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'operator') {
            throw new ModuleAdminHttpError(502, 'credential=secret compensation failed')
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
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const response = await admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: '新显示名' })
      .expect(503)

    expect(response.body).toEqual({ message: '账号资料同步需要人工核对，请稍后重试' })
    expect(repository.getAccountById(target.id)?.displayName).toBe('operator')
    const evidence = repository.listAuditLogs().find((log) => log.action === 'sync_shared_account_profile_reconciliation_required')
    expect(evidence).toEqual(expect.objectContaining({
      actorAccountId: expect.any(String),
      targetAccountId: target.id,
      detail: {
        attemptedModuleKeys: ['formdesk'],
        compensatedModuleKeys: [],
        compensationFailedModuleKeys: ['formdesk'],
        failedModuleKey: null,
        failureStage: 'platform_transaction',
        errorCategory: 'reconciliation_required',
        status: 503,
      },
    }))
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
    expect(JSON.stringify(evidence)).not.toContain('credential=secret')
    expect(JSON.stringify(evidence)).not.toContain('新显示名')
  })
})
