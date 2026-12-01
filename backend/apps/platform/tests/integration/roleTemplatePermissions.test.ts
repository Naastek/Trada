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

it('applies bound role template permissions (and minimal defaults when unconfigured) on single and batch module grants', async () => {
  await fixture.createAccount('admin', { isPlatformAdmin: true })
  const boundMember = await fixture.createAccount('sales_alice', { displayName: '爱丽丝' })
  const unboundMember = await fixture.createAccount('ops_bob', { displayName: '鲍勃' })

  const capabilityCatalogs: Record<string, CapabilityState> = {
    folio: {
      catalog: [
        { key: 'records.view', label: '查看资料', group: '资料' },
        { key: 'records.create', label: '新增资料', group: '资料', requires: ['records.view'] },
        { key: 'records.edit', label: '编辑资料', group: '资料', requires: ['records.view'] },
        { key: 'system.manage', label: '系统管理', group: '管理', adminOnly: true },
      ],
      defaultPermissionKeys: ['records.view', 'records.create', 'records.edit'],
      effectivePermissionKeys: ['records.view', 'records.create', 'records.edit'],
      deniedKeys: [],
      version: 1,
      locked: false,
    },
    expenses: {
      catalog: [
        { key: 'batches.view', label: '查看本人报销', group: '报销' },
        { key: 'batches.create', label: '创建本人报销', group: '报销', requires: ['batches.view'] },
        { key: 'approvals.submit', label: '提交飞书审批', group: '审批', requires: ['batches.view'] },
        { key: 'rules.manage', label: '维护规则', group: '管理', adminOnly: true },
      ],
      defaultPermissionKeys: ['batches.view', 'batches.create', 'approvals.submit'],
      effectivePermissionKeys: ['batches.view', 'batches.create', 'approvals.submit'],
      deniedKeys: [],
      version: 1,
      locked: false,
    },
  }

  const capabilityClient = {
    get: vi.fn(async (app: string) => capabilityCatalogs[app] ?? capabilityCatalogs.folio),
    set: vi.fn(async (app: string, _id: string, input: { deniedKeys: string[]; version: number }) => {
      const base = capabilityCatalogs[app] ?? capabilityCatalogs.folio
      return {
        ...base,
        version: input.version + 1,
        deniedKeys: input.deniedKeys,
        effectivePermissionKeys: base.catalog
          .filter((item) => !item.adminOnly && !input.deniedKeys.includes(item.key))
          .map((item) => item.key),
      }
    }),
  }

  const moduleAdminClient: ModuleAdminClient = {
    getFormDeskPermissions: vi.fn(),
    setFormDeskCustomerPermissions: vi.fn(),
    getStokaPermissions: vi.fn(),
    setStokaRole: vi.fn(),
    provisionPactaProfile: vi.fn(async (authUserId, input) => ({
      authUserId,
      username: input.username,
      displayName: input.displayName,
      role: 'dispatcher' as const,
      customerGroupIds: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    setModuleEffectivePermissions: vi.fn(async (_moduleKey, _authUserId, input) => ({
      pagePermissions: {
        catalog: [],
        role: 'dispatcher',
        roleLabel: '',
        roleDefaultPermissionKeys: [],
        overrides: { allow: [], deny: [] },
        effectivePermissionKeys: input.permissionKeys,
        locked: false,
      },
    })),
  }

  const server = await fixture.createTestApp(fixture.repository, {
    capabilityAdminClient: capabilityClient,
    moduleAdminClient,
  })
  const admin = request.agent(server)
  await fixture.login(admin, 'admin')

  const tplRes = await admin
    .post('/api/passauth/role-templates')
    .send({
      name: '销售专员',
      description: '仅查看资料和合同只读',
      moduleKeys: ['folio', 'pacta'],
      moduleRoles: {},
      modulePermissions: {
        folio: ['records.view'],
        pacta: ['pacta.contracts.read'],
      },
    })
    .expect(201)

  // Bind template without auto-enabling modules so we can test granting one by one
  await admin
    .put(`/api/passauth/accounts/${boundMember.id}/role-template`)
    .send({ roleTemplateId: tplRes.body.template.id, applyPermissions: false })
    .expect(200)

  // 1) Single grant of capability app configured in template -> applies template permissions instead of full access
  const folioGrantRes = await admin
    .put(`/api/passauth/accounts/${boundMember.id}/module-grants/folio`)
    .send({ enabled: true })
    .expect(200)

  expect(folioGrantRes.body.permissionSync).toEqual({
    source: 'role_template_permissions',
    roleTemplateName: '销售专员',
    permissionKeys: ['records.view'],
  })
  expect(capabilityClient.set).toHaveBeenCalledWith(
    'folio',
    boundMember.id,
    expect.objectContaining({
      deniedKeys: ['records.create', 'records.edit'],
      version: 1,
    }),
  )

  // 2) Single grant of role_scope app configured in template -> applies template modulePermissions
  const pactaGrantRes = await admin
    .put(`/api/passauth/accounts/${boundMember.id}/module-grants/pacta`)
    .send({ enabled: true })
    .expect(200)

  expect(pactaGrantRes.body.permissionSync).toEqual({
    source: 'role_template_permissions',
    roleTemplateName: '销售专员',
    permissionKeys: ['pacta.contracts.read'],
  })
  expect(moduleAdminClient.setModuleEffectivePermissions).toHaveBeenCalledWith(
    'pacta',
    boundMember.id,
    expect.objectContaining({ permissionKeys: ['pacta.contracts.read'] }),
  )

  // 3) Single grant of capability app NOT in template -> initializes minimal root capabilities only
  const expensesGrantRes = await admin
    .put(`/api/passauth/accounts/${boundMember.id}/module-grants/expenses`)
    .send({ enabled: true })
    .expect(200)

  expect(expensesGrantRes.body.permissionSync).toEqual({
    source: 'minimal_default',
    roleTemplateName: '销售专员',
    permissionKeys: ['batches.view'],
  })
  expect(capabilityClient.set).toHaveBeenCalledWith(
    'expenses',
    boundMember.id,
    expect.objectContaining({
      deniedKeys: ['batches.create', 'approvals.submit'],
      version: 1,
    }),
  )

  // 4) Batch grant for unbound member -> initializes minimal root capabilities instead of full access
  capabilityClient.set.mockClear()
  const batchRes = await admin
    .post('/api/passauth/apps/folio/grants')
    .send({ accountIds: [unboundMember.id] })
    .expect(200)

  expect(batchRes.body.grantedAccountIds).toEqual([unboundMember.id])
  expect(batchRes.body.warnings).toEqual([])
  expect(capabilityClient.set).toHaveBeenCalledWith(
    'folio',
    unboundMember.id,
    expect.objectContaining({
      deniedKeys: ['records.create', 'records.edit'],
      version: 1,
    }),
  )
})
