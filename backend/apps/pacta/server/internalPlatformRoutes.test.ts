import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const INTERNAL_TOKEN = 'test-pacta-internal-token-0123456789'

async function createInternalFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, availability, fields) VALUES
      ('grp-zx', 'groups', 'FG-000001', 'available', '{"集团名称":"正新集团"}'::jsonb),
      ('grp-hn', 'groups', 'FG-000002', 'available', '{"集团名称":"华南集团"}'::jsonb),
      ('grp-archived', 'groups', 'FG-000003', 'archived', '{"集团名称":"停用集团"}'::jsonb)
  `)

  const app = createPactaApp(store, {
    internalToken: INTERNAL_TOKEN,
    platformAuthMode: 'required',
    verifySessionIdentity: async () => {
      throw Object.assign(new Error('unauthorized'), { status: 401 })
    },
  })

  return { pool, store, app }
}

describe('Pacta internal platform permission routes', () => {
  it('enforces x-trada-internal-token on all /internal/platform endpoints', async () => {
    const { app } = await createInternalFixture()

    await request(app).get('/internal/platform/health').expect(401)
    await request(app)
      .get('/internal/platform/health')
      .set('x-trada-internal-token', 'wrong-token')
      .expect(401)
    await request(app).get('/internal/platform/users').expect(401)
    await request(app).get('/internal/platform/users/user-1/business-permissions').expect(401)
    await request(app)
      .put('/internal/platform/users/user-1/role')
      .send({ role: 'admin' })
      .expect(401)
    await request(app)
      .put('/internal/platform/users/user-1/customer-groups')
      .send({ customerGroupIds: ['grp-zx'] })
      .expect(401)

    const health = await request(app)
      .get('/internal/platform/health')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .expect(200)
    expect(health.body).toEqual({ status: 'ok', app: 'pacta' })
  })

  it('provisions profiles, updates roles and customer groups with audit logs, and locks platform admins', async () => {
    const { app, pool } = await createInternalFixture()

    // Active customer groups only
    const groupsRes = await request(app)
      .get('/internal/platform/customer-groups')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .expect(200)
    expect(groupsRes.body.customerGroups).toEqual([
      { id: 'grp-zx', code: 'FG-000001', name: '正新集团' },
      { id: 'grp-hn', code: 'FG-000002', name: '华南集团' },
    ])

    // Unprovisioned profile returns 404
    await request(app)
      .get('/internal/platform/users/auth-user-1/profile')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .expect(404)

    // Provision profile
    const provisionRes = await request(app)
      .put('/internal/platform/users/auth-user-1/profile')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({
        username: 'zhangsan',
        displayName: '张三',
        defaultRole: 'dispatcher',
        targetIsPlatformAdmin: false,
        actorAuthUserId: 'admin-1',
      })
      .expect(200)
    expect(provisionRes.body.profile).toMatchObject({
      authUserId: 'auth-user-1',
      username: 'zhangsan',
      displayName: '张三',
      role: 'dispatcher',
      customerGroupIds: [],
    })

    // Update role to admin
    const roleRes = await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({
        role: 'admin',
        actorAuthUserId: 'admin-1',
        targetIsPlatformAdmin: false,
      })
      .expect(200)
    expect(roleRes.body.profile.role).toBe('admin')
    expect(roleRes.body.effectiveRole).toBe('admin')

    // Invalid role rejected
    await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({ role: 'superadmin', actorAuthUserId: 'admin-1', targetIsPlatformAdmin: false })
      .expect(400)

    // Update customer groups
    const scopeRes = await request(app)
      .put('/internal/platform/users/auth-user-1/customer-groups')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({
        customerGroupIds: ['grp-zx', 'grp-zx', 'grp-hn'],
        actorAuthUserId: 'admin-1',
        targetIsPlatformAdmin: false,
      })
      .expect(200)
    expect(scopeRes.body.profile.customerGroupIds).toEqual(['grp-zx', 'grp-hn'])
    expect(scopeRes.body.customerScope).toEqual({
      customerGroupIds: ['grp-zx', 'grp-hn'],
      locked: false,
    })

    // Platform admin target is locked and cannot be mutated
    const adminPerms = await request(app)
      .get('/internal/platform/users/auth-user-1/business-permissions?targetIsPlatformAdmin=true')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .expect(200)
    expect(adminPerms.body.effectiveRole).toBe('admin')
    expect(adminPerms.body.customerScope).toEqual({ customerGroupIds: [], locked: true })

    await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({ role: 'dispatcher', actorAuthUserId: 'admin-1', targetIsPlatformAdmin: true })
      .expect(409)

    await request(app)
      .put('/internal/platform/users/auth-user-1/customer-groups')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .send({ customerGroupIds: ['grp-zx'], actorAuthUserId: 'admin-1', targetIsPlatformAdmin: true })
      .expect(409)

    // Bulk users endpoint
    const usersRes = await request(app)
      .get('/internal/platform/users')
      .set('x-trada-internal-token', INTERNAL_TOKEN)
      .expect(200)
    expect(usersRes.body.users).toHaveLength(1)
    expect(usersRes.body.customerGroups).toHaveLength(2)

    // Audit logs recorded
    const audits = await pool.query(`SELECT action, actor_auth_user_id, target_id FROM pacta.audit_logs ORDER BY created_at ASC`)
    expect(audits.rows.map((r) => r.action)).toEqual([
      'platform_update_user_role',
      'platform_update_user_customer_groups',
    ])
  })
})
