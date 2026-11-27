import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { evaluatePassword } from '@trada/shared/passwordPolicy'
import { hashPassword } from '../../server/auth/password'
import { ModuleAdminHttpError, type ModuleProfileProvisionInput, type StokaProfileProvisionInput } from '../../server/moduleAdminClient'
import { createIdManagerFixture } from './idManagerFixture'

type IdManagerFixture = ReturnType<typeof createIdManagerFixture>
let fixture: IdManagerFixture
let repository: IdManagerFixture['repository']
let tempDir: IdManagerFixture['tempDir']
let createTestApp: IdManagerFixture['createTestApp']
let createAccount: IdManagerFixture['createAccount']
let login: IdManagerFixture['login']
let deferred: IdManagerFixture['deferred']

beforeEach(async () => {
  fixture = createIdManagerFixture()
  await fixture.setup()
  repository = fixture.repository
  tempDir = fixture.tempDir
  createTestApp = fixture.createTestApp
  createAccount = fixture.createAccount
  login = fixture.login
  deferred = fixture.deferred
})

afterEach(async () => {
  await fixture.cleanup()
})

describe('PassAuth account administration API', () => {
  it('allows a platform admin to list shared accounts with module grants', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getAccountDisplayName: async (authUserId: string) => (authUserId === operator.id ? '运营账号' : '管理员'),
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get('/api/passauth/accounts').expect(200)

    expect(response.body.accounts).toEqual([
      expect.objectContaining({
        id: operator.id,
        username: 'operator',
        displayName: '运营账号',
        status: 'active',
        isPlatformAdmin: false,
        grants: [
          { accountId: operator.id, moduleKey: 'formdesk', enabled: true },
          { accountId: operator.id, moduleKey: 'stoka', enabled: false },
          { accountId: operator.id, moduleKey: 'seal', enabled: false },
          { accountId: operator.id, moduleKey: 'expenses', enabled: false },
          { accountId: operator.id, moduleKey: 'richer', enabled: false },
          { accountId: operator.id, moduleKey: 'calculator', enabled: false },
          { accountId: operator.id, moduleKey: 'folio', enabled: false },
          { accountId: operator.id, moduleKey: 'buttercheck', enabled: false },
          { accountId: operator.id, moduleKey: 'label', enabled: false },
          { accountId: operator.id, moduleKey: 'pacta', enabled: false },
        ],
      }),
      expect.objectContaining({
        username: 'admin',
        isPlatformAdmin: true,
      }),
    ])
    expect(response.body.accounts[0]).not.toHaveProperty('passwordHash')
    expect(response.body.accounts[0]).not.toHaveProperty('password_hash')
  })

  it('omits the disabled legacy admin placeholder from account listings', async () => {
    await createAccount('junyu', { isPlatformAdmin: true })
    await createAccount('admin', { status: 'disabled', isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'junyu')
    const response = await admin.get('/api/passauth/accounts').expect(200)

    expect(response.body.accounts).toEqual([
      expect.objectContaining({ id: operator.id, username: 'operator' }),
      expect.objectContaining({ username: 'junyu' }),
    ])
    expect(response.body.accounts).not.toContainEqual(expect.objectContaining({ username: 'admin' }))
  })

  it('rejects non-admin account listing', async () => {
    await createAccount('operator')
    const app = await createTestApp(repository)
    const operator = request.agent(app)

    await login(operator, 'operator')

    await operator.get('/api/passauth/accounts').expect(403)
  })

  it('blocks platform admins from account management until their temporary password is changed', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    await repository.createAccount({
      username: 'temporary-admin',
      displayName: '临时管理员',
      passwordHash: hashPassword('temporary-password'),
      status: 'active',
      isPlatformAdmin: true,
      mustChangePassword: true,
    })
    await createAccount('disabled-target', { status: 'disabled' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'temporary-admin', 'temporary-password')

    await admin
      .get('/api/passauth/accounts')
      .expect(401, { message: '请先在 PassAuth 修改临时密码' })
  })

  it('returns sanitized module connection diagnostics only to platform admins', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('operator')
    const app = await createTestApp(repository, {
      moduleConnectionDiagnostics: async () => [
        {
          moduleKey: 'formdesk',
          label: 'FormDesk',
          configured: true,
          baseUrl: {
            origin: 'http://127.0.0.1:8791',
            path: '/internal/platform',
          },
          status: 'ok',
          errorCategory: null,
          message: '连接正常',
          checkedAt: '2026-05-05T00:00:00.000Z',
        },
        {
          moduleKey: 'stoka',
          label: 'Stoka',
          configured: false,
          baseUrl: {
            origin: 'http://127.0.0.1:3000',
            path: '/internal/platform',
          },
          status: 'unconfigured',
          errorCategory: 'unconfigured',
          message: 'TRADA_INTERNAL_TOKEN 未配置',
          checkedAt: '2026-05-05T00:00:00.000Z',
        },
      ],
    } as never)
    const admin = request.agent(app)
    const operator = request.agent(app)

    await login(operator, 'operator')
    await operator.get('/api/passauth/system/connections').expect(403)

    await login(admin, 'admin')
    const response = await admin.get('/api/passauth/system/connections').expect(200)

    expect(response.body.connections).toEqual([
      {
        moduleKey: 'formdesk',
        label: 'FormDesk',
        configured: true,
        baseUrl: {
          origin: 'http://127.0.0.1:8791',
          path: '/internal/platform',
        },
        status: 'ok',
        errorCategory: null,
        message: '连接正常',
        checkedAt: '2026-05-05T00:00:00.000Z',
      },
      {
        moduleKey: 'stoka',
        label: 'Stoka',
        configured: false,
        baseUrl: {
          origin: 'http://127.0.0.1:3000',
          path: '/internal/platform',
        },
        status: 'unconfigured',
        errorCategory: 'unconfigured',
        message: 'TRADA_INTERNAL_TOKEN 未配置',
        checkedAt: '2026-05-05T00:00:00.000Z',
      },
    ])
    expect(JSON.stringify(response.body)).not.toContain('internal-secret')
  })

  it('keeps module connection settings read-only from PassAuth', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put('/api/passauth/system/connections/formdesk')
      .send({ baseUrl: 'http://127.0.0.1:9999/internal/platform' })
      .expect(404)
  })

  it('creates accounts with a generated temporary password and default closed module grants', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    const response = await admin
      .post('/api/passauth/accounts')
      .send({
        username: 'operator',
        displayName: '运营账号',
        accountType: 'platform_admin',
      })
      .expect(201)

    expect(response.body.account).toEqual(
      expect.objectContaining({
        username: 'operator',
        displayName: '运营账号',
        status: 'active',
        isPlatformAdmin: true,
        mustChangePassword: true,
        grants: [
          expect.objectContaining({ moduleKey: 'formdesk', enabled: false }),
          expect.objectContaining({ moduleKey: 'stoka', enabled: false }),
          expect.objectContaining({ moduleKey: 'seal', enabled: false }),
          expect.objectContaining({ moduleKey: 'expenses', enabled: false }),
          expect.objectContaining({ moduleKey: 'richer', enabled: false }),
          expect.objectContaining({ moduleKey: 'calculator', enabled: false }),
          expect.objectContaining({ moduleKey: 'folio', enabled: false }),
          expect.objectContaining({ moduleKey: 'buttercheck', enabled: false }),
          expect.objectContaining({ moduleKey: 'label', enabled: false }),
          expect.objectContaining({ moduleKey: 'pacta', enabled: false }),
        ],
      }),
    )
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(response.body.account).not.toHaveProperty('password_hash')
    expect(response.body.credential).toEqual({
      username: 'operator',
      password: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/),
    })
    expect(await repository.authenticateAccount('operator', response.body.credential.password)).toEqual(
      expect.objectContaining({ username: 'operator' }),
    )

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'create_shared_account')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: response.body.account.id,
      }),
    )
    expect(JSON.stringify(auditLog)).not.toContain(response.body.credential.password)
  })

  it('rejects cross-origin cookie-authenticated account mutations', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .post('/api/passauth/accounts')
      .set('Origin', 'https://evil.example')
      .send({
        username: 'csrf-created-user',
        displayName: 'CSRF Created User',
        password: 'initial-password',
        accountType: 'standard',
      })
      .expect(403)

    expect(repository.getAccountByUsername('csrf-created-user')).toBeNull()
  })

  it('updates account display name and account type through PassAuth', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    const response = await admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ displayName: '运营负责人', accountType: 'platform_admin', confirmation: 'operator' })
      .expect(200)

    expect(response.body.account).toMatchObject({
      id: operator.id,
      username: 'operator',
      displayName: '运营负责人',
      isPlatformAdmin: true,
    })
    expect(repository.getAccountById(operator.id)).toMatchObject({
      displayName: '运营负责人',
      isPlatformAdmin: true,
    })

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'update_shared_account_profile')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          displayName: '运营负责人',
          isPlatformAdmin: true,
        }),
      }),
    )
  })

  it('keeps the local profile unchanged, audits failure, and compensates prior modules when synchronization fails', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '原显示名' })
    repository.setModuleGrant(operator.id, 'formdesk', true)
    repository.setModuleGrant(operator.id, 'stoka', true)
    const calls: Array<{ moduleKey: string; displayName: string; localDisplayName: string }> = []
    const remoteDisplayNames = new Map([
      ['formdesk', '原显示名'],
      ['stoka', '原显示名'],
    ])
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({
            moduleKey: 'formdesk',
            displayName: input.displayName,
            localDisplayName: repository.getAccountById(authUserId)?.displayName ?? '',
          })
          remoteDisplayNames.set('formdesk', input.displayName)
          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          calls.push({
            moduleKey: 'stoka',
            displayName: input.displayName,
            localDisplayName: repository.getAccountById(authUserId)?.displayName ?? '',
          })
          remoteDisplayNames.set('stoka', input.displayName)
          if (input.displayName === '新显示名') {
            throw new ModuleAdminHttpError(502, 'credential=secret leaked by module')
          }
          return {
            profile: {
              authUserId,
              id: 'sk-operator',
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
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected FormDesk permission update')
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [], customers: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected Stoka role update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ displayName: '新显示名' })
      .expect(502)

    expect(response.body).toEqual({ message: '模块服务请求失败' })
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
    expect(repository.getAccountById(operator.id)).toMatchObject({
      displayName: '原显示名',
      isPlatformAdmin: false,
    })
    expect(calls).toEqual([
      { moduleKey: 'formdesk', displayName: '新显示名', localDisplayName: '原显示名' },
      { moduleKey: 'stoka', displayName: '新显示名', localDisplayName: '原显示名' },
      { moduleKey: 'stoka', displayName: '原显示名', localDisplayName: '原显示名' },
      { moduleKey: 'formdesk', displayName: '原显示名', localDisplayName: '原显示名' },
    ])
    expect(remoteDisplayNames).toEqual(new Map([
      ['formdesk', '原显示名'],
      ['stoka', '原显示名'],
    ]))

    const failedAudit = repository.listAuditLogs().find((log) => log.action === 'sync_shared_account_profile_failed')
    expect(failedAudit).toEqual(expect.objectContaining({
      actorAccountId: adminAccount.id,
      targetAccountId: operator.id,
      detail: {
        attemptedModuleKeys: ['formdesk', 'stoka'],
        compensatedModuleKeys: ['stoka', 'formdesk'],
        compensationFailedModuleKeys: [],
        failedModuleKey: 'stoka',
        failureStage: 'module_sync',
        errorCategory: 'module_error',
        status: 502,
      },
    }))
    expect(JSON.stringify(failedAudit)).not.toContain('新显示名')
    expect(JSON.stringify(failedAudit)).not.toContain('credential=secret')
  })

  it('compensates every synchronized module and audits safely when the local profile transaction fails', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '原显示名' })
    repository.setModuleGrant(operator.id, 'formdesk', true)
    repository.setModuleGrant(operator.id, 'stoka', true)
    const calls: Array<{ moduleKey: string; displayName: string }> = []
    const remoteDisplayNames = new Map([
      ['formdesk', '原显示名'],
      ['stoka', '原显示名'],
    ])
    const moduleAdminClient = {
      provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
        calls.push({ moduleKey: 'formdesk', displayName: input.displayName })
        remoteDisplayNames.set('formdesk', input.displayName)
        return {
          authUserId,
          id: 'fd-operator',
          username: input.username,
          displayName: input.displayName,
          customerIds: [],
          updatedAt: '2026-07-10T00:00:00.000Z',
        }
      },
      provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
        calls.push({ moduleKey: 'stoka', displayName: input.displayName })
        remoteDisplayNames.set('stoka', input.displayName)
        return {
          profile: {
            authUserId,
            id: 'sk-operator',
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
    }
    const db = new DatabaseSync(join(tempDir, 'platform.sqlite'))
    db.exec(`
      create trigger fail_profile_update_audit
      before insert on platform_audit_logs
      when new.action = 'update_shared_account_profile'
      begin
        select raise(abort, 'credential=secret forced local audit failure');
      end;
    `)
    db.close()
    const app = await createTestApp(repository, { moduleAdminClient: moduleAdminClient as never })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ displayName: '新显示名' })
      .expect(500)

    expect(response.body).toEqual({ message: 'PassAuth 服务异常' })
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
    expect(repository.getAccountById(operator.id)).toMatchObject({ displayName: '原显示名' })
    expect(calls).toEqual([
      { moduleKey: 'formdesk', displayName: '新显示名' },
      { moduleKey: 'stoka', displayName: '新显示名' },
      { moduleKey: 'stoka', displayName: '原显示名' },
      { moduleKey: 'formdesk', displayName: '原显示名' },
    ])
    expect(remoteDisplayNames).toEqual(new Map([
      ['formdesk', '原显示名'],
      ['stoka', '原显示名'],
    ]))

    const failedAudit = repository.listAuditLogs().find((log) => log.action === 'sync_shared_account_profile_failed')
    expect(failedAudit).toEqual(expect.objectContaining({
      actorAccountId: adminAccount.id,
      targetAccountId: operator.id,
      detail: {
        attemptedModuleKeys: ['formdesk', 'stoka'],
        compensatedModuleKeys: ['stoka', 'formdesk'],
        compensationFailedModuleKeys: [],
        failedModuleKey: null,
        failureStage: 'platform_transaction',
        errorCategory: 'platform_transaction',
        status: 500,
      },
    }))
    expect(JSON.stringify(failedAudit)).not.toContain('新显示名')
    expect(JSON.stringify(failedAudit)).not.toContain('credential=secret')
  })

  it('serializes concurrent profile patches so stale compensation cannot overwrite a newer success', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '原显示名' })
    repository.setModuleGrant(operator.id, 'formdesk', true)
    const firstStarted = deferred()
    const releaseFirst = deferred()
    const secondStarted = deferred()
    const calls: string[] = []
    let firstForwardAttempt = true
    let firstSettled = false
    let remoteDisplayName = '原显示名'
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push(input.displayName)
          remoteDisplayName = input.displayName

          if (input.displayName === '旧请求' && firstForwardAttempt) {
            firstForwardAttempt = false
            firstStarted.resolve()
            await releaseFirst.promise
            firstSettled = true
            throw new ModuleAdminHttpError(504, 'credential=secret ambiguous timeout')
          }

          if (input.displayName === '新请求') {
            secondStarted.resolve()
          }

          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const firstRequest = admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ displayName: '旧请求' })
      .then((response) => response)
    await firstStarted.promise

    const secondRequest = admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ displayName: '新请求' })
      .then((response) => response)
    const secondOverlappedFirst = await Promise.race([
      secondStarted.promise.then(() => !firstSettled),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
    ])
    releaseFirst.resolve()

    const [firstResponse, secondResponse] = await Promise.all([firstRequest, secondRequest])

    expect(secondOverlappedFirst).toBe(false)
    expect(firstResponse.status).toBe(504)
    expect(firstResponse.body).toEqual({ message: '模块服务请求超时' })
    expect(secondResponse.status).toBe(200)
    expect(calls).toEqual(['旧请求', '原显示名', '新请求', '新请求'])
    expect(repository.getAccountById(operator.id)).toMatchObject({ displayName: '新请求' })
    expect(remoteDisplayName).toBe('新请求')
  })

  it('updates the PassAuth sidebar role label without changing account type', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/platform-role-label`)
      .send({ roleLabel: 'PassAuth 值班管理员' })
      .expect(200)

    expect(response.body.account).toMatchObject({
      id: operator.id,
      username: 'operator',
      isPlatformAdmin: false,
      platformRoleLabel: 'PassAuth 值班管理员',
    })
    expect(repository.getAccountById(operator.id)).toMatchObject({
      isPlatformAdmin: false,
      platformRoleLabel: 'PassAuth 值班管理员',
    })

    const accounts = await admin.get('/api/passauth/accounts').expect(200)
    expect(accounts.body.accounts).toContainEqual(
      expect.objectContaining({
        id: operator.id,
        platformRoleLabel: 'PassAuth 值班管理员',
      }),
    )

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'update_platform_role_label')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          username: 'operator',
          platformRoleLabel: 'PassAuth 值班管理员',
        }),
      }),
    )
  })

  it('rejects invalid or duplicate shared account creation', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)
    const operator = request.agent(app)

    await login(admin, 'admin')
    await login(operator, 'operator')

    await operator
      .post('/api/passauth/accounts')
      .send({ username: 'blocked' })
      .expect(403)
    await admin.post('/api/passauth/accounts').send({ username: 'x' }).expect(400)
    await admin
      .post('/api/passauth/accounts')
      .send({ username: 'new-user', password: 'caller-chosen-password' })
      .expect(400, { message: '初始密码由系统随机生成，请使用创建响应中的临时密码' })
    await admin
      .post('/api/passauth/accounts')
      .send({ username: 'normal-user', isPlatformAdmin: 'false' })
      .expect(400)
    await admin
      .post('/api/passauth/accounts')
      .send({ username: 'operator' })
      .expect(409)
  })

  it('requires exact username confirmation before an admin password reset', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { password: 'old-password' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'NewPassword123', confirmation: 'wrong-name' })
      .expect(400)
    await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'NewPassword123', confirmation: 'operator', mustChangePassword: 'false' })
      .expect(400, { message: '密码修改要求必须是布尔值' })

    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'old-password' }).expect(200)

    const resetResponse = await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'NewPassword123', confirmation: 'operator' })
      .expect(200)
    expect(resetResponse.body).toEqual(expect.objectContaining({
      ok: true,
      account: expect.objectContaining({ id: operator.id, mustChangePassword: true }),
    }))

    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'old-password' }).expect(401)
    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'NewPassword123' }).expect(200)

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'reset_shared_account_password')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          username: 'operator',
          mustChangePassword: true,
        }),
      }),
    )
  })

  it('marks admin password resets as temporary until the user changes password', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { password: 'old-password' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'TemporaryPass123', confirmation: 'operator' })
      .expect(200)

    const temporaryLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'operator', password: 'TemporaryPass123' })
      .expect(200)

    expect(temporaryLogin.body.account).toEqual(expect.objectContaining({ mustChangePassword: true }))

    const operatorAgent = request.agent(app)
    await operatorAgent.post('/api/auth/login').send({ username: 'operator', password: 'TemporaryPass123' }).expect(200)
    await operatorAgent
      .post('/api/auth/password')
      .send({ currentPassword: 'TemporaryPass123', newPassword: 'PermanentPass123' })
      .expect(200)

    const permanentLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'operator', password: 'PermanentPass123' })
      .expect(200)

    expect(permanentLogin.body.account).toEqual(expect.objectContaining({ mustChangePassword: false }))

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'change_own_shared_password')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: operator.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          username: 'operator',
          mustChangePassword: false,
        }),
      }),
    )
  })

  it('lets a platform admin choose a permanent reset password for active and disabled target accounts', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const activeTarget = await repository.createAccount({
      username: 'liangpan',
      displayName: '梁潘',
      passwordHash: hashPassword('current-password'),
      status: 'active',
      mustChangePassword: true,
    })
    const disabledTarget = await repository.createAccount({
      username: 'disabled-operator',
      passwordHash: hashPassword('current-password'),
      status: 'disabled',
      mustChangePassword: true,
    })
    const app = await createTestApp(repository, { internalToken: 'shared-tool-test-token' })
    const admin = request.agent(app)

    await login(admin, 'admin')

    const activeResponse = await admin
      .post(`/api/passauth/accounts/${activeTarget.id}/password-reset`)
      .send({ newPassword: 'NewPermanent123', mustChangePassword: false, confirmation: 'liangpan' })
      .expect(200)
    expect(activeResponse.body.account).toEqual(expect.objectContaining({
      id: activeTarget.id,
      mustChangePassword: false,
    }))

    const disabledResponse = await admin
      .post(`/api/passauth/accounts/${disabledTarget.id}/password-reset`)
      .send({ newPassword: 'NewPermanent123', mustChangePassword: false, confirmation: 'disabled-operator' })
      .expect(200)
    expect(disabledResponse.body.account).toEqual(expect.objectContaining({
      id: disabledTarget.id,
      status: 'disabled',
      mustChangePassword: false,
    }))

    const target = request.agent(app)
    await login(target, 'liangpan', 'NewPermanent123')
    await target
      .get('/internal/passauth/session-identity')
      .set('x-trada-internal-token', 'shared-tool-test-token')
      .expect(200)

    expect(repository.listAuditLogs()).toContainEqual(expect.objectContaining({
      actorAccountId: adminAccount.id,
      targetAccountId: activeTarget.id,
      action: 'reset_shared_account_password',
      detail: expect.objectContaining({ username: 'liangpan', mustChangePassword: false }),
    }))

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'disabled-operator', password: 'NewPermanent123' })
      .expect(401)
  })

  it('generates a one-time temporary password for a target account', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { password: 'old-password' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    const response = await admin.post(`/api/passauth/accounts/${operator.id}/temporary-password`).send({}).expect(200)

    expect(response.body).toEqual({
      account: expect.objectContaining({
        id: operator.id,
        username: 'operator',
        mustChangePassword: true,
      }),
      credential: {
        username: 'operator',
        password: expect.any(String),
      },
    })
    expect(evaluatePassword(response.body.credential.password).accepted).toBe(true)
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(response.body.account).not.toHaveProperty('password_hash')

    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'old-password' }).expect(401)

    const temporaryLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'operator', password: response.body.credential.password })
      .expect(200)

    expect(temporaryLogin.body.account).toEqual(expect.objectContaining({ mustChangePassword: true }))

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'generate_shared_account_temporary_password')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          username: 'operator',
          mustChangePassword: true,
        }),
      }),
    )
  })

  it('rejects an admin password reset targeting the current admin account', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true, password: 'old-password' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin', 'old-password')

    await admin
      .post(`/api/passauth/accounts/${currentAdmin.id}/password-reset`)
      .send({ newPassword: 'NewPassword123', confirmation: 'admin' })
      .expect(400)

    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'old-password' }).expect(200)
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'NewPassword123' }).expect(401)
  })

  it('rejects generated temporary password reset targeting the current admin account', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true, password: 'old-password' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin', 'old-password')

    await admin.post(`/api/passauth/accounts/${currentAdmin.id}/temporary-password`).send({}).expect(400)
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'old-password' }).expect(200)
  })

  it('allows a platform admin to disable a shared account and revoke sessions', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)
    const operatorAgent = request.agent(app)

    await login(admin, 'admin')
    await login(operatorAgent, 'operator')

    expect(repository.getAccountById(operator.id)).toMatchObject({
      id: operator.id,
      username: 'operator',
      status: 'active',
    })

    const response = await admin
      .patch(`/api/passauth/accounts/${operator.id}/status`)
      .send({ status: 'disabled', confirmation: 'operator' })
      .expect(200)

    expect(response.body.account).toMatchObject({
      id: operator.id,
      username: 'operator',
      status: 'disabled',
    })
    await operatorAgent.get('/api/auth/me').expect(200, { account: null })

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'update_shared_account_status')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: operator.id,
        detail: expect.objectContaining({
          username: 'operator',
          status: 'disabled',
        }),
      }),
    )
  })

  it('rejects self-disable for the current platform admin', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('backup-admin', { isPlatformAdmin: true })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .patch(`/api/passauth/accounts/${currentAdmin.id}/status`)
      .send({ status: 'disabled', confirmation: 'admin' })
      .expect(400)

    expect(repository.getAccountById(currentAdmin.id)?.status).toBe('active')
    await admin.get('/api/auth/me').expect(200)
  })

  it('rejects disabling the last active platform admin', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('disabled-admin', { isPlatformAdmin: true, status: 'disabled' })
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .patch(`/api/passauth/accounts/${currentAdmin.id}/status`)
      .send({ status: 'disabled', confirmation: 'admin' })
      .expect(400)

    expect(repository.getAccountById(currentAdmin.id)?.status).toBe('active')
  })

})
