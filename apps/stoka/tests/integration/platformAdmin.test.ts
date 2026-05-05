// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { createApp } from '../../server/createApp'
import { createTestPool } from '../fixtures/testDb'

describe('Stoka internal platform admin routes', () => {
  it('rejects missing and wrong internal tokens', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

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
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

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
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

    await request(app).get('/internal/platform/health').expect(401)

    const response = await request(app)
      .get('/internal/platform/health')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body).toEqual({ ok: true, moduleKey: 'stoka' })
  })

  it('keeps Stoka module permissions explicit when role is the only representation', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    await pool.query("update users set auth_user_id = 'auth-user-admin' where username = 'admin'")
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/module-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'dashboard_viewer',
        actorAuthUserId: 'auth-user-admin',
        permissions: { warehouses: ['not-supported'] },
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-jessie',
      username: 'jessie',
      role: 'dashboard_viewer',
      modulePermissions: {
        mode: 'role-only',
        role: 'dashboard_viewer',
      },
    })

    const userResult = await pool.query("select role from users where auth_user_id = 'auth-user-jessie'")
    expect(userResult.rows[0].role).toBe('dashboard_viewer')

    const logResult = await pool.query(
      `select action_type, object_type, new_value
       from operation_logs
       where object_type = 'user_module_permissions'
       order by created_at desc
       limit 1`,
    )
    expect(logResult.rows[0]).toMatchObject({
      action_type: 'platform_module_permissions_update',
      object_type: 'user_module_permissions',
    })
    expect(logResult.rows[0].new_value).toMatchObject({
      mode: 'role-only',
      role: 'dashboard_viewer',
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-admin',
        stokaUserId: expect.any(String),
      },
    })
  })

  it('allows unmapped platform actors and records a platform actor snapshot without a Stoka user id', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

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

  it('allows unmapped platform actors through the module-permissions compatibility route with a snapshot', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-jessie' where username = 'jessie'")
    const app = createApp({ pool, useMemorySession: true, internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/module-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        role: 'dashboard_viewer',
        actorAuthUserId: 'auth-user-unmapped',
        actorUsername: 'platform-admin',
      })
      .expect(200)

    const after = await pool.query("select role from users where auth_user_id = 'auth-user-jessie'")
    expect(after.rows[0].role).toBe('dashboard_viewer')

    const logResult = await pool.query(
      `select user_id, action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'platform_module_permissions_update'
         and object_id = $1
       order by created_at desc
       limit 1`,
      [response.body.profile.id],
    )
    expect(logResult.rows[0]).toMatchObject({
      user_id: null,
      action_type: 'platform_module_permissions_update',
      object_type: 'user_module_permissions',
      object_id: response.body.profile.id,
    })
    expect(logResult.rows[0].new_value).toMatchObject({
      mode: 'role-only',
      role: 'dashboard_viewer',
      platformActor: {
        source: 'passauth',
        actorAuthUserId: 'auth-user-unmapped',
        actorUsername: 'platform-admin',
        stokaUserId: null,
      },
    })
  })
})
