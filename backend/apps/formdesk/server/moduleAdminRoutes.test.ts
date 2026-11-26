import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp'
import { createRepository, type Repository } from './repository'
import { createTestServerRegistry } from './testServer'

let tempDir = ''
let repository: Repository
const testServers = createTestServerRegistry()

function createTestApp(...args: Parameters<typeof createApp>) {
  return testServers.listen(createApp(...args))
}

function databasePath() {
  return join(tempDir, 'test.sqlite')
}

function linkAuthUser(username: string, authUserId: string) {
  const db = new DatabaseSync(databasePath())
  db.prepare('update users set auth_user_id = ? where username = ?').run(authUserId, username)
  db.close()
}

function setLocalRole(username: string, role: string) {
  const db = new DatabaseSync(databasePath())
  db.prepare('update users set role = ? where username = ?').run(role, username)
  db.close()
}

function permissionAuditLogs() {
  const db = new DatabaseSync(databasePath())
  const rows = db
    .prepare(
      `select
         action_type as actionType,
         actor_auth_user_id as actorAuthUserId,
         target_auth_user_id as targetAuthUserId,
         old_value as oldValue,
         new_value as newValue
       from formdesk_permission_audit_logs
       order by created_at asc, id asc`,
    )
    .all() as Array<{
      actionType: string
      actorAuthUserId: string
      targetAuthUserId: string
      oldValue: string
      newValue: string
    }>
  db.close()

  return rows.map((row) => ({
    ...row,
    oldValue: JSON.parse(row.oldValue) as unknown,
    newValue: JSON.parse(row.newValue) as unknown,
  }))
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'formdesk-module-admin-'))
  repository = createRepository({ sqlitePath: databasePath() })
})

