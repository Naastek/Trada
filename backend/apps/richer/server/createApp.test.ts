import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import request from 'supertest'
import { describe, it } from 'vitest'
import { expect } from 'vitest'

import { createApp } from './createApp.js'
import { MemoryProfileRepository } from './profileRepository.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

describe("管理会计 service", () => {
  it('reports manifest runtime metadata without exposing unregistered routes', async () => {
    const response = await request(await httpServers.listen(createApp())).get('/api/health').expect(200)
    expect(response.body).toMatchObject({ status: 'ok', app: 'richer' })
    expect(typeof response.body.runtimeEnabled).toBe('boolean')
    await request(await httpServers.listen(createApp())).post('/api/business').expect(404)
  })

  it('rejects missing and invalid internal tokens', async () => {
    const app = createApp({
      internalPlatformToken: 'test-internal-token',
      profileRepository: new MemoryProfileRepository(),
    })

    await request(await httpServers.listen(app)).get('/internal/platform/health').expect(401, { message: '内部接口认证失败' })
    await request(await httpServers.listen(app))
      .get('/internal/platform/health')
      .set('x-trada-internal-token', 'wrong-token')
      .expect(401, { message: '内部接口认证失败' })
  })

  it('provisions profiles idempotently and preserves the assigned role', async () => {
    const repository = new MemoryProfileRepository()
    const app = createApp({ internalPlatformToken: 'test-internal-token', profileRepository: repository })
    const payload = {
      displayName: '业务员甲',
      defaultRole: 'sales',
      actorAuthUserId: 'platform-admin-1',
      actorDisplayName: '平台管理员',
      upstreamPrice: '999999.99',
    }

    const first = await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-1/profile')
      .set('x-trada-internal-token', 'test-internal-token')
      .send(payload)
      .expect(200)
    const second = await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-1/profile')
      .set('x-trada-internal-token', 'test-internal-token')
      .send({ ...payload, displayName: '业务员甲（新）', defaultRole: 'finance' })
      .expect(200)

    expect(second.body.profile.id).toBe(first.body.profile.id)
    expect(second.body.profile.role).toBe('sales')
    expect(second.body.profile.displayName).toBe('业务员甲（新）')
    expect(JSON.stringify(repository.auditEvents)).not.toContain('999999.99')
    expect(JSON.stringify(repository.auditEvents)).not.toContain('upstreamPrice')
  })

  it('updates normal roles but never allows a platform administrator to be downgraded', async () => {
    const repository = new MemoryProfileRepository()
    const app = createApp({ internalPlatformToken: 'test-internal-token', profileRepository: repository })
    const token = ['x-trada-internal-token', 'test-internal-token'] as const
    await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-2/profile')
      .set(...token)
      .send({ displayName: '财务甲', defaultRole: 'sales', actorAuthUserId: 'platform-admin-1' })
      .expect(200)

    const updated = await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-2/role')
      .set(...token)
      .send({
        role: 'finance',
        status: 'active',
        reason: '调整岗位，金额 888888.88',
        actorAuthUserId: 'platform-admin-1',
      })
      .expect(200)
    expect(updated.body.effectiveRole).toBe('finance')
    expect(JSON.stringify(repository.auditEvents)).not.toContain('888888.88')

    await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-2/role')
      .set(...token)
      .send({
        role: 'sales',
        status: 'active',
        reason: '错误降级',
        targetIsPlatformAdmin: true,
        actorAuthUserId: 'platform-admin-1',
      })
      .expect(409, { message: '平台管理员在 Richer 中始终是管理员' })

    const profile = await request(await httpServers.listen(app))
      .get('/internal/platform/users/user-2/profile?targetIsPlatformAdmin=true')
      .set(...token)
      .expect(200)
    expect(profile.body.effectiveRole).toBe('admin')
  })

  it('stores per-user function overrides in Richer while keeping platform administrators locked', async () => {
    const repository = new MemoryProfileRepository()
    const app = createApp({ internalPlatformToken: 'test-internal-token', profileRepository: repository })
    const token = ['x-trada-internal-token', 'test-internal-token'] as const
    const actor = { actorAuthUserId: 'platform-admin-1', actorDisplayName: '平台管理员' }

    await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-3/profile')
      .set(...token)
      .send({ displayName: '业务员乙', defaultRole: 'sales', ...actor })
      .expect(200)

    const initial = await request(await httpServers.listen(app))
      .get('/internal/platform/users/user-3/business-permissions')
      .set(...token)
      .expect(200)
    expect(initial.body.pagePermissions).toMatchObject({ role: 'sales', locked: false })
    expect(initial.body.pagePermissions.effectivePermissionKeys).toContain('master_data.parties.create')
    expect(initial.body.pagePermissions.effectivePermissionKeys).not.toContain('settlements.manage')
    expect(initial.body.rolePermissionDefaults).toHaveLength(3)

    const updated = await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-3/permission-overrides')
      .set(...token)
      .send({ allow: ['settlements.manage'], deny: ['master_data.parties.create'], ...actor })
      .expect(200)
    expect(updated.body.pagePermissions.overrides).toEqual({
      allow: ['settlements.manage'],
      deny: ['master_data.parties.create'],
    })
    expect(updated.body.pagePermissions.effectivePermissionKeys).toContain('settlements.manage')
    expect(updated.body.pagePermissions.effectivePermissionKeys).not.toContain('master_data.parties.create')

    const roleUpdated = await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-3/role')
      .set(...token)
      .send({ role: 'finance', status: 'active', reason: '岗位调整', ...actor })
      .expect(200)
    expect(roleUpdated.body.pagePermissions.role).toBe('finance')
    expect(roleUpdated.body.pagePermissions.overrides).toEqual(updated.body.pagePermissions.overrides)
    expect(roleUpdated.body.pagePermissions.effectivePermissionKeys).not.toContain('master_data.parties.create')
    expect(repository.auditEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'profile.permissions_changed', targetAuthUserId: 'user-3' }),
    ]))

    await request(await httpServers.listen(app))
      .put('/internal/platform/users/user-3/permission-overrides')
      .set(...token)
      .send({ allow: [], deny: [], targetIsPlatformAdmin: true, ...actor })
      .expect(409, { message: '平台管理员在 Richer 中始终拥有完整权限' })
  })
})
