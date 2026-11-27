import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { type ModuleProfileProvisionInput, type StokaProfileProvisionInput } from '../../server/moduleAdminClient'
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
  it('provisions module-local profiles when a shared module grant is enabled', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '运营账号' })
    const inventoryUpdater = await createAccount('AAstar', { displayName: 'AAstar' })
    const calls: unknown[] = []
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'formdesk', authUserId, input })
          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          calls.push({ moduleKey: 'stoka', authUserId, input })
          return {
            profile: {
              authUserId,
              id: 'sk-operator',
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [] }),
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin.put(`/api/passauth/accounts/${operator.id}/module-grants/formdesk`).send({ enabled: true }).expect(200)
    await admin.put(`/api/passauth/accounts/${operator.id}/module-grants/stoka`).send({ enabled: true }).expect(200)
    await admin.put(`/api/passauth/accounts/${inventoryUpdater.id}/module-grants/stoka`).send({ enabled: true }).expect(200)

    expect(calls).toEqual([
      {
        moduleKey: 'formdesk',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'formdesk',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          defaultRole: 'dashboard_viewer',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: operator.id,
        input: {
          username: 'operator',
          displayName: '运营账号',
          defaultRole: 'dashboard_viewer',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: inventoryUpdater.id,
        input: {
          username: 'AAstar',
          displayName: 'AAstar',
          defaultRole: 'upstream_china',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
      {
        moduleKey: 'stoka',
        authUserId: inventoryUpdater.id,
        input: {
          username: 'AAstar',
          displayName: 'AAstar',
          defaultRole: 'upstream_china',
          actorAuthUserId: adminAccount.id,
          actorUsername: 'admin',
          actorDisplayName: 'admin',
        },
      },
    ])
    expect(repository.getModuleGrant(operator.id, 'formdesk').enabled).toBe(true)
    expect(repository.getModuleGrant(operator.id, 'stoka').enabled).toBe(true)
    expect(repository.getModuleGrant(inventoryUpdater.id, 'stoka').enabled).toBe(true)
  })

  it('summarizes module entry state from shared grants and module-local profiles', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskProfile: async () => null,
        getFormDeskPermissions: async () => {
          throw new Error('module access status should not load FormDesk customer permissions')
        },
        getStokaProfile: async () => ({
          authUserId: operator.id,
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: 'planner',
          status: 'inactive',
          modulePermissions: {
            mode: 'role-only',
            role: 'planner',
            permissions: [],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        }),
        getStokaPermissions: async () => {
          throw new Error('module access status should not load Stoka role permissions')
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
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(Object.keys(response.body)).toEqual(MODULE_KEYS)
    expect(response.body).toEqual({
      formdesk: {
        moduleKey: 'formdesk',
        grantEnabled: true,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'FormDesk 模块资料未初始化',
      },
      stoka: {
        moduleKey: 'stoka',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'inactive',
        canOpen: false,
        blockingReason: 'Stoka 本地状态停用，模块仍不可进入',
      },
      seal: {
        moduleKey: 'seal',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Seal 共享访问开关未打开',
      },
      expenses: {
        moduleKey: 'expenses',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Expenses 共享访问开关未打开',
      },
      richer: {
        moduleKey: 'richer',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Richer 共享访问开关未打开',
      },
      calculator: {
        moduleKey: 'calculator',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Calculator 共享访问开关未打开',
      },
      folio: {
        moduleKey: 'folio',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Folio 共享访问开关未打开',
      },
      buttercheck: {
        moduleKey: 'buttercheck',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Buttercheck 共享访问开关未打开',
      },
      label: {
        moduleKey: 'label',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Label 共享访问开关未打开',
      },
      pacta: {
        moduleKey: 'pacta',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Pacta 共享访问开关未打开',
      },
    })
  })

  it('repairs enabled module grants before returning module entry state', async () => {
    const adminAccount = await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { displayName: '运营账号' })
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    let formDeskProfileLinked = false
    let stokaProfileLinked = false
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          expect(authUserId).toBe(operator.id)
          expect(input).toMatchObject({
            username: 'operator',
            displayName: '运营账号',
            actorAuthUserId: adminAccount.id,
          })
          formDeskProfileLinked = true
          return {
            authUserId,
            id: 'fd-operator',
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          }
        },
        getFormDeskProfile: async (authUserId) =>
          formDeskProfileLinked
            ? {
                authUserId,
                id: 'fd-operator',
                username: 'operator',
                displayName: '运营账号',
                customerIds: [],
                updatedAt: '2026-05-01T00:00:00.000Z',
              }
            : null,
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          expect(authUserId).toBe(operator.id)
          expect(input).toMatchObject({
            username: 'operator',
            displayName: '运营账号',
            defaultRole: 'dashboard_viewer',
            actorAuthUserId: adminAccount.id,
          })
          stokaProfileLinked = true
          return {
            profile: {
              authUserId,
              id: 'sk-operator',
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        getStokaProfile: async (authUserId) =>
          stokaProfileLinked
            ? {
                authUserId,
                id: 'sk-operator',
                username: 'operator',
                displayName: '运营账号',
                role: 'dashboard_viewer',
                status: 'active',
                modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
                updatedAt: '2026-05-01T00:00:00.000Z',
              }
            : null,
        getFormDeskPermissions: async () => {
          throw new Error('module access status should not load FormDesk customer permissions')
        },
        setFormDeskCustomerPermissions: async () => {
          throw new Error('unexpected formdesk update')
        },
        getStokaPermissions: async () => {
          throw new Error('module access status should not load Stoka role permissions')
        },
        setStokaRole: async () => {
          throw new Error('unexpected stoka update')
        },
      } as never,
    })
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(response.body).toMatchObject({
      formdesk: {
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      stoka: {
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
    })
  })

  it('falls back to business permission adapters for module access status when profile adapters are absent', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    await repository.setModuleGrant(operator.id, 'stoka', true)
    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({
          profile: {
            authUserId: operator.id,
            id: 'fd-operator',
            username: 'operator',
            displayName: 'Operator',
            customerIds: [],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [],
        }),
        getStokaPermissions: async () => ({
          rolePermissions: [],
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
              permissions: [],
            },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        }),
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
    const response = await admin.get(`/api/passauth/accounts/${operator.id}/module-access-status`).expect(200)

    expect(response.body).toEqual({
      formdesk: {
        moduleKey: 'formdesk',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      stoka: {
        moduleKey: 'stoka',
        grantEnabled: true,
        profileLinked: true,
        localStatus: 'active',
        canOpen: true,
        blockingReason: null,
      },
      seal: {
        moduleKey: 'seal',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Seal 共享访问开关未打开',
      },
      expenses: {
        moduleKey: 'expenses',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Expenses 共享访问开关未打开',
      },
      richer: {
        moduleKey: 'richer',
        grantEnabled: false,
        profileLinked: false,
        localStatus: null,
        canOpen: false,
        blockingReason: 'Richer 共享访问开关未打开',
      },
      calculator: {
        moduleKey: 'calculator',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Calculator 共享访问开关未打开',
      },
      folio: {
        moduleKey: 'folio',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Folio 共享访问开关未打开',
      },
      buttercheck: {
        moduleKey: 'buttercheck',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Buttercheck 共享访问开关未打开',
      },
      label: {
        moduleKey: 'label',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Label 共享访问开关未打开',
      },
      pacta: {
        moduleKey: 'pacta',
        grantEnabled: false,
        profileLinked: true,
        localStatus: 'active',
        canOpen: false,
        blockingReason: 'Pacta 共享访问开关未打开',
      },
    })
  })

})
