import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { evaluatePassword } from '@trada/shared/passwordPolicy'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'
import {
  ModuleAdminHttpError,
  type ModuleProfileProvisionInput,
  type StokaProfileProvisionInput,
} from '../../server/moduleAdminClient'

let tempDir = ''
let repository: PlatformRepository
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

beforeEach(async () => {
  await createTestRepository()
})

afterEach(async () => {
  await servers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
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

  it('aggregates module-owned business permissions for the selected shared account', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async (authUserId) => ({
          profile: {
            authUserId,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: ['customer-a'],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [
            { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
            { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
          ],
        }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected update')
        },
        getStokaPermissions: async (authUserId) => ({
          rolePermissions: [
            {
              role: 'planner',
              label: '内部计划员',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
          ],
          profile: {
            authUserId,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: {
              mode: 'role-only',
              role: 'planner',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        }),
        setStokaRole: async () => {
          throw new Error('unexpected update')
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        ok: true,
        data: {
          profile: {
            authUserId: operator.id,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: ['customer-a'],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [
            { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
            { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
          ],
        },
      },
      stoka: {
        ok: true,
        data: {
          rolePermissions: [
            {
              role: 'planner',
              label: '内部计划员',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
          ],
          profile: {
            authUserId: operator.id,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: {
              mode: 'role-only',
              role: 'planner',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        },
      },
      seal: {
        ok: false,
        error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
      },
      richer: {
        ok: false,
        error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
      },
    })
  })

  it('passes target platform-admin context and exposes locked module administrator permissions', async () => {
    await createAccount('root', { isPlatformAdmin: true })
    const targetAdmin = await createAccount('admin-target', { isPlatformAdmin: true })
    const contexts: unknown[] = []
    const provisionedModules: string[] = []
    const permissionState = () => ({
      catalog: [{ key: 'documents.read', label: '查看单据', group: '单据' }],
      role: 'admin',
      roleLabel: '管理员',
      roleDefaultPermissionKeys: ['documents.read'],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: ['documents.read'],
      locked: true,
    })
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async () => {
          provisionedModules.push('formdesk')
          return {} as never
        },
        getFormDeskPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'formdesk', authUserId, context })
          return {
            profile: null,
            customers: [],
            pagePermissions: permissionState(),
          }
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        provisionStokaProfile: async () => {
          provisionedModules.push('stoka')
          return {} as never
        },
        getStokaPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'stoka', authUserId, context })
          return {
            profile: null,
            rolePermissions: [],
            customers: [],
            customerScope: { customerIds: [], locked: true },
            pagePermissions: permissionState(),
          }
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
        provisionSealProfile: async () => {
          provisionedModules.push('seal')
          return {} as never
        },
        getSealPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'seal', authUserId, context })
          return {
            profile: null,
            pagePermissions: permissionState(),
          }
        },
        provisionRicherProfile: async () => {
          provisionedModules.push('richer')
          return {} as never
        },
        getRicherPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'richer', authUserId, context })
          return { profile: null, effectiveRole: 'admin' }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'root')
    const response = await admin.get(`/api/passauth/accounts/${targetAdmin.id}/business-permissions`).expect(200)

    expect(contexts).toEqual([
      { moduleKey: 'formdesk', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'stoka', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'seal', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'richer', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
    ])
    expect(provisionedModules).toEqual(['formdesk', 'stoka', 'seal', 'richer'])
    expect(response.body.formdesk.data.pagePermissions.locked).toBe(true)
    expect(response.body.stoka.data.pagePermissions.locked).toBe(true)
    expect(response.body.stoka.data.customerScope.locked).toBe(true)
    expect(response.body.seal.data.pagePermissions.locked).toBe(true)
  })

  it('rejects module business-permission mutations for platform-admin targets', async () => {
    await createAccount('root', { isPlatformAdmin: true })
    const targetAdmin = await createAccount('admin-target', { isPlatformAdmin: true })
    const calls: unknown[] = []
    const pagePermissions = {
      catalog: [],
      role: 'admin',
      roleLabel: '管理员',
      roleDefaultPermissionKeys: [],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: [],
      locked: false,
    }
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [], pagePermissions }),
        setFormDeskCustomerPermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.customer-permissions' })
          return { authUserId, customerIds: ['customer-a'] }
        },
        setFormDeskRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.role' })
          return { profile: { authUserId, role: 'admin' }, pagePermissions }
        },
        setFormDeskPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.page-permissions' })
          return { pagePermissions }
        },
        getStokaPermissions: async () => ({
          profile: null,
          rolePermissions: [],
          customers: [],
          customerScope: { customerIds: [], locked: false },
          pagePermissions,
        }),
        setStokaRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.role' })
          return { profile: { authUserId, role: 'dashboard_viewer', status: 'inactive' } }
        },
        setStokaDefaultManagedCustomers: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.default-managed-customers' })
          return { authUserId, defaultManagedCustomerIds: ['CUST-001'] }
        },
        setStokaCustomerScope: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.customer-scope' })
          return { customerScope: { customerIds: ['CUST-001'], locked: false } }
        },
        setStokaPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.page-permissions' })
          return { pagePermissions }
        },
        getSealPermissions: async () => ({ profile: null, pagePermissions }),
        setSealRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'seal.role' })
          return { profile: { authUserId, role: 'operator' }, pagePermissions }
        },
        setSealPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'seal.page-permissions' })
          return { pagePermissions }
        },
        setRicherRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'richer.role' })
          return { profile: { authUserId, role: 'sales', status: 'active' }, effectiveRole: 'sales' }
        },
        setRicherPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'richer.page-permissions' })
          return { pagePermissions }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'root')

    const requests = [
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/customer-permissions`,
        body: { customerIds: ['customer-a'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/role`,
        body: { role: 'admin', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/page-permissions`,
        body: { allowKeys: ['documents.export'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/role`,
        body: { role: 'dashboard_viewer', status: 'inactive', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/default-managed-customers`,
        body: { customerIds: ['CUST-001'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/customer-scope`,
        body: { customerIds: ['CUST-001'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/page-permissions`,
        body: { allowKeys: ['inventory.write'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/seal/role`,
        body: { role: 'operator', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/seal/page-permissions`,
        body: { allowKeys: ['cases.read'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/richer/role`,
        body: { role: 'sales', status: 'active', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/richer/page-permissions`,
        body: { allowKeys: ['settlements.manage'], denyKeys: [], confirmation: 'admin-target' },
      },
    ]

    for (const { path, body } of requests) {
      await admin.put(path).send(body).expect(409)
    }
    expect(calls).toEqual([])
  })

  it('returns module-level business permission errors without hiding the healthy module', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({
          profile: null,
          customers: [{ id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' }],
        }),
        getStokaPermissions: async () => {
          throw Object.assign(new Error('credential=secret leaked by Stoka'), { status: 503 })
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body.formdesk).toEqual({
      ok: true,
      data: {
        profile: null,
        customers: [{ id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' }],
      },
    })
    expect(response.body.stoka).toEqual({
      ok: false,
      error: {
        status: 502,
        message: '模块服务请求失败',
        category: 'connection',
      },
    })
    expect(response.body.seal).toEqual({
      ok: false,
      error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
    })
    expect(response.body.richer).toEqual({
      ok: false,
      error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
    })
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
  })

  it('returns per-module unconfigured results when module permission management is not configured', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        ok: false,
        error: { status: 503, message: 'FormDesk 模块权限管理未配置', category: 'unconfigured' },
      },
      stoka: {
        ok: false,
        error: { status: 503, message: 'Stoka 模块权限管理未配置', category: 'unconfigured' },
      },
      seal: {
        ok: false,
        error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
      },
      richer: {
        ok: false,
        error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
      },
    })
  })

  it('provisions module-local profiles when a shared module grant is enabled', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '运营账号' })
    const inventoryUpdater = await createAccount('AAstar', { displayName: 'AAstar' })
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'formdesk', authUserId, input })
          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          calls.push({ moduleKey: 'stoka', authUserId, input })
          return {
            profile: {
              authUserId,
              id: 'sk-operator',
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin.put(`/api/passauth/accounts/${operator.id}/module-grants/formdesk`).send({ enabled: true }).expect(200)
    await admin.put(`/api/passauth/accounts/${operator.id}/module-grants/stoka`).send({ enabled: true }).expect(200)
    await admin.put(`/api/passauth/accounts/${inventoryUpdater.id}/module-grants/stoka`).send({ enabled: true }).expect(200)

    expect(calls).toEqual([
      {
        moduleKey: 'formdesk',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'formdesk',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          defaultRole: 'dashboard_viewer',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          defaultRole: 'dashboard_viewer',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: inventoryUpdater.id,
        input: {
          username: 'AAstar',
          displayName: 'AAstar',
          defaultRole: 'upstream_china',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: inventoryUpdater.id,
        input: {
          username: 'AAstar',
          displayName: 'AAstar',
          defaultRole: 'upstream_china',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
    ])
    expect(repository.getModuleGrant(operator.id, 'formdesk').enabled).toBe(true)
    expect(repository.getModuleGrant(operator.id, 'stoka').enabled).toBe(true)
    expect(repository.getModuleGrant(inventoryUpdater.id, 'stoka').enabled).toBe(true)
  })

  it('summarizes module entry state from shared grants and module-local profiles', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskProfile: async () => null,
        getFormDeskPermissions: async () => {
          throw new Error('module access status should not load FormDesk customer permissions')
        },
        getStokaProfile: async () => ({
          authUserId: operator.id,
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: 'planner',
          status: 'inactive',
          modulePermissions: {
            mode: 'role-only',
            role: 'planner',
            permissions: [],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        }),
        getStokaPermissions: async () => {
          throw new Error('module access status should not load Stoka role permissions')
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(Object.keys(response.body)).toEqual(MODULE_KEYS)
    expect(response.body).toEqual({
      formdesk: {
        moduleKey: 'formdesk',
        grantEnabled: true,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'FormDesk 模块资料未初始化',
      },
      stoka: {
        moduleKey: 'stoka',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'inactive',
        canOpen: false,
        blockingReason: 'Stoka 本地状态停用，模块仍不可进入',
      },
      seal: {
        moduleKey: 'seal',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Seal 共享访问开关未打开',
      },
      expenses: {
        moduleKey: 'expenses',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Expenses 共享访问开关未打开',
      },
      richer: {
        moduleKey: 'richer',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Richer 共享访问开关未打开',
      },
      calculator: {
        moduleKey: 'calculator',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Calculator 共享访问开关未打开',
      },
      folio: {
        moduleKey: 'folio',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Folio 共享访问开关未打开',
      },
      buttercheck: {
        moduleKey: 'buttercheck',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: '为了黄油！ 共享访问开关未打开',
      },
      label: {
        moduleKey: 'label',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Label 共享访问开关未打开',
      },
    })
  })

  it('repairs enabled module grants before returning module entry state', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '运营账号' })
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    let formDeskProfileLinked = false
    let stokaProfileLinked = false
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          expect(authUserId).toBe(operator.id)
          expect(input).toMatchObject({
            username: 'operator',
            displayName: '运营账号',
            actorAuthUserId: adminAccount.id,
          })
          formDeskProfileLinked = true
          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
        getFormDeskProfile: async (authUserId) =>
          formDeskProfileLinked
            ? {
                authUserId,
                id: 'fd-operator',
                username: 'operator',
                displayName: '运营账号',
                customerIds: [],
                updatedAt: '2026-05-01T00:00:00.000Z',
              }
            : null,
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          expect(authUserId).toBe(operator.id)
          expect(input).toMatchObject({
            username: 'operator',
            displayName: '运营账号',
            defaultRole: 'dashboard_viewer',
            actorAuthUserId: adminAccount.id,
          })
          stokaProfileLinked = true
          return {
            profile: {
              authUserId,
              id: 'sk-operator',
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        getStokaProfile: async (authUserId) =>
          stokaProfileLinked
            ? {
                authUserId,
                id: 'sk-operator',
                username: 'operator',
                displayName: '运营账号',
                role: 'dashboard_viewer',
                status: 'active',
                modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
                updatedAt: '2026-05-01T00:00:00.000Z',
              }
            : null,
        getFormDeskPermissions: async () => {
          throw new Error('module access status should not load FormDesk customer permissions')
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => {
          throw new Error('module access status should not load Stoka role permissions')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(response.body).toMatchObject({
      formdesk: {
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      stoka: {
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
    })
  })

  it('falls back to business permission adapters for module access status when profile adapters are absent', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({
          profile: {
            authUserId: operator.id,
            id: 'fd-operator',
            username: 'operator',
            displayName: 'Operator',
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [],
        }),
        getStokaPermissions: async () => ({
          rolePermissions: [],
          profile: {
            authUserId: operator.id,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: {
              mode: 'role-only',
              role: 'planner',
              permissions: [],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        moduleKey: 'formdesk',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      stoka: {
        moduleKey: 'stoka',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      seal: {
        moduleKey: 'seal',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Seal 共享访问开关未打开',
      },
      expenses: {
        moduleKey: 'expenses',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Expenses 共享访问开关未打开',
      },
      richer: {
        moduleKey: 'richer',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Richer 共享访问开关未打开',
      },
      calculator: {
        moduleKey: 'calculator',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Calculator 共享访问开关未打开',
      },
      folio: {
        moduleKey: 'folio',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Folio 共享访问开关未打开',
      },
      buttercheck: {
        moduleKey: 'buttercheck',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: '为了黄油！ 共享访问开关未打开',
      },
      label: {
        moduleKey: 'label',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Label 共享访问开关未打开',
      },
    })
  })

  it('updates FormDesk customer permissions through the FormDesk internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
        setFormDeskCustomerPermissions: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            authUserId,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: input.customerIds,
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/customer-permissions`)
      .send({ customerIds: ['customer-a', 'customer-b'], confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/customer-permissions`)
      .send({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          customerIds: ['customer-a', 'customer-b'],
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      customerIds: ['customer-a', 'customer-b'],
    })
  })

  it('updates Stoka role-owned business permissions through the Stoka internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            rolePermissions: [],
            profile: {
              authUserId,
              id: 'sk-operator',
              username: 'operator',
              displayName: 'Operator',
              role: input.role,
              status: input.status ?? 'active',
              modulePermissions: { mode: 'role-only', role: input.role, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/role`)
      .send({ role: 'dashboard_viewer', confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/role`)
      .send({ role: 'dashboard_viewer', status: 'inactive', confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          role: 'dashboard_viewer',
          status: 'inactive',
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      role: 'dashboard_viewer',
      status: 'inactive',
      modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
    })
  })

  it('updates Stoka default managed customers through the Stoka internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({
          customers: [
            { id: 'CUST-001', name: '塔斯汀', status: 'active' },
            { id: 'CUST-002', name: '正新', status: 'active' },
          ],
          profile: {
            authUserId: operator.id,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'key_account',
            status: 'active',
            defaultManagedCustomerIds: [],
            modulePermissions: { mode: 'role-only', role: 'key_account', permissions: [] },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          rolePermissions: [],
        }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka role update')
        },
        setStokaDefaultManagedCustomers: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            authUserId,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'key_account',
            status: 'active',
            defaultManagedCustomerIds: input.customerIds,
            modulePermissions: { mode: 'role-only', role: 'key_account', permissions: [] },
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/default-managed-customers`)
      .send({ customerIds: ['CUST-001'], confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/default-managed-customers`)
      .send({ customerIds: ['CUST-001', 'CUST-002'], confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          customerIds: ['CUST-001', 'CUST-002'],
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
    })
  })

  it('updates per-app roles, customer scopes, and page permission overrides through module adapters', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const pagePermissions = {
      catalog: [{ key: 'documents.read', label: '查看单据', group: '单据' }],
      role: 'user',
      roleLabel: '普通用户',
      roleDefaultPermissionKeys: ['documents.read'],
      overrides: { allow: ['documents.export'], deny: ['settings.manage'] },
      effectivePermissionKeys: ['documents.read', 'documents.export'],
      locked: false,
    }
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk customer update')
        },
        setFormDeskRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'formdesk', operation: 'role', authUserId, input })
          return {
            profile: {
              authUserId,
              id: 'fd-operator',
              username: 'operator',
              displayName: 'Operator',
              role: 'admin',
              customerIds: [],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: { ...pagePermissions, role: 'admin', roleLabel: '管理员' },
          }
        },
        setFormDeskPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'formdesk', operation: 'page-permissions', authUserId, input })
          return { pagePermissions }
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [], customers: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka role update')
        },
        setStokaCustomerScope: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'stoka', operation: 'customer-scope', authUserId, input })
          return { customerScope: { customerIds: ['CUST-001'], locked: false } }
        },
        setStokaPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'stoka', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'planner', roleLabel: '内部计划员' } }
        },
        getSealPermissions: async () => ({ profile: null, pagePermissions }),
        setSealRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'seal', operation: 'role', authUserId, input })
          return {
            profile: {
              authUserId,
              username: 'operator',
              displayName: 'Operator',
              role: 'operator',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: { ...pagePermissions, role: 'operator', roleLabel: '用印员' },
          }
        },
        setSealPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'seal', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'operator', roleLabel: '用印员' } }
        },
        setRicherRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'richer', operation: 'role', authUserId, input })
          return { profile: { authUserId, role: 'finance', status: 'active' }, effectiveRole: 'finance' }
        },
        setRicherPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'richer', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'finance', roleLabel: '财务' } }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'guest', confirmation: 'wrong' })
      .expect(400)

    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'guest', confirmation: 'operator' })
      .expect(400)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'admin', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/page-permissions`)
      .send({ allowKeys: ['documents.export'], denyKeys: ['settings.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/customer-scope`)
      .send({ customerIds: ['CUST-001'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/page-permissions`)
      .send({ allowKeys: ['inventory.write'], denyKeys: ['settings.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/seal/role`)
      .send({ role: 'operator', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/seal/page-permissions`)
      .send({ allowKeys: ['cases.archive'], denyKeys: ['assets.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/richer/role`)
      .send({ role: 'finance', status: 'active', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/richer/page-permissions`)
      .send({ allowKeys: ['settlements.manage'], denyKeys: ['master_data.parties.create'], confirmation: 'operator' })
      .expect(200)

    const actor = {
      actorAuthUserId: adminAccount.id,
      actorUsername: 'admin',
      actorDisplayName: 'admin',
    }
    expect(calls).toEqual([
      {
        moduleKey: 'formdesk',
        operation: 'role',
        authUserId: operator.id,
        input: { ...actor, role: 'admin', targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'formdesk',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['documents.export'], denyKeys: ['settings.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'stoka',
        operation: 'customer-scope',
        authUserId: operator.id,
        input: { ...actor, customerIds: ['CUST-001'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'stoka',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['inventory.write'], denyKeys: ['settings.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'seal',
        operation: 'role',
        authUserId: operator.id,
        input: { ...actor, role: 'operator', targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'seal',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['cases.archive'], denyKeys: ['assets.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'richer',
        operation: 'role',
        authUserId: operator.id,
        input: {
          ...actor,
          role: 'finance',
          status: 'active',
          reason: 'PassAuth 账号中心调整管理会计角色',
          targetIsPlatformAdmin: false,
        },
      },
      {
        moduleKey: 'richer',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: {
          ...actor,
          allowKeys: ['settlements.manage'],
          denyKeys: ['master_data.parties.create'],
          targetIsPlatformAdmin: false,
        },
      },
    ])
  })
})