afterEach(async () => {
  await testServers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('FormDesk internal platform admin routes', () => {
  it('rejects missing and wrong internal tokens', async () => {
    linkAuthUser('junyu', 'auth-user-junyu')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app).get('/internal/platform/users/auth-user-junyu/profile').expect(401)
    await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'wrong-secret')
      .expect(401)
  })

  it('returns the FormDesk-owned display name in platform profiles', async () => {
    linkAuthUser('junyu', 'auth-user-junyu')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'junyu',
      displayName: '管理员',
    })
    expect(typeof response.body.profile.phone).toBe('string')
    expect(response.body.profile).not.toHaveProperty('signatureImage')
  })

  it('allows PassAuth to update FormDesk operator phone via internal admin route', async () => {
    linkAuthUser('junyu', 'auth-user-junyu')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const updated = await request(app)
      .put('/internal/platform/users/auth-user-junyu/phone')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        phone: '13912345678',
        actorAuthUserId: 'auth-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
        targetIsPlatformAdmin: true,
      })
      .expect(200)

    expect(updated.body.profile.phone).toBe('13912345678')

    const profile = await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(profile.body.profile.phone).toBe('13912345678')
  })

  it('exposes token-protected health for PassAuth connection diagnostics', async () => {
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app).get('/internal/platform/health').expect(401)

    const response = await request(app)
      .get('/internal/platform/health')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body).toEqual({ ok: true, moduleKey: 'formdesk' })
  })

  it('allows PassAuth to provision a minimal FormDesk profile without owning FormDesk-only fields', async () => {
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'johnson',
        password: 'bad-password',
        status: 'disabled',
        role: 'admin',
        name: '不应写入姓名',
        displayName: 'Johnson',
        phone: '13900000001',
        signatureImage: 'data:image/png;base64,updated',
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(repository.getUserByAuthUserId('auth-user-junyu')).toMatchObject({
      username: 'johnson',
      role: 'user',
      name: 'Johnson',
      phone: '',
      signatureImage: '',
    })
    expect(repository.authenticateUser('johnson', 'bad-password')).toBeNull()
    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'johnson',
      displayName: 'Johnson',
      customerIds: [],
    })
    expect(response.body.profile).toHaveProperty('phone', '')
    expect(response.body.profile).not.toHaveProperty('signatureImage')
  })

  it('binds a matching legacy FormDesk user when PassAuth provisions a profile', async () => {
    const legacyUser = repository.getUserByUsername('junyu')
    expect(legacyUser).not.toBeNull()
    expect(repository.getUserByAuthUserId('auth-user-junyu')).toBeNull()
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'junyu',
        displayName: '管理员 Johnson',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    expect(repository.getUserByAuthUserId('auth-user-junyu')).toMatchObject({
      id: legacyUser?.id,
      username: 'junyu',
      role: 'admin',
      name: '管理员 Johnson',
    })
  })

  it('allows platform to update FormDesk customer permissions as module-owned fields', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.getUserByAuthUserId('auth-user-jessie')?.customerIds ?? []
    const customerIds = repository.listRecords('customers').slice(0, 2).map((customer) => customer.id)
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds,
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
        role: 'admin',
        username: 'not-owned-by-formdesk-adapter',
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-jessie',
      username: 'jessie',
      customerIds,
    })
    expect(response.body.profile.modulePermissions).toMatchObject({
      mode: 'role-defaults-plus-overrides',
      role: 'user',
      locked: false,
    })
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain('formdesk.page.draft')
    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(customerIds)
    expect(repository.getUserByAuthUserId('auth-user-jessie')?.username).toBe('jessie')
    expect(repository.listCustomerPermissionAuditLogs()).toEqual([
      expect.objectContaining({
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
        targetAuthUserId: 'auth-user-jessie',
        targetUserId: 'user-jessie',
        oldCustomerIds: existingCustomerIds,
        newCustomerIds: customerIds,
      }),
    ])
  })

  it('lists customers for the PassAuth customer permission editor', async () => {
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/customers')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.customers.length).toBeGreaterThan(0)
    expect(response.body.customers[0]).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        name: expect.any(String),
        shortName: expect.any(String),
        status: expect.any(String),
      }),
    )
    expect(response.body.customers[0]).not.toHaveProperty('phone')
    expect(response.body.customers[0]).not.toHaveProperty('customerIds')
  })

  it('keeps existing customer permissions unchanged when an invalid customer ID is submitted', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', existingCustomerIds)
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: [...existingCustomerIds, 'customer-does-not-exist'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(400)

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
  })

  it('rejects malformed customerIds without changing existing customer permissions', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    const malformedPayloads = [
      {},
      { customerIds: 'customer-tastient' },
      { customerIds: [...existingCustomerIds, 123] },
    ]
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    for (const payload of malformedPayloads) {
      repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', existingCustomerIds)

      await request(app)
        .put('/internal/platform/users/auth-user-jessie/customer-permissions')
        .set('X-Trada-Internal-Token', 'internal-secret')
        .send({
          ...payload,
          actorAuthUserId: 'auth-user-admin',
        })
        .expect(400)

      expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
    }
  })

  it('requires an actor when PassAuth updates FormDesk customer permissions', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.getUserByAuthUserId('auth-user-jessie')?.customerIds ?? []
    const customerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({ customerIds })
      .expect(400)

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
    expect(repository.listCustomerPermissionAuditLogs()).toEqual([])
  })

  it('returns the FormDesk permission catalog and resolves role defaults with allow and deny overrides', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const initial = await request(app)
      .get('/internal/platform/users/auth-user-jessie/permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(initial.body.permissionCatalog).toEqual(
      expect.arrayContaining([
        { key: 'formdesk.page.draft', label: '制单台', group: '页面' },
        { key: 'formdesk.masterData.products.write', label: '维护产品', group: '资料' },
      ]),
    )
    expect(initial.body.rolePermissionDefaults).toEqual([
      expect.objectContaining({ role: 'admin', label: '管理员' }),
      expect.objectContaining({ role: 'user', label: '普通用户' }),
    ])
    expect(initial.body.rolePermissionDefaults[0].defaultPermissionKeys).toContain(
      'formdesk.customerAssignments.manage',
    )
    expect(initial.body.profile.modulePermissions).toMatchObject({
      mode: 'role-defaults-plus-overrides',
      role: 'user',
      locked: false,
      overrides: { allow: [], deny: [] },
    })
    expect(initial.body.profile.modulePermissions.defaultPermissionKeys).toContain('formdesk.document.exportPdf')
    expect(initial.body.profile.modulePermissions.defaultPermissionKeys).not.toContain(
      'formdesk.customerAssignments.manage',
    )
    expect(initial.body.profile.modulePermissions.effectivePermissionKeys).toContain('formdesk.document.exportPdf')
    expect(initial.body.profile.modulePermissions.effectivePermissionKeys).not.toContain(
      'formdesk.customerAssignments.manage',
    )

    const updated = await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['formdesk.customerAssignments.manage'],
        deny: ['formdesk.document.exportPdf'],
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(updated.body.profile.modulePermissions).toMatchObject({
      overrides: {
        allow: ['formdesk.customerAssignments.manage'],
        deny: ['formdesk.document.exportPdf'],
      },
    })
    expect(updated.body.profile.modulePermissions.effectivePermissionKeys).toContain(
      'formdesk.customerAssignments.manage',
    )
    expect(updated.body.profile.modulePermissions.effectivePermissionKeys).not.toContain('formdesk.document.exportPdf')
  })

  it('returns PassAuth business permissions with customer options and page permission defaults', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/users/auth-user-jessie/business-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-jessie',
      role: 'user',
      customerIds: ['customer-tastient'],
    })
    expect(response.body.customers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'customer-tastient', name: expect.any(String), status: 'active' }),
      ]),
    )
    expect(response.body.pagePermissions).toMatchObject({
      role: 'user',
      roleLabel: '普通用户',
      locked: false,
      overrides: { allow: [], deny: [] },
    })
    expect(response.body.pagePermissions.catalog).toEqual(response.body.permissionCatalog)
    expect(response.body.pagePermissions.roleDefaultPermissionKeys).toContain('formdesk.document.exportPdf')
    expect(response.body.pagePermissions.roleDefaultPermissionKeys).not.toContain(
      'formdesk.customerAssignments.manage',
    )
    expect(response.body.pagePermissions.effectivePermissionKeys).toContain('formdesk.document.exportPdf')
  })

  it('locks platform administrators to the effective FormDesk administrator role', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    setLocalRole('jessie', 'user')
    const customerIds = repository.listRecords('customers').map((customer) => customer.id)
    const initialCustomerIds = customerIds.slice(-1)
    const attemptedCustomerIds = customerIds.filter((customerId) => !initialCustomerIds.includes(customerId)).slice(0, 1)
    expect(attemptedCustomerIds).toHaveLength(1)
    repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', initialCustomerIds)
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/users/auth-user-jessie/permissions?targetIsPlatformAdmin=true')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile.modulePermissions).toMatchObject({
      role: 'admin',
      locked: true,
      overrides: { allow: [], deny: [] },
    })
    expect(response.body.profile.role).toBe('admin')
    expect(response.body.profile.customerIds).toEqual(expect.arrayContaining(customerIds))
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain(
      'formdesk.masterData.products.write',
    )

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/role')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'admin',
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409, { message: '平台管理员在 FormDesk 中始终是管理员' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        deny: ['formdesk.page.draft'],
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409, { message: '平台管理员始终拥有 FormDesk 全部权限' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: attemptedCustomerIds,
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409, { message: '平台管理员始终可以访问 FormDesk 全部客户' })

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.role).toBe('user')
    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(initialCustomerIds)

    const unlocked = await request(app)
      .get('/internal/platform/users/auth-user-jessie/permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)
    expect(unlocked.body.profile.modulePermissions).toMatchObject({
      role: 'user',
      locked: false,
      overrides: { allow: [], deny: [] },
    })
  })

  it('rejects the retired guest role without changing the FormDesk profile', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/role')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'guest',
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(400)

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.role).toBe('user')
    expect(permissionAuditLogs()).toEqual([])
  })

  it('keeps permission overrides intact across idempotent schema initialization', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const sqlitePath = databasePath()
    const app = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['formdesk.customerAssignments.manage'],
        deny: ['formdesk.masterData.products.write'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    repository.close()
    repository = createRepository({ sqlitePath })
    const restartedApp = await createTestApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(restartedApp)
      .get('/internal/platform/users/auth-user-jessie/permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile.modulePermissions.overrides).toEqual({
      allow: ['formdesk.customerAssignments.manage'],
      deny: ['formdesk.masterData.products.write'],
    })
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain(
      'formdesk.customerAssignments.manage',
    )
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).not.toContain(
      'formdesk.masterData.products.write',
    )
  })
})
