import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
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
  fixture.repository.setModuleGrant(member.id, 'label', true)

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

  expect(assignRes.body.syncResult.revokedModules).toEqual(['label'])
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

it('gracefully ignores historical retired calculator rows in module_grants and platform_role_templates without mutating historical grants', async () => {
  await fixture.createAccount('admin', { isPlatformAdmin: true })
  const member = await fixture.createAccount('legacy_member', { displayName: '历史成员' })
  fixture.repository.setModuleGrant(member.id, 'folio', true)

  const sqlitePath = join(fixture.tempDir, 'platform.sqlite')
  const db = new DatabaseSync(sqlitePath)
  try {
    db.prepare(
      `insert into module_grants (account_id, module_key, enabled, display_label, created_at, updated_at)
       values (?, 'calculator', 1, '历史测算', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run(member.id)
    db.prepare(
      `insert into platform_role_templates (
         id, name, description, module_grants_json, module_roles_json, module_permissions_json, created_at, updated_at
       ) values (
         'tpl-legacy-calc', '历史测算岗位', '含已退役 calculator 的历史模板', ?, '{}', ?,
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
       )`,
    ).run(
      JSON.stringify(['folio', 'calculator']),
      JSON.stringify({ folio: ['records.read'], calculator: ['calculate', 'save'] }),
    )
    db.prepare('update shared_accounts set role_template_id = ? where id = ?').run('tpl-legacy-calc', member.id)
  } finally {
    db.close()
  }

  const server = await fixture.createTestApp(fixture.repository)
  const admin = request.agent(server)
  await fixture.login(admin, 'admin')

  const accountsRes = await admin.get('/api/passauth/accounts').expect(200)
  const listedMember = accountsRes.body.accounts.find((item: { id: string }) => item.id === member.id)
  expect(listedMember).toBeDefined()
  expect(listedMember.grants.map((g: { moduleKey: string }) => g.moduleKey)).not.toContain('calculator')
  expect(listedMember.templateGrantOverrides).toEqual({
    extraModules: [],
    missingModules: [],
  })

  const grantsRes = await admin.get(`/api/passauth/accounts/${member.id}/module-grants`).expect(200)
  expect(grantsRes.body.grants.map((g: { moduleKey: string }) => g.moduleKey)).not.toContain('calculator')

  const statusRes = await admin.get(`/api/passauth/accounts/${member.id}/module-access-status`).expect(200)
  expect(statusRes.body).not.toHaveProperty('calculator')

  const templatesRes = await admin.get('/api/passauth/role-templates').expect(200)
  const legacyTpl = templatesRes.body.templates.find((tpl: { id: string }) => tpl.id === 'tpl-legacy-calc')
  expect(legacyTpl).toMatchObject({
    id: 'tpl-legacy-calc',
    name: '历史测算岗位',
    moduleKeys: ['folio'],
    modulePermissions: { folio: ['records.read'] },
  })

  const savedRes = await admin
    .put(`/api/passauth/role-templates/${legacyTpl.id}`)
    .send({
      name: legacyTpl.name,
      description: '已重新保存',
      moduleKeys: legacyTpl.moduleKeys,
      moduleRoles: legacyTpl.moduleRoles,
      modulePermissions: legacyTpl.modulePermissions,
    })
    .expect(200)
  expect(savedRes.body.template).toMatchObject({
    id: 'tpl-legacy-calc',
    description: '已重新保存',
    moduleKeys: ['folio'],
    modulePermissions: { folio: ['records.read'] },
  })

  const verifyDb = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    const historicalGrant = verifyDb
      .prepare("select account_id, module_key, enabled, display_label from module_grants where account_id = ? and module_key = 'calculator'")
      .get(member.id)
    expect(historicalGrant).toEqual({
      account_id: member.id,
      module_key: 'calculator',
      enabled: 1,
      display_label: '历史测算',
    })
  } finally {
    verifyDb.close()
  }
})
