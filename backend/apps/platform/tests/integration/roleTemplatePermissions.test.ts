import request from 'supertest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createIdManagerFixture } from './idManagerFixture'
import type { CapabilityState } from '../../server/capabilityAdminClient'
import type { ModuleAdminClient } from '../../server/moduleAdminClient'

let fixture: ReturnType<typeof createIdManagerFixture>

beforeEach(async () => {
  fixture = createIdManagerFixture()
  await fixture.setup()
})

afterEach(async () => {
  await fixture.cleanup()
})

it('creates and applies roleless modulePermissions templates across profile and capability apps, and exposes unified catalogs/permissions APIs', async () => {
  await fixture.createAccount('admin', { isPlatformAdmin: true })
  const member = await fixture.createAccount('liuxiaoyang', { displayName: '刘晓阳' })
  fixture.repository.setModuleGrant(member.id, 'calculator', true)

  const folioState: CapabilityState = {
    catalog: [
      { key: 'records.read', label: '查看资料', group: '资料' },
      { key: 'records.create', label: '新增资料', group: '资料' },
    ],
    defaultPermissionKeys: ['records.read', 'records.create'],
    effectivePermissionKeys: ['records.read', 'records.create'],
    deniedKeys: [],
    version: 2,
    locked: false,
  }
  const capabilityClient = {
    get: vi.fn(async () => folioState),
    set: vi.fn(async (_app, _id, input: { deniedKeys: string[]; version: number }) => ({
      ...folioState,
      version: input.version + 1,
      deniedKeys: input.deniedKeys,
      effectivePermissionKeys: folioState.catalog
        .map((item) => item.key)
        .filter((key) => !input.deniedKeys.includes(key)),
    })),
  }

  const moduleAdminClient: ModuleAdminClient = {
    getFormDeskPermissions: vi.fn(),
    setFormDeskCustomerPermissions: vi.fn(),
    getStokaPermissions: vi.fn(),
    setStokaRole: vi.fn(),
    provisionRicherProfile: vi.fn(async (authUserId, input) => ({
      authUserId,
      id: 'richer-1',
      displayName: input.displayName,
      role: 'sales' as const,
      status: 'active' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    provisionPactaProfile: vi.fn(async (authUserId, input) => ({
      authUserId,
      username: input.username,
      displayName: input.displayName,
      role: 'dispatcher' as const,
      customerGroupIds: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    setModuleEffectivePermissions: vi.fn(async (moduleKey, _authUserId, input) => ({
      pagePermissions: {
        catalog: [],
        role: moduleKey === 'richer' ? 'sales' : 'dispatcher',
        roleLabel: '',
        roleDefaultPermissionKeys: [],
        overrides: { allow: [], deny: [] },
        effectivePermissionKeys: input.permissionKeys,
        locked: false,
      },
    })),
    getModulePermissionCatalog: vi.fn(async (moduleKey) => ({
      moduleKey,
      catalog: [{ key: `${moduleKey}.sample`, label: '示例', group: '测试' }],
      defaultPermissionKeys: [`${moduleKey}.sample`],
    })),
  }

  const server = await fixture.createTestApp(fixture.repository, {
    capabilityAdminClient: capabilityClient,
    moduleAdminClient,
  })
  const admin = request.agent(server)
  await fixture.login(admin, 'admin')

  const catalogsRes = await admin.get('/api/passauth/permission-catalogs').expect(200)
  expect(catalogsRes.body.catalogs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ moduleKey: 'richer', paradigm: 'profile_permissions', available: true }),
      expect.objectContaining({ moduleKey: 'pacta', paradigm: 'profile_permissions', available: true }),
      expect.objectContaining({ moduleKey: 'folio', paradigm: 'capability', available: true }),
    ]),
  )

  const createdTpl = await admin
    .post('/api/passauth/role-templates')
    .send({
      name: '供应链与合同对账',
      description: '合同对账与全局毛利只读',
      moduleKeys: ['richer', 'pacta', 'folio'],
      moduleRoles: {},
      modulePermissions: {
        richer: ['data.scope.global'],
        pacta: ['pacta.contracts.read', 'pacta.customer_scope.all'],
        folio: ['records.read'],
      },
    })
    .expect(201)

  expect(createdTpl.body.template.modulePermissions).toEqual({
    richer: ['data.scope.global'],
    pacta: ['pacta.contracts.read', 'pacta.customer_scope.all'],
    folio: ['records.read'],
  })

  const assignRes = await admin
    .put(`/api/passauth/accounts/${member.id}/role-template`)
    .send({
      roleTemplateId: createdTpl.body.template.id,
      applyPermissions: true,
      revokeUnlistedModules: true,
    })
    .expect(200)

  expect(assignRes.body.syncResult.revokedModules).toEqual(['calculator'])
  expect(assignRes.body.syncResult.enabledModules).toEqual(expect.arrayContaining(['richer', 'pacta', 'folio']))
  expect(assignRes.body.syncResult.syncedPermissions).toEqual([
    { moduleKey: 'richer', permissionKeys: ['data.scope.global'] },
    { moduleKey: 'folio', permissionKeys: ['records.read'] },
    { moduleKey: 'pacta', permissionKeys: ['pacta.contracts.read', 'pacta.customer_scope.all'] },
  ])
  expect(capabilityClient.set).toHaveBeenCalledWith(
    'folio',
    member.id,
    expect.objectContaining({ deniedKeys: ['records.create'], version: 2 }),
  )

  await admin
    .put(`/api/passauth/accounts/${member.id}/permissions/pacta`)
    .send({ permissionKeys: ['pacta.contracts.read', 'pacta.contracts.assign_owner'] })
    .expect(200)
  expect(moduleAdminClient.setModuleEffectivePermissions).toHaveBeenCalledWith(
    'pacta',
    member.id,
    expect.objectContaining({ permissionKeys: ['pacta.contracts.read', 'pacta.contracts.assign_owner'] }),
  )
})
