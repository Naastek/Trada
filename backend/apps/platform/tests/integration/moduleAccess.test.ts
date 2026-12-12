import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import type { PlatformModuleAccessResponseDto } from '@trada/contracts/passauth'

import { hashPassword } from '../../server/auth/password'
import { hashSessionToken } from '../../server/auth/session'
import { createApp, type CreateAppOptions } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import type { ModuleAdminClient } from '../../server/moduleAdminClient'
import { createTestServerRegistry } from '../fixtures/testServer'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()

async function createTestRepository() {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-module-access-'))
  sqlitePath = join(tempDir, 'platform.sqlite')
  repository = createRepository({ sqlitePath })
}

async function createAccount(
  username: string,
  options: {
    password?: string
    status?: 'active' | 'disabled'
    isPlatformAdmin?: boolean
    mustChangePassword?: boolean
  } = {},
) {
  return repository.createAccount({
    username,
    passwordHash: hashPassword(options.password ?? 'correct-password'),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
    mustChangePassword: options.mustChangePassword ?? false,
  })
}

async function login(agent: request.Agent, username: string, password = 'correct-password') {
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
}

function disableAccount(accountId: string) {
  const db = new DatabaseSync(sqlitePath)
  db.prepare("update shared_accounts set status = 'disabled' where id = ?").run(accountId)
  db.close()
}

