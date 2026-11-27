import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { roleFromDatabase } from './permissions.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

const INTERNAL_TOKEN = 'internal-secret'

describe('Seal PassAuth business permissions', () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let sqlitePath = ''
  let repository: Repository

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-permissions-'))
    sqlitePath = join(runtimeDir, 'seal.sqlite')
    repository = createRepository({
      sqlitePath,
      storageDir: join(runtimeDir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-user-1', {
      username: 'operator',
      displayName: 'Operator',
    })
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  function appWithOperator() {
    return testServers.listen(createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      internalPlatformToken: INTERNAL_TOKEN,
    }))
  }

  it('returns the Seal permission catalog and resolves role defaults plus allow/deny overrides', async () => {
    const app = await appWithOperator()

    const initial = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)

    expect(initial.body.permissionCatalog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'page.workbench', label: '工作台', group: '页面' }),
        expect.objectContaining({ key: 'page.drafts', label: '收件箱', group: '页面' }),
        expect.objectContaining({ key: 'page.archive', label: '用印归档', group: '页面' }),
        expect.objectContaining({ key: 'page.assets', label: '印章与签名', group: '页面' }),
        expect.objectContaining({ key: 'case.search', label: '搜索用印归档', group: '用印归档' }),
        expect.objectContaining({ key: 'asset.signature.manage', label: '个人签名维护', group: '印章与签名' }),
        expect.objectContaining({ key: 'asset.stamp.manage', label: '企业印章维护', group: '印章与签名' }),
        expect.objectContaining({ key: 'audit.read', label: '查看变更记录', group: '审计' }),
      ]),
    )
    expect(initial.body.role).toBe('operator')
    expect(initial.body.locked).toBe(false)
    expect(initial.body.effectivePermissions).toEqual(expect.arrayContaining(['case.create', 'case.finalize']))
    expect(initial.body.effectivePermissions).not.toContain('asset.stamp.manage')

    const updated = await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [
          { key: 'case.finalize', effect: 'deny' },
          { key: 'asset.stamp.manage', effect: 'allow' },
        ],
        actorAuthUserId: 'auth-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(updated.body.overrides).toEqual([
      { key: 'asset.stamp.manage', effect: 'allow' },
      { key: 'case.finalize', effect: 'deny' },
    ])
    expect(updated.body.effectivePermissions).toEqual(expect.arrayContaining(['asset.stamp.manage']))
    expect(updated.body.effectivePermissions).not.toContain('case.finalize')
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'platform_permission_overrides_updated',
          actorAuthUserId: 'auth-admin',
          detail: expect.objectContaining({
            targetAuthUserId: 'auth-user-1',
            nextOverrides: [
              { key: 'asset.stamp.manage', effect: 'allow' },
              { key: 'case.finalize', effect: 'deny' },
            ],
          }),
        }),
      ]),
    )
  })

  it('exposes the PassAuth business-permissions endpoint with the permission state', async () => {
    const app = await appWithOperator()

    const response = await request(app)
      .get('/internal/platform/users/auth-user-1/business-permissions')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-1',
      username: 'operator',
      displayName: 'Operator',
    })
    expect(response.body.permissionCatalog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'page.workbench', label: '工作台', group: '页面' }),
      ]),
    )
    expect(response.body.role).toBe('operator')
    expect(response.body.locked).toBe(false)
    expect(response.body.note).toBe('Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。')
  })

  it('maps historical viewer profiles to the operator role without rewriting the database', async () => {
    const db = new DatabaseSync(sqlitePath)
    db.prepare("update seal_profiles set role = 'viewer' where auth_user_id = 'auth-user-1'").run()
    db.close()

    const app = await appWithOperator()
    const response = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)

    expect(response.body.profile.role).toBe('operator')
    expect(response.body.role).toBe('operator')
    expect(response.body.effectivePermissions).toContain('case.create')

    const verificationDb = new DatabaseSync(sqlitePath, { readOnly: true })
    const persisted = verificationDb.prepare("select role from seal_profiles where auth_user_id = 'auth-user-1'").get() as { role: string }
    verificationDb.close()
    expect(persisted.role).toBe('viewer')
  })

  it('fails closed for unknown persisted roles', () => {
    expect(() => roleFromDatabase('unexpected-role')).toThrow('Unsupported persisted Seal role')
  })

  it('locks platform administrators to the effective Seal administrator role', async () => {
    const app = await appWithOperator()

    const response = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .query({ targetIsPlatformAdmin: 'true' })
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)

    expect(response.body.locked).toBe(true)
    expect(response.body.role).toBe('admin')
    expect(response.body.profile.role).toBe('admin')
    expect(response.body.effectivePermissions).toContain('asset.stamp.manage')

    await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        role: 'operator',
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-admin',
      })
      .expect(409, { message: '平台管理员在 Seal 中始终是管理员' })

    await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [{ key: 'case.finalize', effect: 'deny' }],
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-admin',
      })
      .expect(409, { message: '平台管理员始终拥有 Seal 全部权限' })

    const unlocked = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)
    expect(unlocked.body.role).toBe('operator')
    expect(unlocked.body.locked).toBe(false)
    expect(unlocked.body.overrides).toEqual([])
  })

  it('updates the local Seal role through the PassAuth-facing setter and audits the change', async () => {
    const app = await appWithOperator()

    const response = await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        role: 'admin',
        password: 'do-not-log',
        actorAuthUserId: 'auth-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(response.body.role).toBe('admin')
    expect(response.body.effectivePermissions).toEqual(expect.arrayContaining(['page.archive', 'case.download_pdf', 'case.create']))
    const roleAudit = repository.listAuditLogs().find((log) => log.action === 'platform_role_updated')
    expect(roleAudit).toEqual(
      expect.objectContaining({
        actorAuthUserId: 'auth-admin',
        detail: expect.objectContaining({
          previousRole: 'operator',
          nextRole: 'admin',
          targetAuthUserId: 'auth-user-1',
        }),
      }),
    )
    expect(JSON.stringify(roleAudit?.detail)).not.toContain('do-not-log')
  })

  it('disables and restores an ordinary Seal profile through the PassAuth-facing setter', async () => {
    const app = await appWithOperator()

    const disabled = await request(app)
      .put('/internal/platform/users/auth-user-1/status')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        status: 'inactive',
        actorAuthUserId: 'auth-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(disabled.body.profile.status).toBe('inactive')

    const restored = await request(app)
      .put('/internal/platform/users/auth-user-1/status')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        status: 'active',
        actorAuthUserId: 'auth-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(restored.body.profile.status).toBe('active')
    expect(repository.listAuditLogs().filter((log) => log.action === 'platform_profile_status_updated')).toEqual([
      expect.objectContaining({
        actorAuthUserId: 'auth-admin',
        detail: {
          targetAuthUserId: 'auth-user-1',
          previousStatus: 'active',
          nextStatus: 'inactive',
        },
      }),
      expect.objectContaining({
        actorAuthUserId: 'auth-admin',
        detail: {
          targetAuthUserId: 'auth-user-1',
          previousStatus: 'inactive',
          nextStatus: 'active',
        },
      }),
    ])
  })

  it('validates Seal status updates and locks platform administrators to active', async () => {
    const app = await appWithOperator()

    await request(app)
      .put('/internal/platform/users/auth-user-1/status')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({ status: 'disabled', actorAuthUserId: 'auth-admin' })
      .expect(400, { message: 'Seal profile 状态必须是 active 或 inactive' })

    await request(app)
      .put('/internal/platform/users/auth-user-1/status')
      .set('X-Trada-Internal-Token', 'wrong-token')
      .send({ status: 'inactive', actorAuthUserId: 'auth-admin' })
      .expect(401, { message: '内部接口认证失败' })

    await request(app)
      .put('/internal/platform/users/auth-user-1/status')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        status: 'inactive',
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'auth-admin',
      })
      .expect(409, { message: '平台管理员在 Seal 中始终启用' })

    expect(repository.getProfileByAuthUserId('auth-user-1')?.status).toBe('active')
    expect(repository.listAuditLogs().filter((log) => log.action === 'platform_profile_status_updated')).toEqual([])
  })

  it('enforces effective permissions on Seal API routes', async () => {
    const app = await appWithOperator()

    await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [{ key: 'case.create', effect: 'deny' }],
        actorAuthUserId: 'auth-admin',
      })
      .expect(200)

    await request(app)
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(403, { message: 'Seal 权限不足：新建用印' })
  })

  it('requires the search permission only when the cases endpoint is queried', async () => {
    const app = await appWithOperator()

    await request(app)
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)

    await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [{ key: 'case.search', effect: 'deny' }],
        actorAuthUserId: 'auth-admin',
      })
      .expect(200)

    await request(app)
      .get('/api/cases')
      .expect(200)

    await request(app)
      .get('/api/cases')
      .query({ query: '客户' })
      .expect(403, { message: 'Seal 权限不足：搜索用印归档' })
  })

  it('protects audit log reads with the effective audit permission', async () => {
    const app = await appWithOperator()

    await request(app)
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)

    await request(app)
      .get('/api/audit-logs')
      .expect(403, { message: 'Seal 权限不足：查看变更记录' })

    const updated = await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [{ key: 'audit.read', effect: 'allow' }],
        actorAuthUserId: 'auth-admin',
      })
      .expect(200)
    expect(updated.body.effectivePermissions).toContain('audit.read')

    const auditLogs = await request(app)
      .get('/api/audit-logs')
      .expect(200)

    expect(auditLogs.body.auditLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'case_created', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'platform_permission_overrides_updated', actorAuthUserId: 'auth-admin' }),
      ]),
    )
  })

  it('lets a verified platform administrator override an inactive local profile without changing it', async () => {
    const db = new DatabaseSync(sqlitePath)
    db.prepare("update seal_profiles set status = 'inactive' where auth_user_id = ?").run('auth-user-1')
    db.close()
    let isPlatformAdmin = false

    const app = await testServers.listen(createApp(repository, {
      internalPlatformToken: INTERNAL_TOKEN,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-1',
        username: 'operator',
        displayName: 'Operator',
        isPlatformAdmin,
        moduleKey: 'seal',
      }),
      listTransferUsers: async () => [],
    }))

    await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_session=session-token')
      .expect(403, { message: 'Seal 本地账号不存在或已停用' })

    isPlatformAdmin = true
    const admitted = await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_session=admin-session-token')
      .expect(200)

    expect(admitted.body.currentUser).toMatchObject({
      authUserId: 'auth-user-1',
      role: 'admin',
      isPlatformAdmin: true,
    })
    expect(admitted.body.currentUser.effectivePermissionKeys).toContain('asset.stamp.manage')

    const effectiveState = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .query({ targetIsPlatformAdmin: 'true' })
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)
    expect(effectiveState.body.profile).toMatchObject({ role: 'admin', status: 'active' })
    expect(repository.getProfileByAuthUserId('auth-user-1')?.status).toBe('inactive')

    isPlatformAdmin = false
    await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_session=demoted-session-token')
      .expect(403, { message: 'Seal 本地账号不存在或已停用' })
    expect(repository.getProfileByAuthUserId('auth-user-1')?.status).toBe('inactive')
  })

  it('keeps role and overrides intact when schema initialization and profile provisioning re-run', async () => {
    let app = await appWithOperator()
    await request(app)
      .put('/internal/platform/users/auth-user-1/role')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        role: 'admin',
        actorAuthUserId: 'auth-admin',
      })
      .expect(200)
    await request(app)
      .put('/internal/platform/users/auth-user-1/permission-overrides')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .send({
        overrides: [
          { key: 'case.create', effect: 'allow' },
          { key: 'case.download_pdf', effect: 'deny' },
        ],
        actorAuthUserId: 'auth-admin',
      })
      .expect(200)

    repository.close()
    repository = createRepository({
      sqlitePath,
      storageDir: join(runtimeDir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-user-1', {
      username: 'operator-renamed',
      displayName: 'Operator Renamed',
    })
    app = await appWithOperator()

    const response = await request(app)
      .get('/internal/platform/users/auth-user-1/permissions')
      .set('X-Trada-Internal-Token', INTERNAL_TOKEN)
      .expect(200)

    expect(response.body.profile).toEqual(expect.objectContaining({
      authUserId: 'auth-user-1',
      username: 'operator-renamed',
      displayName: 'Operator Renamed',
      role: 'admin',
    }))
    expect(response.body.overrides).toEqual([
      { key: 'case.create', effect: 'allow' },
      { key: 'case.download_pdf', effect: 'deny' },
    ])
    expect(response.body.effectivePermissions).toContain('case.create')
    expect(response.body.effectivePermissions).not.toContain('case.download_pdf')
  })
})
