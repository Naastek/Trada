// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { createApp } from '../../server/createApp'
import { applySchema } from '../../server/db/migrate'
import { seedDatabase } from '../../server/db/seed'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('Stoka internal platform admin routes', () => {
  it('rejects missing and wrong internal tokens', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    await request(app).get('/internal/platform/users/auth-user-junyu/profile').expect(401)
    await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'wrong-secret')
      .expect(401)
  })

  it('allows platform to update Stoka role fields and writes an operation log', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    const response = await request(app)
      .put('/internal/platform/users/auth-user-junyu/role')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'hijacked',
        password: 'bad-password',
        displayName: '平台计划员',
        status: 'inactive',
        role: 'planner',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'junyu',
      displayName: '平台计划员',
      status: 'inactive',
      role: 'planner',
    })

    const userResult = await pool.query(
      `select username, display_name, role, status
       from users
       where auth_user_id = 'auth-user-junyu'`,
    )
    expect(userResult.rows[0]).toMatchObject({
      username: 'junyu',
      display_name: '平台计划员',
      role: 'planner',
      status: 'inactive',
    })

    const logResult = await pool.query(
      `select action_type, object_type, object_id, reason, new_value
       from operation_logs
       where object_type = 'user' and object_id = $1
       order by created_at desc
       limit 1`,
      [response.body.profile.id],
    )
    expect(logResult.rows[0]).toMatchObject({
      action_type: 'platform_role_update',
      object_type: 'user',
      object_id: response.body.profile.id,
      reason: 'PassAuth adapter role update by auth-user-admin',
    })
    expect(logResult.rows[0].new_value).toMatchObject({
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-admin',
        stokaUserId: expect.any(String),
      },
    })
  })

  it('exposes token-protected health for PassAuth connection diagnostics', async () => {
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    await request(app).get('/internal/platform/health').expect(401)

    const response = await request(app)
      .get('/internal/platform/health')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body).toEqual({ ok: true, moduleKey: 'stoka' })
  })

  it('retires the old Stoka module-permissions compatibility route', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))
    const before = await pool.query("select role from users where auth_user_id = 'auth-user-jessie'")

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/module-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'dashboard_viewer',
        actorAuthUserId: 'auth-user-unmapped',
      })
      .expect(404)

    const after = await pool.query("select role from users where auth_user_id = 'auth-user-jessie'")
    expect(after.rows[0].role).toBe(before.rows[0].role)
  })

  it('allows unmapped platform actors and records a platform actor snapshot without a Stoka user id', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/role')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'dashboard_viewer',
        actorAuthUserId: 'auth-user-unmapped',
        actorUsername: 'platform-admin',
        actorDisplayName: 'PassAuth 管理员',
      })
      .expect(200)

    const after = await pool.query("select role from users where auth_user_id = 'auth-user-jessie'")
    expect(after.rows[0].role).toBe('dashboard_viewer')

    const logResult = await pool.query(
      `select user_id, action_type, object_type, object_id, reason, new_value
       from operation_logs
       where action_type = 'platform_role_update'
         and object_id = $1
       order by created_at desc
       limit 1`,
      [response.body.profile.id],
    )
    expect(logResult.rows[0]).toMatchObject({
      user_id: null,
      action_type: 'platform_role_update',
      object_type: 'user',
      object_id: response.body.profile.id,
      reason: 'PassAuth adapter role update by auth-user-unmapped',
    })
    expect(logResult.rows[0].new_value).toMatchObject({
      role: 'dashboard_viewer',
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-unmapped',
        actorUsername: 'platform-admin',
        actorDisplayName: 'PassAuth 管理员',
        stokaUserId: null,
      },
    })
  })

  it('lets PassAuth set Stoka default managed customers without restricting customer visibility', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-johnson' where username = 'jessie'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    const response = await request(app)
      .put('/internal/platform/users/auth-user-johnson/default-managed-customers')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: ['CUST-001', 'CUST-002', 'CUST-001'],
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'platform-admin',
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-johnson',
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
    })

    const customerScope = await pool.query(
      `select customer_id
       from user_customer_scopes
       where user_id = $1`,
      [response.body.profile.id],
    )
    expect(customerScope.rows).toEqual([])

    await pool.query(
      `insert into user_preferences
        (user_id, default_customer_id, default_all_customers, default_customer_selection_configured)
       values ($1, 'CUST-001', false, true)
       on conflict (user_id) do update set default_customer_selection_configured = true`,
      [response.body.profile.id],
    )
    const synchronized = await request(app)
      .put('/internal/platform/users/auth-user-johnson/default-managed-customers')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: ['CUST-002', 'CUST-001'],
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'platform-admin',
      })
      .expect(200)
    expect(synchronized.body.profile.defaultManagedCustomerIds).toEqual(['CUST-002', 'CUST-001'])
    expect((await pool.query(
      `select default_customer_id, default_all_customers
       from user_preferences where user_id = $1`,
      [response.body.profile.id],
    )).rows[0]).toEqual({ default_customer_id: 'CUST-002', default_all_customers: false })

    const logs = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'platform_default_managed_customers_update'
       order by created_at desc
       limit 1`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'platform_default_managed_customers_update',
      object_type: 'user_default_managed_customers',
      object_id: response.body.profile.id,
    })
    expect(logs.rows[0].new_value).toMatchObject({
      defaultManagedCustomerIds: ['CUST-002', 'CUST-001'],
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-admin',
      },
    })
  })

  it('resolves effective permissions from role defaults plus user allow and deny overrides', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie', role = 'key_account' where username = 'jessie'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['entry.inventory.write'],
        deny: ['entry.outbound_registration.write'],
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'platform-admin',
      })
      .expect(200)

    expect(response.body.permissionCatalog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'entry.inventory.write', label: '库存与在途：编辑', group: '数据录入' }),
        expect.objectContaining({ key: 'entry.outbound_registration.write', label: '客户订单：编辑', group: '数据录入' }),
      ]),
    )
    expect(response.body.profile.modulePermissions).toMatchObject({
      mode: 'role-overrides',
      role: 'key_account',
      locked: false,
      overrides: {
        allow: ['entry.inventory.write'],
        deny: ['entry.outbound_registration.write'],
      },
    })
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain('entry.inventory.write')
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).not.toContain('entry.outbound_registration.write')

    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await jessie.get('/api/inventory-import-templates').expect(410)
    await jessie.get('/api/customer-orders/template?customerId=CUST-001').expect(403)

    const logs = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'platform_permission_overrides_update'
       order by created_at desc
       limit 1`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'platform_permission_overrides_update',
      object_type: 'user_permission_overrides',
      object_id: response.body.profile.id,
    })
    expect(logs.rows[0].new_value).toMatchObject({
      modulePermissions: {
        overrides: {
          allow: ['entry.inventory.write'],
          deny: ['entry.outbound_registration.write'],
        },
      },
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-admin',
      },
    })
    expect(JSON.stringify(logs.rows[0].new_value)).not.toMatch(/password|hash|token|secret/i)
  })

  it('rejects backup and parameter permission overrides without replacing existing overrides', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie', role = 'sales_assistant' where username = 'jessie'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['entry.inventory.write'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const rejected = await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['system.backups.manage', 'system.parameters.manage'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(400)

    expect(rejected.body.message).toBe('以下权限不支持用户 override：system.parameters.manage, system.backups.manage')
    const overrides = await pool.query(
      `select permission_key, effect
       from user_permission_overrides
       where user_id = (select id from users where username = 'jessie')
       order by permission_key`,
    )
    expect(overrides.rows).toEqual([{ permission_key: 'entry.inventory.write', effect: 'allow' }])
  })

  it('keeps backup and parameter routes admin-only even when stale allow overrides exist', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie', role = 'sales_assistant' where username = 'jessie'")
    await pool.query(
      `insert into user_permission_overrides (id, user_id, permission_key, effect)
       select 'UPO-JESSIE-BACKUPS', id, 'system.backups.manage', 'allow'
       from users where username = 'jessie'`,
    )
    await pool.query(
      `insert into user_permission_overrides (id, user_id, permission_key, effect)
       select 'UPO-JESSIE-PARAMETERS', id, 'system.parameters.manage', 'allow'
       from users where username = 'jessie'`,
    )
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await jessie.get('/api/backups').expect(403)
    await jessie.patch('/api/parameters/customs_days').send({ value: 1 }).expect(403)
  })

  it('locks platform administrators to the effective Stoka administrator role', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu', role = 'dashboard_viewer' where username = 'junyu'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    const response = await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile?targetIsPlatformAdmin=true')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile.modulePermissions).toMatchObject({
      role: 'admin',
      locked: true,
      overrides: { allow: [], deny: [] },
    })
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain('workbench.full_matrix.read')
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain('entry.inventory.write')
    expect(response.body.profile.modulePermissions.effectivePermissionKeys).toContain('system.backups.manage')
    expect(response.body.profile.customerScope).toEqual({ restricted: false, customerIds: [] })

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/role')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'planner',
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409)

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['entry.inventory.write'],
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409)

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/customer-scope')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: ['CUST-001'],
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409)

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/default-managed-customers')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: ['CUST-001'],
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(409)

    const user = await pool.query("select role from users where auth_user_id = 'auth-user-junyu'")
    expect(user.rows[0].role).toBe('dashboard_viewer')
    const overrides = await pool.query('select * from user_permission_overrides where user_id = $1', [response.body.profile.id])
    const scopes = await pool.query('select * from user_customer_scopes where user_id = $1', [response.body.profile.id])
    const defaultManagedCustomers = await pool.query('select * from user_default_managed_customers where user_id = $1', [response.body.profile.id])
    expect(overrides.rows).toHaveLength(0)
    expect(scopes.rows).toHaveLength(0)
    expect(defaultManagedCustomers.rows).toHaveLength(0)
  })

  it('lets PassAuth set customer scope and enforces scoped customer access server-side', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-johnson' where username = 'johnson'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    await pool.query(
      `insert into user_preferences
        (user_id, default_customer_id, default_all_customers, default_customer_selection_configured)
       values ('USER-JOHNSON', 'CUST-002', false, true)`,
    )
    await pool.query(
      `insert into user_default_managed_customers (id, user_id, customer_id, sort_order)
       values
        ('UDMC-JOHNSON-2', 'USER-JOHNSON', 'CUST-002', 0),
        ('UDMC-JOHNSON-1', 'USER-JOHNSON', 'CUST-001', 1)`,
    )
    await pool.query(
      `insert into user_responsible_customers (id, user_id, customer_id, sort_order)
       values
        ('URC-JOHNSON-2', 'USER-JOHNSON', 'CUST-002', 0),
        ('URC-JOHNSON-1', 'USER-JOHNSON', 'CUST-001', 1)`,
    )

    const response = await request(app)
      .put('/internal/platform/users/auth-user-johnson/customer-scope')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: ['CUST-001', 'CUST-001'],
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'platform-admin',
      })
      .expect(200)

    expect(response.body.profile.customerScope).toEqual({
      restricted: true,
      customerIds: ['CUST-001'],
    })
    expect((await pool.query(
      `select default_customer_id, default_all_customers
       from user_preferences where user_id = 'USER-JOHNSON'`,
    )).rows[0]).toEqual({ default_customer_id: 'CUST-001', default_all_customers: false })
    expect((await pool.query(
      `select customer_id from user_default_managed_customers
       where user_id = 'USER-JOHNSON' order by sort_order`,
    )).rows).toEqual([{ customer_id: 'CUST-001' }])
    expect((await pool.query(
      `select customer_id from user_responsible_customers
       where user_id = 'USER-JOHNSON' order by sort_order`,
    )).rows).toEqual([{ customer_id: 'CUST-001' }])

    const johnson = await login(app, 'johnson', TEST_ONLY_PASSWORDS.compatibleUser)
    const customers = await johnson.get('/api/customers').expect(200)
    expect(customers.body.rows.map((row: { id: string }) => row.id)).toEqual(['CUST-001'])
    expect((await johnson.get('/api/me').expect(200)).body.user).toMatchObject({
      responsibleCustomerIds: ['CUST-001'],
      defaultCustomerIds: ['CUST-001'],
      defaultCustomerId: 'CUST-001',
      defaultAllCustomers: false,
    })

    const logs = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'platform_customer_scope_update'
       order by created_at desc
       limit 1`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'platform_customer_scope_update',
      object_type: 'user_customer_scopes',
      object_id: response.body.profile.id,
    })
    expect(logs.rows[0].new_value).toMatchObject({
      customerScope: {
        restricted: true,
        customerIds: ['CUST-001'],
      },
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-admin',
      },
    })
    expect(JSON.stringify(logs.rows[0].new_value)).not.toMatch(/password|hash|token|secret/i)
  })

  it('keeps permission overrides intact when schema init and seed rerun', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = await createListeningTestServer(createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' }))

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        allow: ['entry.inventory.write'],
        deny: ['system.operation_logs.read'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    await applySchema(pool)
    await seedDatabase(pool)

    const profile = await request(app)
      .get('/internal/platform/users/auth-user-jessie/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(profile.body.profile.modulePermissions.overrides).toEqual({
      allow: ['entry.inventory.write'],
      deny: ['system.operation_logs.read'],
    })
  })

})