function createProvisioningModuleAdminClient(provisionedModules: ModuleKey[] = []): ModuleAdminClient {
  return {
    async provisionFormDeskProfile(authUserId, input) {
      provisionedModules.push('formdesk')
      return {
        authUserId,
        id: `fd-${authUserId}`,
        username: input.username,
        displayName: input.displayName,
        customerIds: [],
        updatedAt: '2026-05-01T00:00:00.000Z',
      }
    },
    async getFormDeskPermissions(authUserId) {
      return {
        profile: {
          authUserId,
          id: `fd-${authUserId}`,
          username: `user-${authUserId}`,
          displayName: `User ${authUserId}`,
          customerIds: [],
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        customers: [],
      }
    },
    async setFormDeskCustomerPermissions() {
      throw new Error('unexpected formdesk customer permission update')
    },
    async provisionStokaProfile(authUserId, input) {
      provisionedModules.push('stoka')
      return {
        profile: {
          authUserId,
          id: `sk-${authUserId}`,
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
    async getStokaPermissions(authUserId) {
      return {
        profile: {
          authUserId,
          id: `sk-${authUserId}`,
          username: `user-${authUserId}`,
          displayName: `User ${authUserId}`,
          role: 'dashboard_viewer',
          status: 'active',
          modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        rolePermissions: [],
      }
    },
    async setStokaRole() {
      throw new Error('unexpected stoka role update')
    },
    async provisionSealProfile(authUserId, input) {
      provisionedModules.push('seal')
      return {
        authUserId,
        username: input.username,
        displayName: input.displayName,
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      }
    },
    async provisionRicherProfile(authUserId, input) {
      provisionedModules.push('richer')
      return {
        authUserId,
        id: `richer-${authUserId}`,
        displayName: input.displayName,
        role: input.targetIsPlatformAdmin ? 'admin' : input.defaultRole,
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      }
    },
    async getRicherProfile(authUserId) {
      return {
        authUserId,
        id: `richer-${authUserId}`,
        displayName: `User ${authUserId}`,
        role: 'sales',
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      }
    },
  }
}

async function createTestServer(options: Omit<CreateAppOptions, 'moduleAdminClient'> = {}) {
  return testServerRegistry.listen(createApp(repository, {
    ...options,
    moduleAdminClient: createProvisioningModuleAdminClient(),
  }))
}

beforeEach(async () => {
  await createTestRepository()
})

afterEach(async () => {
  await testServerRegistry.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth module grants', () => {
  it('allows a platform admin to open every module without explicit grants', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const admin = request.agent(app)

    await login(admin, 'admin')

    expect(repository.listModuleGrants(adminAccount.id).every((grant) => !grant.enabled)).toBe(true)

    for (const moduleKey of MODULE_KEYS) {
      await admin.get(`/internal/passauth/module-access/${moduleKey}`).expect(200, {
        access: {
          accountId: adminAccount.id,
          username: 'admin',
          displayName: 'admin',
          isPlatformAdmin: true,
          moduleKey,
        },
      })
    }

    expect(provisionedModules).toEqual(['formdesk', 'stoka', 'seal', 'richer'])
  })

  it('allows a platform admin to grant FormDesk access', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')

    const updated = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(200)

    expect(updated.body.grant).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: true,
    })

    const grants = await admin.get(`/api/passauth/accounts/${target.id}/module-grants`).expect(200)
    expect(grants.body.grants).toEqual([
      { accountId: target.id, moduleKey: 'formdesk', enabled: true },
      { accountId: target.id, moduleKey: 'stoka', enabled: false },
      { accountId: target.id, moduleKey: 'seal', enabled: false },
      { accountId: target.id, moduleKey: 'expenses', enabled: false },
      { accountId: target.id, moduleKey: 'richer', enabled: false },
      { accountId: target.id, moduleKey: 'folio', enabled: false },
      { accountId: target.id, moduleKey: 'label', enabled: false },
      { accountId: target.id, moduleKey: 'pacta', enabled: false },
    ])

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'update_module_grant')
    expect(auditLog).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: target.id,
        moduleKey: 'formdesk',
        detail: expect.objectContaining({
          username: 'operator',
          enabled: true,
        }),
      }),
    )
  })

  it('keeps Expenses closed by default and grants it without provisioning a module-local profile', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await testServerRegistry.listen(createApp(repository))
    const admin = request.agent(app)
    const operator = request.agent(app)

    await login(admin, 'admin')
    await login(operator, 'operator')
    await operator.get('/internal/passauth/module-access/expenses').expect(403, { message: '模块访问未启用' })

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/expenses`)
      .send({ enabled: true })
      .expect(200, {
        grant: { accountId: target.id, moduleKey: 'expenses', enabled: true },
      })

    const response = await operator.get('/internal/passauth/module-access/expenses').expect(200, {
      access: {
        accountId: target.id,
        username: 'operator',
        displayName: 'operator',
        isPlatformAdmin: false,
        moduleKey: 'expenses',
      },
    })
    const wireResponse: PlatformModuleAccessResponseDto = response.body
    expect(wireResponse.access).not.toHaveProperty('sessionToken')
    expect(wireResponse.access).not.toHaveProperty('modulePermissions')
  })

  it('keeps Folio closed by default and opens only an explicitly granted account without a local profile', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const admin = request.agent(app)
    const operator = request.agent(app)
    await login(admin, 'admin')
    await login(operator, 'operator')

    await operator.get('/internal/passauth/module-access/folio').expect(403, { message: '模块访问未启用' })
    await admin.get(`/api/passauth/accounts/${target.id}/module-access-status`).expect(200)
      .then(({ body }) => expect(body.folio).toEqual({
        moduleKey: 'folio', grantEnabled: false, profileLinked: true,
        localStatus: 'active', canOpen: false, blockingReason: 'Folio 共享访问开关未打开',
      }))

    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/folio`)
      .send({ enabled: true }).expect(200, {
        grant: { accountId: target.id, moduleKey: 'folio', enabled: true },
      })
    await operator.get('/internal/passauth/module-access/folio').expect(200, {
      access: { accountId: target.id, username: 'operator', displayName: 'operator',
        isPlatformAdmin: false, moduleKey: 'folio' },
    })
    await admin.get(`/api/passauth/accounts/${target.id}/module-access-status`).expect(200)
      .then(({ body }) => expect(body.folio).toEqual({
        moduleKey: 'folio', grantEnabled: true, profileLinked: true,
        localStatus: 'active', canOpen: true, blockingReason: null,
      }))
    expect(provisionedModules).toEqual([])

    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/folio`)
      .send({ enabled: false, confirmation: 'operator' }).expect(200, {
        grant: { accountId: target.id, moduleKey: 'folio', enabled: false },
      })
    await operator.get('/internal/passauth/module-access/folio').expect(403, { message: '模块访问未启用' })
  })

  it('keeps Label closed by default and opens only an explicitly granted account without a local profile', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const admin = request.agent(app)
    const operator = request.agent(app)
    await login(admin, 'admin')
    await login(operator, 'operator')

    await operator.get('/internal/passauth/module-access/label').expect(403, { message: '模块访问未启用' })
    await admin.get(`/api/passauth/accounts/${target.id}/module-access-status`).expect(200)
      .then(({ body }) => expect(body.label).toEqual({
        moduleKey: 'label', grantEnabled: false, profileLinked: true,
        localStatus: 'active', canOpen: false, blockingReason: 'Label 共享访问开关未打开',
      }))

    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/label`)
      .send({ enabled: true }).expect(200, {
        grant: { accountId: target.id, moduleKey: 'label', enabled: true },
      })
    await operator.get('/internal/passauth/module-access/label').expect(200, {
      access: { accountId: target.id, username: 'operator', displayName: 'operator',
        isPlatformAdmin: false, moduleKey: 'label' },
    })
    await admin.get(`/api/passauth/accounts/${target.id}/module-access-status`).expect(200)
      .then(({ body }) => expect(body.label).toEqual({
        moduleKey: 'label', grantEnabled: true, profileLinked: true,
        localStatus: 'active', canOpen: true, blockingReason: null,
      }))
    expect(provisionedModules).toEqual([])

    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/label`)
      .send({ enabled: false, confirmation: 'operator' }).expect(200, {
        grant: { accountId: target.id, moduleKey: 'label', enabled: false },
      })
    await operator.get('/internal/passauth/module-access/label').expect(403, { message: '模块访问未启用' })
  })

  it('stores editable module role labels and exposes them to module access checks', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)
    const operator = request.agent(app)

    await login(admin, 'admin')

    const updated = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true, roleLabel: '制单审核' })
      .expect(200)

    expect(updated.body.grant).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: true,
      roleLabel: '制单审核',
    })

    const grants = await admin.get(`/api/passauth/accounts/${target.id}/module-grants`).expect(200)
    expect(grants.body.grants).toContainEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: true,
      roleLabel: '制单审核',
    })

    await login(operator, 'operator')

    const access = await operator.get('/internal/passauth/module-access/formdesk').expect(200)
    expect(access.body.access).toEqual(
      expect.objectContaining({
        accountId: target.id,
        username: 'operator',
        moduleKey: 'formdesk',
        roleLabel: '制单审核',
      }),
    )

    const auditLog = repository.listAuditLogs().find((log) => log.action === 'update_module_grant')
    expect(auditLog).toEqual(
      expect.objectContaining({
        targetAccountId: target.id,
        moduleKey: 'formdesk',
        detail: expect.objectContaining({
          roleLabel: '制单审核',
        }),
      }),
    )
  })

  it('updates a module display label without restoring a grant revoked after a stale read', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true, '旧备注')
    repository.setModuleGrant(target.id, 'formdesk', false, '旧备注')
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const admin = request.agent(app)

    await login(admin, 'admin')

    const updated = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
      .send({ roleLabel: '新显示备注' })
      .expect(200)

    expect(updated.body.grant).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: false,
      roleLabel: '新显示备注',
    })
    expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual(updated.body.grant)
    expect(provisionedModules).toEqual([])
    expect(repository.listAuditLogs().find((log) => log.action === 'update_module_role_label')).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: target.id,
        moduleKey: 'formdesk',
        detail: {
          username: 'operator',
          roleLabel: '新显示备注',
        },
      }),
    )
  })

  it('updates a module display label without changing an enabled grant or provisioning a profile', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    repository.setModuleGrant(target.id, 'stoka', true, '旧备注')
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/stoka/role-label`)
      .send({ roleLabel: '新显示备注' })
      .expect(200, {
        grant: {
          accountId: target.id,
          moduleKey: 'stoka',
          enabled: true,
          roleLabel: '新显示备注',
        },
      })

    expect(repository.getModuleGrant(target.id, 'stoka').enabled).toBe(true)
    expect(provisionedModules).toEqual([])
  })

  it('rejects grant-state fields on the module display-label endpoint', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', false, '旧备注')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
      .send({ roleLabel: '新显示备注', enabled: true, confirmation: 'operator' })
      .expect(400, { message: '模块角色显示备注请求只能包含 roleLabel' })

    expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: false,
      roleLabel: '旧备注',
    })
  })

  it('validates the module key and display label on the metadata endpoint', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/unknown/role-label`)
      .send({ roleLabel: '备注' })
      .expect(404, { message: '模块不存在' })
    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
      .send({})
      .expect(400, { message: '模块角色显示备注请求只能包含 roleLabel' })
    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
      .send({ roleLabel: '备注'.repeat(21) })
      .expect(400, { message: '模块角色显示备注最多 40 个字符' })

    expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: false,
    })
  })

  it('allows a platform admin to revoke Stoka access', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/stoka`).send({ enabled: true }).expect(200)

    const updated = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/stoka`)
      .send({ enabled: false, confirmation: 'operator' })
      .expect(200)

    expect(updated.body.grant).toEqual({
      accountId: target.id,
      moduleKey: 'stoka',
      enabled: false,
    })

    const auditLogs = repository.listAuditLogs().filter((log) => log.action === 'update_module_grant')
    expect(auditLogs.at(-1)).toEqual(
      expect.objectContaining({
        actorAccountId: adminAccount.id,
        targetAccountId: target.id,
        moduleKey: 'stoka',
        detail: expect.objectContaining({
          username: 'operator',
          enabled: false,
        }),
      }),
    )
  })

  it('requires exact username confirmation before revoking module access', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`).send({ enabled: true }).expect(200)

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: false, confirmation: 'wrong-name' })
      .expect(400)

    expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual({
      accountId: target.id,
      moduleKey: 'formdesk',
      enabled: true,
    })
  })

  it('rejects malformed module grant payloads without changing the existing grant', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/stoka`).send({ enabled: true }).expect(200)

    await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/stoka`)
      .send({ enabled: 'false', confirmation: 'operator' })
      .expect(400)

    expect(repository.getModuleGrant(target.id, 'stoka')).toEqual({
      accountId: target.id,
      moduleKey: 'stoka',
      enabled: true,
    })
  })

  it('rejects non-admin grant mutations', async () => {
    await createAccount('operator')
    const target = await createAccount('target')
    const app = await createTestServer()
    const operator = request.agent(app)

    await login(operator, 'operator')

    await operator
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(403)

    await operator
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
      .send({ roleLabel: '越权备注' })
      .expect(403)
  })

  it('does not verify module access for a disabled shared account', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer({ sessionCookieName: 'passauth_test' })
    const admin = request.agent(app)
    const operator = request.agent(app)

    await login(admin, 'admin')
    await admin.put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`).send({ enabled: true }).expect(200)

    await login(operator, 'operator')
    disableAccount(target.id)

    await operator.get('/internal/passauth/module-access/formdesk').expect(401)
  })

  it('does not let a disabled platform admin use the App grant bypass', async () => {
    const account = await createAccount('admin', { isPlatformAdmin: true })
    const app = await createTestServer({ sessionCookieName: 'passauth_test' })
    const admin = request.agent(app)

    await login(admin, 'admin')
    disableAccount(account.id)

    await admin.get('/internal/passauth/module-access/expenses').expect(401, {
      message: '请先登录 PassAuth',
    })
  })

  it('does not provision module profiles while reading a disabled platform admin access status', async () => {
    await createAccount('actor', { isPlatformAdmin: true })
    const target = await createAccount('disabled-admin', {
      isPlatformAdmin: true,
      status: 'disabled',
    })
    for (const moduleKey of ['formdesk', 'stoka', 'seal'] as const) {
      repository.setModuleGrant(target.id, moduleKey, true)
    }
    const provisionedModules: ModuleKey[] = []
    const app = await testServerRegistry.listen(createApp(repository, {
      moduleAdminClient: createProvisioningModuleAdminClient(provisionedModules),
    }))
    const actor = request.agent(app)

    await login(actor, 'actor')
    await actor.get(`/api/passauth/accounts/${target.id}/module-access-status`).expect(200)

    expect(provisionedModules).toEqual([])
  })

  it.each([
    ['standard account', false],
    ['platform admin', true],
  ] as const)('blocks a %s from every granted module until its temporary password is changed', async (_label, isPlatformAdmin) => {
    const username = isPlatformAdmin ? 'temporary-admin' : 'temporary-operator'
    const account = await createAccount(username, {
      password: 'temporary-password',
      isPlatformAdmin,
      mustChangePassword: true,
    })
    const debugTarget = await createAccount('debug-target')
    for (const moduleKey of ['formdesk', 'stoka', 'seal'] as const) {
      repository.setModuleGrant(account.id, moduleKey, true)
    }
    repository.setModuleGrant(debugTarget.id, 'stoka', true)
    const legacyDebugToken = 'legacy-debug-stoka-fixture'
    const legacyDb = new DatabaseSync(sqlitePath)
    legacyDb.prepare(
      `insert into permission_debug_sessions (id, actor_account_id, target_account_id, module_key, token_hash, created_at, expires_at, revoked_at)
       values ('legacy-dbg-stoka', ?, ?, 'stoka', ?, ?, ?, null)`,
    ).run(account.id, debugTarget.id, hashSessionToken(legacyDebugToken), new Date().toISOString(), new Date(Date.now() + 60_000).toISOString())
    legacyDb.close()
    const app = await createTestServer()
    const temporarySession = request.agent(app)

    const loginResponse = await temporarySession
      .post('/api/auth/login')
      .send({ username, password: 'temporary-password' })
      .expect(200)
    expect(loginResponse.body.account).toEqual(expect.objectContaining({ mustChangePassword: true }))
    const currentAccount = await temporarySession.get('/api/auth/me').expect(200)
    expect(currentAccount.body.account).toEqual(expect.objectContaining({
      id: account.id,
      mustChangePassword: true,
    }))

    for (const moduleKey of MODULE_KEYS) {
      await temporarySession
        .get(`/internal/passauth/module-access/${moduleKey}`)
        .expect(401, { message: '请先在 PassAuth 修改临时密码' })
    }

    await temporarySession
      .get('/internal/passauth/module-access/stoka')
      .set('Cookie', `passauth_debug_stoka=${legacyDebugToken}`)
      .expect(401, { message: '请先在 PassAuth 修改临时密码' })
  })

  it('keeps a standard account out of an app until its temporary password is changed', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const liangpan = await createAccount('liangpan', {
      password: 'current-password',
      mustChangePassword: true,
    })
    const app = await createTestServer()
    const admin = request.agent(app)
    const user = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${liangpan.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(200)

    const loginResponse = await user
      .post('/api/auth/login')
      .send({ username: 'liangpan', password: 'current-password' })
      .expect(200)
    expect(loginResponse.body.account).toEqual(expect.objectContaining({
      id: liangpan.id,
      mustChangePassword: true,
    }))

    await user
      .get('/internal/passauth/module-access/formdesk')
      .expect(401, { message: '请先在 PassAuth 修改临时密码' })
  })

  it('upgrades the existing launch action to a globally bound read-only preview without provisioning', async () => {
    const actor = await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    repository.setModuleGrant(target.id, 'stoka', true)
    const app = await createTestServer({ sessionCookieName: 'passauth_test' })
    const admin = request.agent(app)
    await login(admin, 'admin')
    const launch = await admin.post(`/api/passauth/accounts/${target.id}/permission-debug/stoka`).send().expect(200)
    expect(launch.body.debug).toMatchObject({ actorAccountId: actor.id, targetAccountId: target.id, moduleKey: 'stoka', launchUrl: '/trada/stoka/?passauthDebug=operator' })
    expect(String(launch.headers['set-cookie'])).toContain('passauth_readonly_preview=')
    expect(String(launch.headers['set-cookie'])).not.toContain('passauth_debug_stoka=')
    const access = await admin.get('/internal/passauth/module-access/stoka').expect(200)
    expect(access.body.access).toMatchObject({ accountId: target.id, isPlatformAdmin: false,
      readonlyPreview: { readOnly: true, actor: { accountId: actor.id, isPlatformAdmin: true }, target: { accountId: target.id } } })
    // A different application must not silently fall back to the real administrator.
    await admin.get('/internal/passauth/module-access/formdesk').expect(403)
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'start_readonly_preview', actorAccountId: actor.id, targetAccountId: target.id })]))
  })

  it('rejects non-admin permission debug launches', async () => {
    await createAccount('operator')
    const target = await createAccount('target')
    const app = await createTestServer()
    const operator = request.agent(app)

    await login(operator, 'operator')

    await operator.post(`/api/passauth/accounts/${target.id}/permission-debug/formdesk`).send().expect(403)
  })

  it('rejects permission debug launches when the target cannot enter the module', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const target = await createAccount('operator')
    const app = await createTestServer()
    const admin = request.agent(app)

    await login(admin, 'admin')

    const response = await admin
      .post(`/api/passauth/accounts/${target.id}/permission-debug/stoka`)
      .send()
      .expect(403)

    expect(response.body.message).toBe('目标账号模块访问未启用')
  })

  it('batches module grant reads across accounts, defaults missing rows to disabled, and ignores retired legacy module keys', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const alice = await createAccount('alice')
    const bob = await createAccount('bob')
    const template = repository.createRoleTemplateWithAudit(
      {
        name: '计划专员模板',
        moduleKeys: ['stoka', 'folio'],
        moduleRoles: {},
      },
      { actorAccountId: adminAccount.id, action: 'create_role_template' },
    )
    repository.setAccountRoleTemplateWithAudit(alice.id, template.id, {
      actorAccountId: adminAccount.id,
      targetAccountId: alice.id,
      action: 'set_account_role_template',
    })
    repository.setModuleGrant(alice.id, 'stoka', true, '计划员')
    repository.setModuleGrant(alice.id, 'formdesk', true, '制单')

    // Inject retired legacy module rows directly into SQLite to simulate production history
    const rawDb = new DatabaseSync(sqlitePath)
    rawDb
      .prepare(
        `insert into module_grants (account_id, module_key, enabled, display_label, created_at, updated_at)
         values (?, ?, 1, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(alice.id, 'buttercheck', '已退役检验')
    rawDb
      .prepare(
        `insert into module_grants (account_id, module_key, enabled, display_label, created_at, updated_at)
         values (?, ?, 1, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(bob.id, 'calculator', '已退役计算器')
    rawDb.close()

    expect(repository.listModuleGrantsByAccountIds([]).size).toBe(0)

    const batched = repository.listModuleGrantsByAccountIds([alice.id, bob.id, alice.id])
    expect(batched.size).toBe(2)

    for (const accountId of [alice.id, bob.id]) {
      const single = repository.listModuleGrants(accountId)
      const fromBatch = batched.get(accountId)!
      expect(fromBatch).toEqual(single)
      expect(fromBatch.map((grant) => grant.moduleKey)).toEqual([...MODULE_KEYS])
      expect(fromBatch.some((grant) => String(grant.moduleKey) === 'buttercheck' || String(grant.moduleKey) === 'calculator')).toBe(false)
    }

    // Bob has only a retired grant row -> all active modules must default to disabled
    expect(batched.get(bob.id)!.every((grant) => grant.enabled === false)).toBe(true)

    const app = await createTestServer()
    const adminAgent = request.agent(app)
    await login(adminAgent, 'admin')
    const listResponse = await adminAgent.get('/api/passauth/accounts').expect(200)
    const accounts = listResponse.body.accounts as Array<{
      id: string
      grants: Array<{ moduleKey: string; enabled: boolean; roleLabel?: string }>
      templateGrantOverrides: { extraModules: string[]; missingModules: string[] }
    }>

    const aliceSummary = accounts.find((item) => item.id === alice.id)!
    const bobSummary = accounts.find((item) => item.id === bob.id)!
    expect(aliceSummary.grants.map((grant) => grant.moduleKey)).toEqual([...MODULE_KEYS])
    expect(aliceSummary.grants.find((grant) => grant.moduleKey === 'stoka')).toMatchObject({ enabled: true, roleLabel: '计划员' })
    expect(aliceSummary.templateGrantOverrides).toEqual({
      extraModules: ['formdesk'],
      missingModules: ['folio'],
    })
    expect(bobSummary.grants.map((grant) => grant.moduleKey)).toEqual([...MODULE_KEYS])
    expect(bobSummary.grants.every((grant) => grant.enabled === false)).toBe(true)
  })
})
