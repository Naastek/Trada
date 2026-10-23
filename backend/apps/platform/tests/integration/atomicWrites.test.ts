import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { type ModuleProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { deferred, installAuditFailure, countRows, createAccount, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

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
    installAuditFailure('start_readonly_preview')

    const response = await admin
      .post(`/api/passauth/accounts/${target.id}/permission-debug/stoka`)
      .send({})
      .expect(500)

    expect(String(response.headers['set-cookie'] ?? '')).not.toContain('passauth_readonly_preview=')
    expect(countRows('readonly_preview_sessions')).toBe(0)
  })
})
