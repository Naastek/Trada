import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createIdManagerFixture } from './idManagerFixture'

type IdManagerFixture = ReturnType<typeof createIdManagerFixture>
let fixture: IdManagerFixture
let repository: IdManagerFixture['repository']
let createTestApp: IdManagerFixture['createTestApp']
let createAccount: IdManagerFixture['createAccount']
let login: IdManagerFixture['login']

beforeEach(async () => {
  fixture = createIdManagerFixture()
  await fixture.setup()
  repository = fixture.repository
  createTestApp = fixture.createTestApp
  createAccount = fixture.createAccount
  login = fixture.login
})

afterEach(async () => {
  await fixture.cleanup()
})

describe('PassAuth account administration API', () => {
  it('aggregates module-owned business permissions for the selected shared account', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async (authUserId) => ({
          profile: {
            authUserId,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: ['customer-a'],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [
            { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
            { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
          ],
        }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected update')
        },
        getStokaPermissions: async (authUserId) => ({
          rolePermissions: [
            {
              role: 'planner',
              label: '内部计划员',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
          ],
          profile: {
            authUserId,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: {
              mode: 'role-only',
              role: 'planner',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        }),
        setStokaRole: async () => {
          throw new Error('unexpected update')
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        ok: true,
        data: {
          profile: {
            authUserId: operator.id,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: ['customer-a'],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [
            { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
            { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
          ],
        },
      },
      stoka: {
        ok: true,
        data: {
          rolePermissions: [
            {
              role: 'planner',
              label: '内部计划员',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
          ],
          profile: {
            authUserId: operator.id,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: {
              mode: 'role-only',
              role: 'planner',
              permissions: [{ label: '需求、分配、缺口处理', access: '读写' }],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        },
      },
      seal: {
        ok: false,
        error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
      },
      richer: {
        ok: false,
        error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
      },
      pacta: {
        ok: false,
        error: { status: 503, message: 'Pacta 模块权限管理未配置', category: 'unconfigured' },
      },
    })
  })

  it('passes target platform-admin context and exposes locked module administrator permissions', async () => {
    await createAccount('root', { isPlatformAdmin: true })
    const targetAdmin = await createAccount('admin-target', { isPlatformAdmin: true })
    const contexts: unknown[] = []
    const provisionedModules: string[] = []
    const permissionState = () => ({
      catalog: [{ key: 'documents.read', label: '查看单据', group: '单据' }],
      role: 'admin',
      roleLabel: '管理员',
      roleDefaultPermissionKeys: ['documents.read'],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: ['documents.read'],
      locked: true,
    })
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async () => {
          provisionedModules.push('formdesk')
          return {} as never
        },
        getFormDeskPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'formdesk', authUserId, context })
          return {
            profile: null,
            customers: [],
            pagePermissions: permissionState(),
          }
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        provisionStokaProfile: async () => {
          provisionedModules.push('stoka')
          return {} as never
        },
        getStokaPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'stoka', authUserId, context })
          return {
            profile: null,
            rolePermissions: [],
            customers: [],
            customerScope: { customerIds: [], locked: true },
            pagePermissions: permissionState(),
          }
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
        provisionSealProfile: async () => {
          provisionedModules.push('seal')
          return {} as never
        },
        getSealPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'seal', authUserId, context })
          return {
            profile: null,
            pagePermissions: permissionState(),
          }
        },
        provisionRicherProfile: async () => {
          provisionedModules.push('richer')
          return {} as never
        },
        getRicherPermissions: async (authUserId: string, context?: { targetIsPlatformAdmin?: boolean }) => {
          contexts.push({ moduleKey: 'richer', authUserId, context })
          return { profile: null, effectiveRole: 'admin' }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'root')
    const response = await admin.get(`/api/passauth/accounts/${targetAdmin.id}/business-permissions`).expect(200)

    expect(contexts).toEqual([
      { moduleKey: 'formdesk', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'stoka', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'seal', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
      { moduleKey: 'richer', authUserId: targetAdmin.id, context: { targetIsPlatformAdmin: true } },
    ])
    expect(provisionedModules).toEqual(['formdesk', 'stoka', 'seal', 'richer'])
    expect(response.body.formdesk.data.pagePermissions.locked).toBe(true)
    expect(response.body.stoka.data.pagePermissions.locked).toBe(true)
    expect(response.body.stoka.data.customerScope.locked).toBe(true)
    expect(response.body.seal.data.pagePermissions.locked).toBe(true)
  })

  it('rejects module business-permission mutations for platform-admin targets', async () => {
    await createAccount('root', { isPlatformAdmin: true })
    const targetAdmin = await createAccount('admin-target', { isPlatformAdmin: true })
    const calls: unknown[] = []
    const pagePermissions = {
      catalog: [],
      role: 'admin',
      roleLabel: '管理员',
      roleDefaultPermissionKeys: [],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: [],
      locked: false,
    }
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [], pagePermissions }),
        setFormDeskCustomerPermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.customer-permissions' })
          return { authUserId, customerIds: ['customer-a'] }
        },
        setFormDeskRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.role' })
          return { profile: { authUserId, role: 'admin' }, pagePermissions }
        },
        setFormDeskPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'formdesk.page-permissions' })
          return { pagePermissions }
        },
        getStokaPermissions: async () => ({
          profile: null,
          rolePermissions: [],
          customers: [],
          customerScope: { customerIds: [], locked: false },
          pagePermissions,
        }),
        setStokaRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.role' })
          return { profile: { authUserId, role: 'dashboard_viewer', status: 'inactive' } }
        },
        setStokaDefaultManagedCustomers: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.default-managed-customers' })
          return { authUserId, defaultManagedCustomerIds: ['CUST-001'] }
        },
        setStokaCustomerScope: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.customer-scope' })
          return { customerScope: { customerIds: ['CUST-001'], locked: false } }
        },
        setStokaPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'stoka.page-permissions' })
          return { pagePermissions }
        },
        getSealPermissions: async () => ({ profile: null, pagePermissions }),
        setSealRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'seal.role' })
          return { profile: { authUserId, role: 'operator' }, pagePermissions }
        },
        setSealPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'seal.page-permissions' })
          return { pagePermissions }
        },
        setRicherRole: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'richer.role' })
          return { profile: { authUserId, role: 'sales', status: 'active' }, effectiveRole: 'sales' }
        },
        setRicherPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ authUserId, input, operation: 'richer.page-permissions' })
          return { pagePermissions }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'root')

    const requests = [
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/customer-permissions`,
        body: { customerIds: ['customer-a'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/role`,
        body: { role: 'admin', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/formdesk/page-permissions`,
        body: { allowKeys: ['documents.export'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/role`,
        body: { role: 'dashboard_viewer', status: 'inactive', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/default-managed-customers`,
        body: { customerIds: ['CUST-001'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/customer-scope`,
        body: { customerIds: ['CUST-001'], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/stoka/page-permissions`,
        body: { allowKeys: ['inventory.write'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/seal/role`,
        body: { role: 'operator', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/seal/page-permissions`,
        body: { allowKeys: ['cases.read'], denyKeys: [], confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/richer/role`,
        body: { role: 'sales', status: 'active', confirmation: 'admin-target' },
      },
      {
        path: `/api/passauth/accounts/${targetAdmin.id}/business-permissions/richer/page-permissions`,
        body: { allowKeys: ['settlements.manage'], denyKeys: [], confirmation: 'admin-target' },
      },
    ]

    for (const { path, body } of requests) {
      await admin.put(path).send(body).expect(409)
    }
    expect(calls).toEqual([])
  })

  it('returns module-level business permission errors without hiding the healthy module', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({
          profile: null,
          customers: [{ id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' }],
        }),
        getStokaPermissions: async () => {
          throw Object.assign(new Error('credential=secret leaked by Stoka'), { status: 503 })
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body.formdesk).toEqual({
      ok: true,
      data: {
        profile: null,
        customers: [{ id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' }],
      },
    })
    expect(response.body.stoka).toEqual({
      ok: false,
      error: {
        status: 502,
        message: '模块服务请求失败',
        category: 'connection',
      },
    })
    expect(response.body.seal).toEqual({
      ok: false,
      error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
    })
    expect(response.body.richer).toEqual({
      ok: false,
      error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
    })
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
  })

  it('returns per-module unconfigured results when module permission management is not configured', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = await createTestApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/business-permissions`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        ok: false,
        error: { status: 503, message: 'FormDesk 模块权限管理未配置', category: 'unconfigured' },
      },
      stoka: {
        ok: false,
        error: { status: 503, message: 'Stoka 模块权限管理未配置', category: 'unconfigured' },
      },
      seal: {
        ok: false,
        error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
      },
      richer: {
        ok: false,
        error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
      },
      pacta: {
        ok: false,
        error: { status: 503, message: 'Pacta 模块权限管理未配置', category: 'unconfigured' },
      },
    })
  })

})
