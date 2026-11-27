import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../db/schemaSql'
import { createListeningTestServer } from '../../tests/fixtures/testApp'
import { createPlatformAdminRoutes } from './platformAdminRoutes'
import { defaultPermissionKeysForRole, permissionCatalog, stokaRoleCatalog } from './auth/permissions'

async function createTestApp() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.pool = pool
    next()
  })
  app.use('/internal', createPlatformAdminRoutes('internal-secret'))

  const server = await createListeningTestServer(app)
  return { pool, server }
}

describe('Stoka internal platform admin routes', () => {
  it('allows PassAuth to provision a minimal Stoka profile without owning role or password fields', async () => {
    const { pool, server } = await createTestApp()

    const response = await request(server)
      .put('/internal/platform/users/auth-user-johnson/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'johnson',
        displayName: 'Johnson',
        defaultRole: 'dashboard_viewer',
        role: 'admin',
        status: 'inactive',
        passwordHash: 'bad-password-hash',
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-johnson',
      username: 'johnson',
      displayName: 'Johnson',
      role: 'dashboard_viewer',
      status: 'active',
    })

    const users = await pool.query(
      'select username, auth_user_id, display_name, role, status, password_hash from users where auth_user_id = $1',
      ['auth-user-johnson'],
    )
    expect(users.rows).toEqual([
      expect.objectContaining({
        username: 'johnson',
        auth_user_id: 'auth-user-johnson',
        display_name: 'Johnson',
        role: 'dashboard_viewer',
        status: 'active',
      }),
    ])
    expect(users.rows[0].password_hash).not.toBe('bad-password-hash')
  })

  it('updates only PassAuth-owned identity fields when provisioning an existing Stoka profile', async () => {
    const { pool, server } = await createTestApp()

    await pool.query(
      `insert into users (id, username, auth_user_id, display_name, role, password_hash, status)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      ['USER-JOHNSON', 'johnson', 'auth-user-johnson', 'Johnson', 'planner', 'local-hash', 'inactive'],
    )

    await request(server)
      .put('/internal/platform/users/auth-user-johnson/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'johnson',
        displayName: 'Johnson Updated',
        defaultRole: 'dashboard_viewer',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const users = await pool.query(
      'select username, auth_user_id, display_name, role, status, password_hash from users where auth_user_id = $1',
      ['auth-user-johnson'],
    )
    expect(users.rows).toEqual([
      {
        username: 'johnson',
        auth_user_id: 'auth-user-johnson',
        display_name: 'Johnson Updated',
        role: 'planner',
        status: 'inactive',
        password_hash: 'local-hash',
      },
    ])
  })

  it('derives PassAuth role detail from the authoritative Stoka role defaults', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .put('/internal/platform/users/auth-user-kpnsg/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'KPNSG',
        displayName: '船期计划员',
        defaultRole: 'upstream_singapore',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    expect(response.body.profile.modulePermissions).toMatchObject({
      mode: 'role-overrides',
      role: 'upstream_singapore',
      locked: false,
      overrides: { allow: [], deny: [] },
    })

    expect(response.body.rolePermissions).toEqual(
      stokaRoleCatalog.map(({ role, label }) => ({
        role,
        label,
        permissions: defaultPermissionKeysForRole(role).map((key) => {
          const permission = permissionCatalog.find((item) => item.key === key)
          expect(permission).toBeDefined()
          const [label, access] = permission!.label.split('：', 2)
          return { label, access }
        }),
      })),
    )
  })

  it('does not advertise planner access to protected configuration or user management', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .put('/internal/platform/users/auth-user-planner/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'planner',
        displayName: '计划员',
        defaultRole: 'planner',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const planner = response.body.rolePermissions.find((permissionSet: { role: string }) => permissionSet.role === 'planner')
    const labels = planner.permissions.map((permission: { label: string; access: string }) => `${permission.label}：${permission.access}`)

    expect(planner.label).toBe('计划员')
    expect(labels).not.toContain('业务参数：维护')
    expect(labels).not.toContain('备份恢复：管理')
    expect(labels).not.toContain('用户客户范围：维护')
  })

  it('describes the administrator only through its actual Stoka permission catalog', async () => {
    const { server } = await createTestApp()

    const response = await request(server)
      .put('/internal/platform/users/auth-user-admin/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'admin',
        displayName: '管理员',
        defaultRole: 'admin',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const admin = response.body.rolePermissions.find((permissionSet: { role: string }) => permissionSet.role === 'admin')
    const labels = admin.permissions.map((permission: { label: string; access: string }) => `${permission.label}：${permission.access}`)

    expect(labels).toEqual(permissionCatalog.map((permission) => permission.label))
    expect(labels).not.toContainEqual(expect.stringMatching(/账号/))
  })

  it('returns page permission state through explicit permissions and business-permissions read endpoints', async () => {
    const { server } = await createTestApp()

    await request(server)
      .put('/internal/platform/users/auth-user-jessie/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'jessie',
        displayName: '金洁华',
        defaultRole: 'key_account',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const permissions = await request(server)
      .get('/internal/platform/users/auth-user-jessie/permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(permissions.body.pagePermissions).toMatchObject({
      catalog: expect.arrayContaining([
        expect.objectContaining({ key: 'entry.inventory.read', label: '库存与在途：查看', group: '数据录入' }),
        expect.objectContaining({
          key: 'system.backups.manage',
          overrideable: false,
          overrideReason: '仅随角色控制',
        }),
      ]),
      role: 'key_account',
      roleLabel: 'KA',
      overrides: { allow: [], deny: [] },
      locked: false,
    })
    expect(permissions.body.pagePermissions.roleDefaultPermissionKeys).toContain('entry.inventory.read')
    expect(permissions.body.pagePermissions.effectivePermissionKeys).toContain('entry.inventory.read')
    expect(permissions.body.rolePermissionDefaults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'key_account',
          label: 'KA',
          defaultPermissionKeys: expect.arrayContaining(['entry.inventory.read']),
        }),
      ]),
    )

    const businessPermissions = await request(server)
      .get('/internal/platform/users/auth-user-jessie/business-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(businessPermissions.body.customers).toEqual([])
    expect(businessPermissions.body.customerScope).toEqual({ customerIds: [], locked: false })
    expect(businessPermissions.body.pagePermissions).toEqual(permissions.body.pagePermissions)
  })
})
