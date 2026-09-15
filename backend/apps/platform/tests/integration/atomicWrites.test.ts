import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashPassword, verifyPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import {
  createRepository,
  LastActivePlatformAdminError,
  PlatformCommitOutcomeUnknownError,
  PlatformRepositoryUnavailableError,
  type PlatformRepository,
} from '../../server/db/repository'
import { PlatformAdminOperationLockReleaseError } from '../../server/db/adminOperationLock'
import {
  ModuleAdminHttpError,
  type ModuleProfileProvisionInput,
  type StokaProfileProvisionInput,
} from '../../server/moduleAdminClient'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function installAuditFailure(action: string) {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    create trigger fail_${action.replaceAll('-', '_')}_audit
    before insert on platform_audit_logs
    when new.action = '${action.replaceAll("'", "''")}'
    begin
      select raise(abort, 'credential=secret forced audit failure');
    end;
  `)
  db.close()
}

function countRows(tableName: 'shared_sessions' | 'permission_debug_sessions') {
  const db = new DatabaseSync(sqlitePath)
  const row = db.prepare(`select count(*) as count from ${tableName}`).get() as { count: number }
  db.close()
  return row.count
}

function createAccount(
  username: string,
  options: { password?: string; status?: 'active' | 'disabled'; isPlatformAdmin?: boolean } = {},
) {
  return repository.createAccount({
    username,
    passwordHash: hashPassword(options.password ?? 'correct-password'),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
  })
}

function createUnserializedRepository() {
  return createRepository({
    sqlitePath,
    // These tests exercise the repository CAS/compensation defence against a
    // legacy or otherwise non-cooperating process that does not take the lock.
    adminOperationLock: {
      runExclusive: (operation) => operation(),
      close() {},
    },
  })
}

async function login(agent: request.Agent, username: string, password = 'correct-password') {
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
}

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
  it('uses password CAS so an admin reset cannot be overwritten by an in-flight self-service change', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator', { password: 'old-password' })
    const authenticationStarted = deferred()
    const releaseAuthentication = deferred()
    let delayAuthentication = false
    const delayedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'authenticateAccount') {
          return async (username: string, password: string) => {
            const account = await source.authenticateAccount(username, password)
            if (delayAuthentication && username === 'operator' && password === 'old-password') {
              authenticationStarted.resolve()
              await releaseAuthentication.promise
            }
            return account
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const app = createApp(delayedRepository)
    const admin = request.agent(await testServerRegistry.listen(app))
    const operator = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    await login(operator, 'operator', 'old-password')
    delayAuthentication = true

    const ownPasswordRequest = operator
      .post('/api/auth/password')
      .send({ currentPassword: 'old-password', newPassword: 'OperatorPass123' })
      .then((response) => response)
    await authenticationStarted.promise
    let resetSettled = false
    const resetRequest = admin
      .post(`/api/passauth/accounts/${target.id}/password-reset`)
      .send({ newPassword: 'AdminReset123', confirmation: 'operator' })
      .then((response) => {
        resetSettled = true
        return response
      })
    try {
      await vi.waitFor(() => {
        expect(resetSettled).toBe(true)
      }, { interval: 10, timeout: 5_000 })
    } finally {
      releaseAuthentication.resolve()
    }

    const [ownResponse, resetResponse] = await Promise.all([ownPasswordRequest, resetRequest])
    expect(ownResponse.status).toBe(409)
    expect(ownResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
    expect(resetResponse.status).toBe(200)
    expect(await verifyPassword('AdminReset123', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(true)
    expect(await verifyPassword('OperatorPass123', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(false)
  })

  it('rejects a stale own-password CAS across independent repository connections', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator', { password: 'old-password' })
    const independentRepository = createRepository({ sqlitePath })
    const authenticationStarted = deferred()
    const releaseAuthentication = deferred()
    let delayAuthentication = false
    const delayedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'authenticateAccount') {
          return async (username: string, password: string) => {
            const account = await source.authenticateAccount(username, password)
            if (delayAuthentication && username === 'operator' && password === 'old-password') {
              authenticationStarted.resolve()
              await releaseAuthentication.promise
            }
            return account
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })

    try {
      const operatorApp = createApp(delayedRepository)
      const adminApp = createApp(independentRepository)
      const operator = request.agent(await testServerRegistry.listen(operatorApp))
      const admin = request.agent(await testServerRegistry.listen(adminApp))
      await login(operator, 'operator', 'old-password')
      await login(admin, 'admin')
      delayAuthentication = true

      const ownPasswordRequest = operator
        .post('/api/auth/password')
        .send({ currentPassword: 'old-password', newPassword: 'OperatorPass123' })
        .then((response) => response)
      await authenticationStarted.promise
      await admin
        .post(`/api/passauth/accounts/${target.id}/password-reset`)
        .send({ newPassword: 'AdminReset123', confirmation: 'operator' })
        .expect(200)
      releaseAuthentication.resolve()

      const ownResponse = await ownPasswordRequest
      expect(ownResponse.status).toBe(409)
      expect(ownResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(await verifyPassword('AdminReset123', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(true)
      expect(await verifyPassword('OperatorPass123', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(false)
    } finally {
      independentRepository.close()
    }
  })

  it('does not create a login session from credentials reset by another repository connection', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator', { password: 'old-password' })
    const independentRepository = createRepository({ sqlitePath })
    const authenticationStarted = deferred()
    const releaseAuthentication = deferred()
    let delayAuthentication = false
    const delayedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'authenticateAccount') {
          return async (username: string, password: string) => {
            const account = await source.authenticateAccount(username, password)
            if (delayAuthentication && username === 'operator') {
              authenticationStarted.resolve()
              await releaseAuthentication.promise
            }
            return account
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })

    try {
      const operatorApp = createApp(delayedRepository, { sessionCookieName: 'operator_session' })
      const adminApp = createApp(independentRepository)
      const admin = request.agent(await testServerRegistry.listen(adminApp))
      await login(admin, 'admin')
      delayAuthentication = true

      const staleLogin = request(await testServerRegistry.listen(operatorApp))
        .post('/api/auth/login')
        .send({ username: 'operator', password: 'old-password' })
        .then((response) => response)
      await authenticationStarted.promise
      await admin
        .post(`/api/passauth/accounts/${target.id}/password-reset`)
        .send({ newPassword: 'AdminReset123', confirmation: 'operator' })
        .expect(200)
      releaseAuthentication.resolve()

      const response = await staleLogin
      expect(response.status).toBe(409)
      expect(response.headers['set-cookie']).toBeUndefined()
      expect(await verifyPassword('AdminReset123', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(true)
    } finally {
      independentRepository.close()
    }
  })

  it('rolls back login session creation when the success audit cannot be written', async () => {
    createAccount('operator')
    installAuditFailure('login_success')
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })

    const response = await request(await testServerRegistry.listen(app))
      .post('/api/auth/login')
      .send({ username: 'operator', password: 'correct-password' })
      .expect(500)

    expect(response.body).toEqual({ message: 'PassAuth 服务异常' })
    expect(response.headers['set-cookie']).toBeUndefined()
    expect(countRows('shared_sessions')).toBe(0)
  })

  it('rolls back account creation when its audit cannot be written', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    installAuditFailure('create_shared_account')

    await admin
      .post('/api/passauth/accounts')
      .send({ username: 'operator', accountType: 'standard' })
      .expect(500)

    expect(repository.getAccountByUsername('operator')).toBeNull()
  })

  it('rolls back own password changes and session revocation when the audit cannot be written', async () => {
    const account = createAccount('operator', { password: 'old-password' })
    const app = createApp(repository)
    const operator = request.agent(await testServerRegistry.listen(app))
    await login(operator, 'operator', 'old-password')
    const sessionCount = countRows('shared_sessions')
    installAuditFailure('change_own_shared_password')

    await operator
      .post('/api/auth/password')
      .send({ currentPassword: 'old-password', newPassword: 'NewPassword123' })
      .expect(500)

    expect(await verifyPassword('old-password', repository.getAccountById(account.id)?.passwordHash ?? '')).toBe(true)
    expect(await verifyPassword('NewPassword123', repository.getAccountById(account.id)?.passwordHash ?? '')).toBe(false)
    expect(countRows('shared_sessions')).toBe(sessionCount)
    await operator.get('/api/auth/me').expect(200)
  })

  it.each([
    ['password-reset', 'reset_shared_account_password'],
    ['temporary-password', 'generate_shared_account_temporary_password'],
  ] as const)('rolls back %s credentials and session revocation when the audit cannot be written', async (route, action) => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator', { password: 'old-password' })
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    const operator = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    await login(operator, 'operator', 'old-password')
    const sessionCount = countRows('shared_sessions')
    installAuditFailure(action)

    const mutation = admin.post(`/api/passauth/accounts/${target.id}/${route}`)
    if (route === 'password-reset') {
      mutation.send({ newPassword: 'NewPassword123', confirmation: 'operator' })
    } else {
      mutation.send({})
    }
    await mutation.expect(500)

    expect(await verifyPassword('old-password', repository.getAccountById(target.id)?.passwordHash ?? '')).toBe(true)
    expect(repository.getAccountById(target.id)?.mustChangePassword).toBe(false)
    expect(countRows('shared_sessions')).toBe(sessionCount)
    await operator.get('/api/auth/me').expect(200)
  })

  it('rolls back status, session revocation, role labels, and module grants when their audits fail', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => ({
          authUserId,
          id: 'formdesk-profile',
          username: input.username,
          displayName: input.displayName,
          customerIds: [],
          updatedAt: '2026-07-10T00:00:00.000Z',
        }),
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    const operator = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    await login(operator, 'operator')

    installAuditFailure('update_shared_account_status')
    await admin
      .patch(`/api/passauth/accounts/${target.id}/status`)
      .send({ status: 'disabled', confirmation: 'operator' })
      .expect(500)
    expect(repository.getAccountById(target.id)?.status).toBe('active')
    await operator.get('/api/auth/me').expect(200)

    installAuditFailure('update_platform_role_label')
    await admin
      .put(`/api/passauth/accounts/${target.id}/platform-role-label`)
      .send({ roleLabel: '值班管理员' })
      .expect(500)
    expect(repository.getAccountById(target.id)?.platformRoleLabel).toBe('')

    installAuditFailure('update_module_grant')
    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(500)
    expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(false)

    repository.setModuleGrant(target.id, 'stoka', false, '旧备注')
    installAuditFailure('update_module_role_label')
    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/stoka/role-label`)
      .send({ roleLabel: '新显示备注' })
      .expect(500)
    expect(repository.getModuleGrant(target.id, 'stoka')).toEqual({
      accountId: target.id,
      moduleKey: 'stoka',
      enabled: false,
      roleLabel: '旧备注',
    })
  })

  it('rolls back permission-debug session replacement when its audit cannot be written', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'stoka', true)
    const app = createApp(repository, {
      moduleAdminClient: {
        getStokaPermissions: async () => ({
          profile: { status: 'active' },
          rolePermissions: [],
          customers: [],
        }),
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    installAuditFailure('start_permission_debug_session')

    const response = await admin
      .post(`/api/passauth/accounts/${target.id}/permission-debug/stoka`)
      .send({})
      .expect(500)

    expect(String(response.headers['set-cookie'] ?? '')).not.toContain('passauth_debug_stoka=')
    expect(countRows('permission_debug_sessions')).toBe(0)
  })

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
    let releaseTimer: ReturnType<typeof setTimeout> | undefined

    try {
      const firstMutation = admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'first-profile-change' })
        .then((response) => response)
      await profileStarted.promise

      releaseTimer = setTimeout(releaseProfile.resolve, 90)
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
      expect(elapsedMs).toBeLessThan(75)
      expect(boundedRepository.getAccountById(target.id)?.status).toBe('active')

      expect((await firstMutation).status).toBe(200)
      await admin
        .patch(`/api/passauth/accounts/${target.id}/status`)
        .send({ status: 'disabled', confirmation: target.username })
        .expect(200)
      expect(boundedRepository.getAccountById(target.id)?.status).toBe('disabled')
    } finally {
      if (releaseTimer !== undefined) clearTimeout(releaseTimer)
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

  it('serializes profile and status mutations for the same account', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const release = deferred()
    let forward = true
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (forward) {
            forward = false
            profileStarted.resolve()
            await release.promise
            throw new ModuleAdminHttpError(502, 'credential=secret remote failure')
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

    const profileRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'new-name' })
      .then((response) => response)
    await profileStarted.promise
    let statusSettled = false
    const statusRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/status`)
      .send({ status: 'disabled', confirmation: 'operator' })
      .then((response) => {
        statusSettled = true
        return response
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(statusSettled).toBe(false)
    release.resolve()

    const [profileResponse, statusResponse] = await Promise.all([profileRequest, statusRequest])
    expect(profileResponse.status).toBe(502)
    expect(statusResponse.status).toBe(200)
    expect(repository.getAccountById(target.id)?.status).toBe('disabled')
  })

  it('queues module grants behind profile changes and re-reads the target account', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'stoka', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const calls: Array<{ moduleKey: string; displayName: string }> = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'stoka', displayName: input.displayName })
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            profile: {
              authUserId,
              id: `stoka-${authUserId}`,
              username: input.username,
              displayName: input.displayName,
              role: 'dashboard_viewer',
              status: 'active',
              modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
              updatedAt: '2026-07-10T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'formdesk', displayName: input.displayName })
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
      .send({ displayName: '新显示名' })
      .then((response) => response)
    await profileStarted.promise
    let grantSettled = false
    const grantRequest = admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .then((response) => {
        grantSettled = true
        return response
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(grantSettled).toBe(false)
    releaseProfile.resolve()

    const [profileResponse, grantResponse] = await Promise.all([profileRequest, grantRequest])
    expect(profileResponse.status).toBe(200)
    expect(grantResponse.status).toBe(200)
    expect(calls).toEqual([
      { moduleKey: 'stoka', displayName: '新显示名' },
      { moduleKey: 'stoka', displayName: '新显示名' },
      { moduleKey: 'formdesk', displayName: '新显示名' },
      { moduleKey: 'formdesk', displayName: '新显示名' },
    ])
  })

  it('serializes a display-label update behind a cross-app grant revoke and preserves the revoke', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true, '旧备注')
    const independentRepository = createRepository({ sqlitePath })
    const revokeStarted = deferred()
    const releaseRevoke = deferred()
    const delayedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'setModuleGrantWithAudit') {
          return async (...args: Parameters<PlatformRepository['setModuleGrantWithAudit']>) => {
            const [, moduleKey, enabled] = args
            if (moduleKey === 'formdesk' && !enabled) {
              revokeStarted.resolve()
              await releaseRevoke.promise
            }
            return source.setModuleGrantWithAudit(...args)
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const revokeApp = createApp(delayedRepository)
    const labelApp = createApp(independentRepository)
    const revokeAdmin = request.agent(await testServerRegistry.listen(revokeApp))
    const labelAdmin = request.agent(await testServerRegistry.listen(labelApp))
    await login(revokeAdmin, 'admin')
    await login(labelAdmin, 'admin')

    try {
      const revokeRequest = revokeAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: false, confirmation: 'operator' })
        .then((response) => response)
      await revokeStarted.promise

      let labelSettled = false
      const labelRequest = labelAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
        .send({ roleLabel: '新显示备注' })
        .then((response) => {
          labelSettled = true
          return response
        })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(labelSettled).toBe(false)

      releaseRevoke.resolve()
      const [revokeResponse, labelResponse] = await Promise.all([revokeRequest, labelRequest])
      expect(revokeResponse.status).toBe(200)
      expect(labelResponse.status).toBe(200)
      expect(labelResponse.body.grant).toEqual({
        accountId: target.id,
        moduleKey: 'formdesk',
        enabled: false,
        roleLabel: '新显示备注',
      })
      expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual(labelResponse.body.grant)
      expect(repository.listAuditLogs().filter((log) =>
        log.targetAccountId === target.id &&
        (log.action === 'update_module_grant' || log.action === 'update_module_role_label')
      ).map((log) => log.action)).toEqual([
        'update_module_grant',
        'update_module_role_label',
      ])
    } finally {
      releaseRevoke.resolve()
      independentRepository.close()
    }
  })

  it('rejects a profile commit when an independent app changes the enabled-grant snapshot', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'stoka', true)
    const independentRepository = createUnserializedRepository()
    const profileForwardStarted = deferred()
    const releaseProfileForward = deferred()
    const remoteProfiles = new Map<string, string>([
      ['stoka', 'old-display'],
      ['formdesk', 'old-display'],
    ])
    const profileApp = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteProfiles.set('stoka', input.displayName)
          if (input.displayName === 'profile-new') {
            profileForwardStarted.resolve()
            await releaseProfileForward.promise
          }
          return {
            profile: {
              authUserId,
              id: `stoka-${authUserId}`,
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-07-10T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
      } as never,
    })
    const grantApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteProfiles.set('formdesk', input.displayName)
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
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    await login(profileAdmin, 'admin')
    await login(grantAdmin, 'admin')

    try {
      const profileRequest = profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .then((response) => response)
      await profileForwardStarted.promise

      await grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: true })
        .expect(200)
      releaseProfileForward.resolve()

      const profileResponse = await profileRequest
      expect(profileResponse.status).toBe(409)
      expect(profileResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('old-display')
      expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(true)
      expect(remoteProfiles).toEqual(new Map([
        ['stoka', 'old-display'],
        ['formdesk', 'old-display'],
      ]))
    } finally {
      releaseProfileForward.resolve()
      independentRepository.close()
    }
  })

  it('rejects a profile commit when an independent app changes an enabled grant role label', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'stoka', true, 'old-role')
    const independentRepository = createUnserializedRepository()
    const profileForwardStarted = deferred()
    const releaseProfileForward = deferred()
    let remoteDisplayName = 'old-display'
    const stokaResult = (authUserId: string, input: StokaProfileProvisionInput) => ({
      profile: {
        authUserId,
        id: `stoka-${authUserId}`,
        username: input.username,
        displayName: input.displayName,
        role: input.defaultRole,
        status: 'active',
        modulePermissions: { mode: 'role-only' as const, role: input.defaultRole, permissions: [] },
        updatedAt: '2026-07-10T00:00:00.000Z',
      },
      rolePermissions: [],
    })
    const profileApp = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          if (input.displayName === 'profile-new') {
            profileForwardStarted.resolve()
            await releaseProfileForward.promise
          }
          return stokaResult(authUserId, input)
        },
      } as never,
    })
    const grantApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          return stokaResult(authUserId, input)
        },
      } as never,
    })
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    await login(profileAdmin, 'admin')
    await login(grantAdmin, 'admin')

    try {
      const profileRequest = profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .then((response) => response)
      await profileForwardStarted.promise

      await grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/stoka`)
        .send({ enabled: true, roleLabel: 'new-role' })
        .expect(200)
      releaseProfileForward.resolve()

      const profileResponse = await profileRequest
      expect(profileResponse.status).toBe(409)
      expect(repository.getAccountById(target.id)?.displayName).toBe('old-display')
      expect(repository.getModuleGrant(target.id, 'stoka').roleLabel).toBe('new-role')
      expect(remoteDisplayName).toBe('old-display')
    } finally {
      releaseProfileForward.resolve()
      independentRepository.close()
    }
  })

  it('rejects a grant commit when an independent app changes the target profile', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    const independentRepository = createUnserializedRepository()
    const grantForwardStarted = deferred()
    const releaseGrantForward = deferred()
    let remoteDisplayName = 'old-display'
    const grantApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          if (input.displayName === 'old-display') {
            grantForwardStarted.resolve()
            await releaseGrantForward.promise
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
    const profileApp = createApp(independentRepository)
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    await login(grantAdmin, 'admin')
    await login(profileAdmin, 'admin')

    try {
      const grantRequest = grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: true })
        .then((response) => response)
      await grantForwardStarted.promise

      await profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .expect(200)
      releaseGrantForward.resolve()

      const grantResponse = await grantRequest
      expect(grantResponse.status).toBe(409)
      expect(grantResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('profile-new')
      expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(false)
      expect(remoteDisplayName).toBe('profile-new')
    } finally {
      releaseGrantForward.resolve()
      independentRepository.close()
    }
  })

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
    ['permission-debug launch', 'permission-debug'],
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

  it('maps a concurrent duplicate username insertion to a stable conflict response', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const payload = { username: 'duplicate-user', accountType: 'standard' }
    const responses = await Promise.all([
      admin.post('/api/passauth/accounts').send(payload),
      admin.post('/api/passauth/accounts').send(payload),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.status === 409)?.body).toEqual({ message: '账号用户名已存在' })
    expect(repository.listAccounts().filter((account) => account.username === 'duplicate-user')).toHaveLength(1)
  })

  it('returns a non-retryable commit-outcome-unknown response and poisons the repository', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create table commit_fault_parent(id text primary key);
      create table commit_fault_child(
        parent_id text references commit_fault_parent(id) deferrable initially deferred
      );
      create trigger fail_role_label_commit
      after insert on platform_audit_logs
      when new.action = 'update_platform_role_label'
      begin
        insert into commit_fault_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/platform-role-label`)
      .send({ roleLabel: '值班管理员' })
      .expect(500)

    expect(response.body).toEqual({
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
    await admin.get('/api/passauth/accounts').expect(503, {
      message: 'PassAuth 数据服务暂不可用，请联系管理员检查服务状态',
      code: 'PASSAUTH_REPOSITORY_POISONED',
      retryable: false,
    })
    expect(() => repository.listAccounts()).toThrow()
  })

  it('does not read or repair after a module-grant commit outcome becomes unknown', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    let commitOutcomeUnknown = false
    let postUnknownReads = 0
    const trackedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'setModuleGrantWithAudit') {
          return (...args: Parameters<PlatformRepository['setModuleGrantWithAudit']>) => {
            try {
              return source.setModuleGrantWithAudit(...args)
            } catch (error) {
              if (error instanceof PlatformCommitOutcomeUnknownError) commitOutcomeUnknown = true
              throw error
            }
          }
        }
        if (property === 'getAccountById' || property === 'getProfileSyncTarget') {
          const method = Reflect.get(source, property) as (...args: unknown[]) => unknown
          return (...args: unknown[]) => {
            if (commitOutcomeUnknown) postUnknownReads += 1
            return Reflect.apply(method, source, args)
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const remoteCalls: string[] = []
    const app = createApp(trackedRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(input.displayName)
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
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create table grant_commit_parent(id text primary key);
      create table grant_commit_child(
        parent_id text references grant_commit_parent(id) deferrable initially deferred
      );
      create trigger grant_commit_unknown
      after insert on platform_audit_logs
      when new.action = 'update_module_grant'
      begin
        insert into grant_commit_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(500)

    expect(response.body).toEqual({
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
    expect(commitOutcomeUnknown).toBe(true)
    expect(postUnknownReads).toBe(0)
    expect(remoteCalls).toEqual(['operator'])
  })

  it('tombstones every repository entry before an injected poison-close failure', () => {
    const poisonPath = join(tempDir, 'poison-close.sqlite')
    const closeSentinel = new Error('credential=close-secret injected close failure')
    let closeAttempts = 0
    const poisonedRepository = createRepository({
      sqlitePath: poisonPath,
      closeDatabase(database) {
        closeAttempts += 1
        if (closeAttempts === 1) throw closeSentinel
        database.close()
      },
    })
    const actor = poisonedRepository.createAccount({
      username: 'poison-admin',
      passwordHash: hashPassword('poison-password'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const target = poisonedRepository.createAccount({
      username: 'poison-target',
      passwordHash: hashPassword('target-password'),
      status: 'active',
      isPlatformAdmin: false,
    })
    const faultDatabase = new DatabaseSync(poisonPath)
    faultDatabase.exec(`
      create table poison_commit_parent(id text primary key);
      create table poison_commit_child(
        parent_id text references poison_commit_parent(id) deferrable initially deferred
      );
      create trigger poison_role_label_commit
      after insert on platform_audit_logs
      when new.action = 'update_platform_role_label'
      begin
        insert into poison_commit_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    let commitError: unknown
    try {
      poisonedRepository.setPlatformRoleLabelWithAudit(target.id, '值班管理员', {
        actorAccountId: actor.id,
        targetAccountId: target.id,
        action: 'update_platform_role_label',
      })
    } catch (error) {
      commitError = error
    }

    expect(commitError).toBeInstanceOf(PlatformCommitOutcomeUnknownError)
    expect(commitError).toMatchObject({
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
      poisonCloseError: closeSentinel,
    })
    expect(JSON.stringify(commitError)).not.toContain('close-secret')
    expect(closeAttempts).toBe(1)

    const unavailableOperations = [
      () => poisonedRepository.listAccounts(),
      () => poisonedRepository.getAccountById(target.id),
      () => poisonedRepository.countActivePlatformAdmins(),
      () => poisonedRepository.createAccount({
        username: 'ghost-write',
        passwordHash: 'hash',
      }),
      () => poisonedRepository.refreshSessionToken('ghost-session'),
      () => poisonedRepository.revokeSessionToken('ghost-session'),
      () => poisonedRepository.revokeSessionsForAccount(target.id),
      () => poisonedRepository.setAccountStatus(target.id, 'disabled'),
    ]
    for (const operation of unavailableOperations) {
      expect(operation).toThrow(PlatformRepositoryUnavailableError)
      try {
        operation()
      } catch (error) {
        expect(error).toMatchObject({ code: 'PASSAUTH_REPOSITORY_POISONED', retryable: false })
      }
    }
    const publicMethodNames = Object.keys(poisonedRepository).filter((name) => name !== 'close')
    expect(publicMethodNames.length).toBeGreaterThan(20)
    for (const methodName of publicMethodNames) {
      const method = Reflect.get(poisonedRepository, methodName) as (...args: unknown[]) => unknown
      expect(() => Reflect.apply(method, poisonedRepository, [])).toThrow(PlatformRepositoryUnavailableError)
    }

    poisonedRepository.close()
    expect(closeAttempts).toBe(2)
    const verificationDatabase = new DatabaseSync(poisonPath)
    expect((verificationDatabase.prepare(
      'select platform_display_label from shared_accounts where id = ?',
    ).get(target.id) as { platform_display_label: string }).platform_display_label).toBe('')
    verificationDatabase.close()
  })

  it('preserves the module status and emits sanitized evidence when compensated sync audit persistence fails', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('sync_shared_account_profile_failed')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'sensitive-new-display') {
            throw new ModuleAdminHttpError(502, 'credential=forward-secret')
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

    try {
      await login(admin, 'admin')
      const response = await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(502)

      expect(response.body).toEqual({ message: '模块服务请求失败' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('operator')
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_sync_failure_audit_unavailable',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'module_sync',
        category: 'audit_unavailable',
        status: 502,
      })
      expect(serializedEvent).not.toContain('forward-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('emits sanitized evidence when a compensated platform rejection audit cannot be persisted', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('update_shared_account_profile')
    installAuditFailure('sync_shared_account_profile_failed')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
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
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(500)

      expect(repository.getAccountById(target.id)?.displayName).toBe('operator')
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_sync_failure_audit_unavailable',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_transaction',
        category: 'audit_unavailable',
        status: 500,
      })
      expect(serializedEvent).not.toContain('secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('externally logs sanitized evidence when final-rejection compensation and reconciliation audit both fail', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('update_shared_account_profile')
    installAuditFailure('sync_shared_account_profile_reconciliation_required')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'operator') {
            throw new ModuleAdminHttpError(502, 'credential=compensation-secret')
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

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(503)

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
      expect(serializedEvent).not.toContain('compensation-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('externally logs sanitized evidence when module-sync compensation and reconciliation audit both fail', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    repository.setModuleGrant(target.id, 'stoka', true)
    installAuditFailure('sync_shared_account_profile_reconciliation_required')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'operator') {
            throw new ModuleAdminHttpError(502, 'credential=formdesk-compensation-secret')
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
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          if (input.displayName === 'sensitive-new-display') {
            throw new ModuleAdminHttpError(502, 'credential=stoka-forward-secret')
          }
          return {
            profile: {
              authUserId,
              id: `stoka-${authUserId}`,
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-07-10T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(503)

      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk', 'stoka'],
        stage: 'module_sync',
        category: 'reconciliation_required',
        status: 503,
      })
      expect(serializedEvent).not.toContain('compensation-secret')
      expect(serializedEvent).not.toContain('forward-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('logs reconciliation evidence without compensation after a profile commit outcome becomes unknown', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const remoteDisplayNames: string[] = []
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayNames.push(input.displayName)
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

    try {
      await login(admin, 'admin')
      const faultDatabase = new DatabaseSync(sqlitePath)
      faultDatabase.exec(`
        create table profile_commit_parent(id text primary key);
        create table profile_commit_child(
          parent_id text references profile_commit_parent(id) deferrable initially deferred
        );
        create trigger profile_commit_unknown
        after insert on platform_audit_logs
        when new.action = 'update_shared_account_profile'
        begin
          insert into profile_commit_child(parent_id) values('missing-parent');
        end;
      `)
      faultDatabase.close()

      const response = await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(500)

      expect(response.body).toEqual({
        message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
        code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
        retryable: false,
      })
      expect(remoteDisplayNames).toEqual(['sensitive-new-display'])
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_commit_outcome_unknown',
        category: 'reconciliation_required',
        status: 500,
        code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      })
      expect(serializedEvent).not.toContain('sensitive-new-display')
      expect(serializedEvent).not.toContain('credential=')
    } finally {
      consoleError.mockRestore()
    }
  })
})
