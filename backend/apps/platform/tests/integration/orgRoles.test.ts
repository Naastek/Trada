import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('PassAuth role templates and reporting hierarchy API', () => {
  it('supports role template CRUD and auto-syncs grants and module roles on assignment', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const sales = await createAccount('sales1', { displayName: '张销售' })
    const otherAdmin = await createAccount('admin2', { displayName: '副管理员', isPlatformAdmin: true })

    const provisionFormDeskProfile = vi.fn(async () => ({ authUserId: sales.id, id: 'fd-1', username: 'sales1', displayName: '张销售', customerIds: [], updatedAt: new Date().toISOString() }))
    const provisionRicherProfile = vi.fn(async () => ({ authUserId: sales.id, id: 'rc-1', displayName: '张销售', role: 'sales' as const, status: 'active' as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }))
    const setFormDeskRole = vi.fn(async () => ({ profile: { authUserId: sales.id, id: 'fd-1', username: 'sales1', displayName: '张销售', role: 'user' as const, customerIds: [], updatedAt: new Date().toISOString() } }))
    const setRicherRole = vi.fn(async () => ({ profile: { authUserId: sales.id, id: 'rc-1', displayName: '张销售', role: 'sales' as const, status: 'active' as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, effectiveRole: 'sales' as const }))

    const app = await createTestApp(repository, {
      moduleAdminClient: {
        getAccountDisplayName: async () => null,
        provisionFormDeskProfile,
        provisionRicherProfile,
        setFormDeskRole,
        setRicherRole,
      } as never,
    })

    const admin = request.agent(app)
    await login(admin, 'admin')

    // Create template
    const created = await admin
      .post('/api/passauth/role-templates')
      .send({
        name: '外贸业务员',
        description: '默认开通制单、管理会计与资料中心',
        moduleKeys: ['formdesk', 'richer', 'folio'],
        moduleRoles: { formdesk: 'user', richer: 'sales' },
      })
      .expect(201)

    const templateId = created.body.template.id as string
    expect(created.body.template).toMatchObject({
      name: '外贸业务员',
      moduleKeys: ['formdesk', 'richer', 'folio'],
      moduleRoles: { formdesk: 'user', richer: 'sales' },
      assignedAccountCount: 0,
    })

    // Duplicate name rejected
    await admin
      .post('/api/passauth/role-templates')
      .send({ name: '外贸业务员', moduleKeys: ['folio'], moduleRoles: {} })
      .expect(409)

    // Assign template to standard user -> auto-grants & syncs module roles
    const assignRes = await admin
      .put(`/api/passauth/accounts/${sales.id}/role-template`)
      .send({ roleTemplateId: templateId, applyPermissions: true })
      .expect(200)

    expect(assignRes.body.account.roleTemplateId).toBe(templateId)
    expect(assignRes.body.syncResult).toMatchObject({
      applied: true,
      skippedForPlatformAdmin: false,
      enabledModules: ['formdesk', 'richer', 'folio'],
      syncedRoles: [
        { moduleKey: 'formdesk', role: 'user' },
        { moduleKey: 'richer', role: 'sales' },
      ],
      warnings: [],
    })
    expect(repository.getModuleGrant(sales.id, 'formdesk').enabled).toBe(true)
    expect(repository.getModuleGrant(sales.id, 'richer').enabled).toBe(true)
    expect(repository.getModuleGrant(sales.id, 'folio').enabled).toBe(true)
    expect(setFormDeskRole).toHaveBeenCalledTimes(1)
    expect(setRicherRole).toHaveBeenCalledTimes(1)

    // Assign template to platform admin -> records template without downgrading or calling module role setters
    const adminAssignRes = await admin
      .put(`/api/passauth/accounts/${otherAdmin.id}/role-template`)
      .send({ roleTemplateId: templateId, applyPermissions: true })
      .expect(200)

    expect(adminAssignRes.body.account.roleTemplateId).toBe(templateId)
    expect(adminAssignRes.body.syncResult.skippedForPlatformAdmin).toBe(true)
    expect(setFormDeskRole).toHaveBeenCalledTimes(1)
    expect(setRicherRole).toHaveBeenCalledTimes(1)

    // Delete template -> clears roleTemplateId but keeps already-granted modules intact
    await admin.delete(`/api/passauth/role-templates/${templateId}`).expect(200)
    expect(repository.getAccountById(sales.id)?.roleTemplateId).toBeNull()
    expect(repository.getModuleGrant(sales.id, 'richer').enabled).toBe(true)
  })

  it('enforces acyclic reporting hierarchy and exposes transitive subordinateAccountIds in module-access', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const director = await createAccount('director', { displayName: '销售总监' })
    const lead = await createAccount('lead', { displayName: '销售主管' })
    const rep = await createAccount('rep', { displayName: '业务员' })
    await repository.setModuleGrant(director.id, 'richer', true)
    await repository.setModuleGrant(lead.id, 'richer', true)
    await repository.setModuleGrant(rep.id, 'richer', true)

    const app = await createTestApp(repository)
    const admin = request.agent(app)
    await login(admin, 'admin')

    // Build tree: director -> lead -> rep
    await admin.put(`/api/passauth/accounts/${lead.id}/manager`).send({ managerAccountId: director.id }).expect(200)
    await admin.put(`/api/passauth/accounts/${rep.id}/manager`).send({ managerAccountId: lead.id }).expect(200)

    // Self-parent rejected
    await admin.put(`/api/passauth/accounts/${director.id}/manager`).send({ managerAccountId: director.id }).expect(400)
    // Multi-hop cycle rejected (director -> rep -> lead -> director)
    await admin.put(`/api/passauth/accounts/${director.id}/manager`).send({ managerAccountId: rep.id }).expect(400)

    // Org tree endpoint reports direct and transitive subordinate counts
    const treeRes = await admin.get('/api/passauth/org-tree').expect(200)
    const directorNode = treeRes.body.accounts.find((a: { id: string }) => a.id === director.id)
    const leadNode = treeRes.body.accounts.find((a: { id: string }) => a.id === lead.id)
    expect(directorNode).toMatchObject({ directSubordinateCount: 1, totalSubordinateCount: 2 })
    expect(leadNode).toMatchObject({ managerAccountId: director.id, directSubordinateCount: 1, totalSubordinateCount: 1 })

    // Director's internal module-access returns both lead and rep as subordinateAccountIds
    const directorAgent = request.agent(app)
    await login(directorAgent, 'director')
    const accessRes = await directorAgent.get('/internal/passauth/module-access/richer').expect(200)
    expect(new Set(accessRes.body.access.subordinateAccountIds)).toEqual(new Set([lead.id, rep.id]))

    // Non-admin user cannot access org-tree or role-templates management APIs
    await directorAgent.get('/api/passauth/org-tree').expect(403)
    await directorAgent.get('/api/passauth/role-templates').expect(403)
  })

  it('distinguishes org-tree placement from standalone pool and protects subordinate chains', async () => {
    const sysAdmin = await createAccount('admin', { displayName: '系统管理员', isPlatformAdmin: true })
    const boss = await createAccount('boss', { displayName: '张总' })
    const staff = await createAccount('staff1', { displayName: '王员工' })

    const app = await createTestApp(repository)
    const admin = request.agent(app)
    await login(admin, 'admin')

    // Initially, accounts with neither manager nor subordinates stay in standalone pool (inOrgTree = false)
    const initialTree = await admin.get('/api/passauth/org-tree').expect(200)
    expect(initialTree.body.accounts.find((a: { id: string }) => a.id === sysAdmin.id).inOrgTree).toBe(false)
    expect(initialTree.body.accounts.find((a: { id: string }) => a.id === boss.id).inOrgTree).toBe(false)

    // Pin boss as top-level root on the canvas
    await admin
      .put(`/api/passauth/accounts/${boss.id}/manager`)
      .send({ managerAccountId: null, inOrgTree: true })
      .expect(200)

    // Assign staff under boss -> both in tree; non-boss platform admin remains in standalone pool
    await admin
      .put(`/api/passauth/accounts/${staff.id}/manager`)
      .send({ managerAccountId: boss.id })
      .expect(200)

    const midTree = await admin.get('/api/passauth/org-tree').expect(200)
    expect(midTree.body.accounts.find((a: { id: string }) => a.id === boss.id).inOrgTree).toBe(true)
    expect(midTree.body.accounts.find((a: { id: string }) => a.id === staff.id).inOrgTree).toBe(true)
    expect(midTree.body.accounts.find((a: { id: string }) => a.id === sysAdmin.id).inOrgTree).toBe(false)

    // Cannot move boss to standalone pool while boss still has direct subordinates
    await admin
      .put(`/api/passauth/accounts/${boss.id}/manager`)
      .send({ managerAccountId: null, inOrgTree: false })
      .expect(400)

    // Non-boss platform admin can be placed under boss while keeping isPlatformAdmin = true
    const placedAdmin = await admin
      .put(`/api/passauth/accounts/${sysAdmin.id}/manager`)
      .send({ managerAccountId: boss.id })
      .expect(200)
    expect(placedAdmin.body.account).toMatchObject({
      managerAccountId: boss.id,
      inOrgTree: true,
      isPlatformAdmin: true,
    })

    // Leaf node (sysAdmin) can be moved back to standalone pool
    const backToPool = await admin
      .put(`/api/passauth/accounts/${sysAdmin.id}/manager`)
      .send({ managerAccountId: null, inOrgTree: false })
      .expect(200)
    expect(backToPool.body.account).toMatchObject({
      managerAccountId: null,
      inOrgTree: false,
      isPlatformAdmin: true,
    })
  })
})
