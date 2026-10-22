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
  it('updates FormDesk customer permissions through the FormDesk internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
        setFormDeskCustomerPermissions: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            authUserId,
            id: 'fd-operator',
            username: 'operator',
            displayName: '运营账号',
            customerIds: input.customerIds,
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/customer-permissions`)
      .send({ customerIds: ['customer-a', 'customer-b'], confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/customer-permissions`)
      .send({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          customerIds: ['customer-a', 'customer-b'],
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      customerIds: ['customer-a', 'customer-b'],
    })
  })

  it('updates Stoka role-owned business permissions through the Stoka internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            rolePermissions: [],
            profile: {
              authUserId,
              id: 'sk-operator',
              username: 'operator',
              displayName: 'Operator',
              role: input.role,
              status: input.status ?? 'active',
              modulePermissions: { mode: 'role-only', role: input.role, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/role`)
      .send({ role: 'dashboard_viewer', confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/role`)
      .send({ role: 'dashboard_viewer', status: 'inactive', confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          role: 'dashboard_viewer',
          status: 'inactive',
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      role: 'dashboard_viewer',
      status: 'inactive',
      modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
    })
  })

  it('updates Stoka default managed customers through the Stoka internal adapter', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({
          customers: [
            { id: 'CUST-001', name: '塔斯汀', status: 'active' },
            { id: 'CUST-002', name: '正新', status: 'active' },
          ],
          profile: {
            authUserId: operator.id,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'key_account',
            status: 'active',
            defaultManagedCustomerIds: [],
            modulePermissions: { mode: 'role-only', role: 'key_account', permissions: [] },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          rolePermissions: [],
        }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka role update')
        },
        setStokaDefaultManagedCustomers: async (authUserId, input) => {
          calls.push({ authUserId, input })
          return {
            authUserId,
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'key_account',
            status: 'active',
            defaultManagedCustomerIds: input.customerIds,
            modulePermissions: { mode: 'role-only', role: 'key_account', permissions: [] },
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
      },
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/default-managed-customers`)
      .send({ customerIds: ['CUST-001'], confirmation: 'wrong' })
      .expect(400)

    const response = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/default-managed-customers`)
      .send({ customerIds: ['CUST-001', 'CUST-002'], confirmation: 'operator' })
      .expect(200)

    expect(calls).toEqual([
      {
        authUserId: operator.id,
        input: {
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
          customerIds: ['CUST-001', 'CUST-002'],
          targetIsPlatformAdmin: false,
        },
      },
    ])
    expect(response.body.profile).toMatchObject({
      authUserId: operator.id,
      username: 'operator',
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
    })
  })

  it('updates per-app roles, customer scopes, and page permission overrides through module adapters', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const calls: unknown[] = []
    const pagePermissions = {
      catalog: [{ key: 'documents.read', label: '查看单据', group: '单据' }],
      role: 'user',
      roleLabel: '普通用户',
      roleDefaultPermissionKeys: ['documents.read'],
      overrides: { allow: ['documents.export'], deny: ['settings.manage'] },
      effectivePermissionKeys: ['documents.read', 'documents.export'],
      locked: false,
    }
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk customer update')
        },
        setFormDeskRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'formdesk', operation: 'role', authUserId, input })
          return {
            profile: {
              authUserId,
              id: 'fd-operator',
              username: 'operator',
              displayName: 'Operator',
              role: 'admin',
              customerIds: [],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: { ...pagePermissions, role: 'admin', roleLabel: '管理员' },
          }
        },
        setFormDeskPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'formdesk', operation: 'page-permissions', authUserId, input })
          return { pagePermissions }
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [], customers: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka role update')
        },
        setStokaCustomerScope: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'stoka', operation: 'customer-scope', authUserId, input })
          return { customerScope: { customerIds: ['CUST-001'], locked: false } }
        },
        setStokaPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'stoka', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'planner', roleLabel: '内部计划员' } }
        },
        getSealPermissions: async () => ({ profile: null, pagePermissions }),
        setSealRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'seal', operation: 'role', authUserId, input })
          return {
            profile: {
              authUserId,
              username: 'operator',
              displayName: 'Operator',
              role: 'operator',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: { ...pagePermissions, role: 'operator', roleLabel: '用印员' },
          }
        },
        setSealPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'seal', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'operator', roleLabel: '用印员' } }
        },
        setRicherRole: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'richer', operation: 'role', authUserId, input })
          return { profile: { authUserId, role: 'finance', status: 'active' }, effectiveRole: 'finance' }
        },
        setRicherPagePermissions: async (authUserId: string, input: unknown) => {
          calls.push({ moduleKey: 'richer', operation: 'page-permissions', authUserId, input })
          return { pagePermissions: { ...pagePermissions, role: 'finance', roleLabel: '财务' } }
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'guest', confirmation: 'wrong' })
      .expect(400)

    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'guest', confirmation: 'operator' })
      .expect(400)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'admin', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/page-permissions`)
      .send({ allowKeys: ['documents.export'], denyKeys: ['settings.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/customer-scope`)
      .send({ customerIds: ['CUST-001'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/stoka/page-permissions`)
      .send({ allowKeys: ['inventory.write'], denyKeys: ['settings.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/seal/role`)
      .send({ role: 'operator', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/seal/page-permissions`)
      .send({ allowKeys: ['cases.archive'], denyKeys: ['assets.manage'], confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/richer/role`)
      .send({ role: 'finance', status: 'active', confirmation: 'operator' })
      .expect(200)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/richer/page-permissions`)
      .send({ allowKeys: ['settlements.manage'], denyKeys: ['master_data.parties.create'], confirmation: 'operator' })
      .expect(200)

    const actor = {
      actorAuthUserId: adminAccount.id,
      actorUsername: 'admin',
      actorDisplayName: 'admin',
    }
    expect(calls).toEqual([
      {
        moduleKey: 'formdesk',
        operation: 'role',
        authUserId: operator.id,
        input: { ...actor, role: 'admin', targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'formdesk',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['documents.export'], denyKeys: ['settings.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'stoka',
        operation: 'customer-scope',
        authUserId: operator.id,
        input: { ...actor, customerIds: ['CUST-001'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'stoka',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['inventory.write'], denyKeys: ['settings.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'seal',
        operation: 'role',
        authUserId: operator.id,
        input: { ...actor, role: 'operator', targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'seal',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: { ...actor, allowKeys: ['cases.archive'], denyKeys: ['assets.manage'], targetIsPlatformAdmin: false },
      },
      {
        moduleKey: 'richer',
        operation: 'role',
        authUserId: operator.id,
        input: {
          ...actor,
          role: 'finance',
          status: 'active',
          reason: 'PassAuth 账号中心调整管理会计角色',
          targetIsPlatformAdmin: false,
        },
      },
      {
        moduleKey: 'richer',
        operation: 'page-permissions',
        authUserId: operator.id,
        input: {
          ...actor,
          allowKeys: ['settlements.manage'],
          denyKeys: ['master_data.parties.create'],
          targetIsPlatformAdmin: false,
        },
      },
    ])
  })
})
