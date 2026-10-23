import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import request from 'supertest'
import { HttpError } from './httpError'
import type { Repository } from './repository'
import { describe, expect, it, vi } from 'vitest'
import { adminUsername, initialPasswordFor, createTestRepository, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
let tempDir = ''
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
    tempDir = state.tempDir
  },
  currentRepository: () => repository,
})

describe('createApp', () => {
  it('changes the bootstrap ETag after a user changes their own product favourites', async () => {
    const product = repository.listRecords('products')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const initial = await agent.get('/api/bootstrap').expect(200)
    await agent.put('/api/product-preferences/' + product.id).send({ favorite: true }).expect(200)
    await agent.get('/api/bootstrap').set('If-None-Match', initial.headers.etag).expect(200)
  })

  it('stores hidden master-data keys per user and restores the default-visible state', async () => {
    const product = repository.listRecords('products')[0]!
    const masterDataBefore = repository.listMasterData()
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    const jessie = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const empty = await admin.get('/api/master-data-preferences').expect(200)
    expect(empty.body).toEqual({
      hiddenKeys: {
        customers: [],
        serviceCompanies: [],
        upstreamCompanies: [],
        products: [],
        contracts: [],
        warehouses: [],
      },
    })

    const hidden = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: false })
      .expect(200)
    expect(hidden.body.hiddenKeys.products).toEqual([`local:${product.id}`])
    expect(repository.listMasterData()).toEqual(masterDataBefore)
    const withFolioKey = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: 'folio:sku-expected-id', visible: false })
      .expect(200)
    expect(withFolioKey.body.hiddenKeys.products).toEqual([`local:${product.id}`, 'folio:sku-expected-id'])
    const jessiePreferences = await jessie.get('/api/master-data-preferences').expect(200)
    expect(jessiePreferences.body.hiddenKeys.products).toEqual([])

    const visibleAgain = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: true })
      .expect(200)
    expect(visibleAgain.body.hiddenKeys.products).toEqual(['folio:sku-expected-id'])
  })

  it('validates master-data preference keys and does not use them to bypass record access', async () => {
    const customers = repository.listRecords('customers')
    const [allowedCustomer, restrictedCustomer] = customers
    expect(allowedCustomer).toBeDefined()
    expect(restrictedCustomer).toBeDefined()
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', [allowedCustomer!.id])
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    await agent.put('/api/master-data-preferences/customers').send({ key: `local:${restrictedCustomer!.id}`, visible: false }).expect(404)
    await agent.put('/api/master-data-preferences/customers').send({ key: 'local:../../other-user', visible: false }).expect(400)
    await agent.put('/api/master-data-preferences/customers').send({ key: `local:${allowedCustomer!.id}`, visible: 'false' }).expect(400)
    await agent.put('/api/master-data-preferences/unknown').send({ key: 'folio:record', visible: false }).expect(400)
    await request(app).get('/api/master-data-preferences').expect(401)
  })

  it('allows personal master-data preferences from the draft page when the resource page is not granted', async () => {
    const product = repository.listRecords('products')[0]!
    const user = repository.getUserByUsername('jessie')!
    setFormDeskAuthUserId(user.username, 'auth-user-jessie')
    repository.setUserPermissionOverridesByAuthUserId(
      'auth-user-jessie',
      { allow: [], deny: ['formdesk.page.products', 'formdesk.masterData.products.read'] },
      { actorAuthUserId: 'auth-admin' },
    )
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const result = await agent
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: false })
      .expect(200)
    expect(result.body.hiddenKeys.products).toEqual([`local:${product.id}`])
  })

  it('lets administrators inspect eligible users and atomically update audited display preferences', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    const users = await admin.get('/api/master-data-preferences/users').expect(200)
    expect(users.body.users).toEqual(expect.arrayContaining([
      { id: jessie.id, username: 'jessie', name: 'Jessie' },
      { id: lizizhao.id, username: 'lizizhao', name: '李子钊' },
    ]))
    expect(users.body.users).not.toContainEqual(expect.objectContaining({ username: adminUsername }))

    const detail = await admin.get(`/api/master-data-preferences/users/${jessie.id}`).expect(200)
    expect(detail.body.hiddenKeys.products).toEqual([])
    expect(detail.body.options.products).toEqual(expect.arrayContaining([
      expect.objectContaining({ keys: expect.arrayContaining([expect.stringMatching(/^local:/)]), label: expect.any(String) }),
    ]))
    const productKeys = detail.body.options.products[0].keys as string[]

    repository.setUserMasterDataPreferenceVisibility(jessie.id, 'products', 'folio:retired-preference', false)
    const detailWithRetiredPreference = await admin.get(`/api/master-data-preferences/users/${jessie.id}`).expect(200)
    expect(detailWithRetiredPreference.body.options.products).toContainEqual({
      keys: ['folio:retired-preference'],
      label: '已停用或不可用资料（retired-preference）',
    })
    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id], resource: 'products', keys: ['folio:retired-preference'], visible: true,
    }).expect(200)

    const updated = await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id, jessie.id],
      resource: 'products',
      keys: productKeys,
      visible: false,
    }).expect(200)
    expect(updated.body).toEqual({ updatedUserIds: [jessie.id, lizizhao.id] })
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual(expect.arrayContaining(productKeys))
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).products).toEqual(expect.arrayContaining(productKeys))

    const auditDb = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const audit = auditDb.prepare(
      `select actor_auth_user_id as actorAuthUserId, target_user_id as targetUserId,
              resource_type as resource, preference_keys as preferenceKeys, visible
       from master_data_preference_audit_logs order by rowid asc`,
    ).all() as Array<{ actorAuthUserId: string; targetUserId: string; resource: string; preferenceKeys: string; visible: number }>
    auditDb.close()
    expect(audit.map((row) => ({ ...row, preferenceKeys: JSON.parse(row.preferenceKeys) }))).toEqual([
      { actorAuthUserId: 'user-admin', targetUserId: jessie.id, resource: 'products', preferenceKeys: ['folio:retired-preference'], visible: 1 },
      { actorAuthUserId: 'user-admin', targetUserId: jessie.id, resource: 'products', preferenceKeys: productKeys, visible: 0 },
      { actorAuthUserId: 'user-admin', targetUserId: lizizhao.id, resource: 'products', preferenceKeys: productKeys, visible: 0 },
    ])

    const normalUser = request.agent(app)
    await normalUser.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await normalUser.get('/api/master-data-preferences/users').expect(403)
    await normalUser.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id], resource: 'products', keys: productKeys, visible: true,
    }).expect(403)
  })

  it('validates every batch target data range and rolls the whole batch back when auditing fails', async () => {
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    setFormDeskAuthUserId('lizizhao', 'auth-lizizhao')
    const customers = repository.listRecords('customers')
    repository.setUserCustomerPermissionsByAuthUserId('auth-jessie', [customers[0]!.id])
    repository.setUserCustomerPermissionsByAuthUserId('auth-lizizhao', [customers[1]!.id])
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!

    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id],
      resource: 'customers',
      keys: [`local:${customers[0]!.id}`],
      visible: false,
    }).expect(403)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).customers).toEqual([])
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).customers).toEqual([])

    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    db.exec("create trigger fail_preference_audit before insert on master_data_preference_audit_logs begin select raise(abort, 'audit unavailable'); end")
    db.close()
    const sharedProductKey = `local:${repository.listRecords('products')[0]!.id}`
    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id],
      resource: 'products',
      keys: [sharedProductKey],
      visible: false,
    }).expect(500)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual([])
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).products).toEqual([])
  })

  it('keeps local preference administration available when the real administrator lacks a Folio grant', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-admin')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    const jessie = repository.getUserByUsername('jessie')!
    repository.setUserMasterDataPreferenceVisibility(jessie.id, 'products', 'folio:retired-without-grant', false)
    const folioFetch = vi.fn<typeof fetch>()
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async ({ moduleKey }) => {
        if (moduleKey === 'folio') throw new HttpError(403, 'Folio access is not enabled')
        return { accountId: 'auth-admin', moduleKey, username: adminUsername, isPlatformAdmin: true }
      },
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
      folioApiBaseUrl: 'https://folio.test',
      folioServiceToken: 'folio-test-token',
      folioFetch,
    })

    const detail = await request(app)
      .get(`/api/master-data-preferences/users/${jessie.id}`)
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)
    expect(folioFetch).not.toHaveBeenCalled()
    expect(detail.body.options.products).toContainEqual({
      keys: ['folio:retired-without-grant'],
      label: '已停用或不可用资料（retired-without-grant）',
    })

    await request(app).put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: ['folio:retired-without-grant'], visible: true })
      .expect(200)
    await request(app).put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: ['folio:unverified-new-key'], visible: false })
      .expect(403)
  })

  it('previews an eligible user with the target permissions while keeping the administrator identity read-only', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-admin')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    setFormDeskAuthUserId('lizizhao', 'auth-lizizhao')
    const [jessieCustomer, otherCustomer] = repository.listRecords('customers')
    repository.setUserCustomerPermissionsByAuthUserId('auth-jessie', [jessieCustomer!.id])
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    const localProduct = repository.listRecords('products')[0]!
    const boundFolioProduct = {
      id: 'folio-product-bound', kind: 'products', version: 1, availability: 'available', code: null,
      fields: { '产品名称': '已绑定产品', '资料状态': '启用' },
    }
    const unboundFolioProduct = {
      id: 'folio-product-unbound', kind: 'products', version: 1, availability: 'available', code: null,
      fields: { '产品名称': '管理员未绑定产品', '资料状态': '启用' },
    }
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async ({ moduleKey, sessionToken }) => sessionToken === 'admin-session'
        ? { accountId: 'auth-admin', moduleKey, username: adminUsername, isPlatformAdmin: true }
        : { accountId: 'auth-jessie', moduleKey, username: 'jessie', isPlatformAdmin: false },
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
      folioApiBaseUrl: 'https://folio.test',
      folioServiceToken: 'folio-test-token',
      folioFetch: async () => new Response(JSON.stringify({
        records: [boundFolioProduct, unboundFolioProduct],
        mappings: [
          { sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: localProduct.id, recordId: boundFolioProduct.id },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    })
    const admin = request(app)

    const preview = await admin.get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    expect(preview.headers['cache-control']).toContain('no-store')
    expect(preview.body).toMatchObject({
      currentUser: { id: jessie.id, username: 'jessie', role: 'user' },
      authenticatedUser: { id: 'user-admin', username: adminUsername, role: 'admin' },
      preview: { userId: jessie.id, name: 'Jessie' },
    })
    expect(preview.body.masterData.customers).toEqual([
      expect.objectContaining({ id: jessieCustomer!.id }),
    ])
    expect(preview.body.masterData.customers).not.toContainEqual(expect.objectContaining({ id: otherCustomer!.id }))

    const preferenceDetail = await admin.get(`/api/master-data-preferences/users/${jessie.id}`)
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)
    expect(preferenceDetail.body.options.products).toContainEqual({
      keys: [`folio:${unboundFolioProduct.id}`],
      label: '管理员未绑定产品（共同资料）',
    })
    await admin.put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: [`folio:${unboundFolioProduct.id}`], visible: false })
      .expect(200)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toContain(`folio:${unboundFolioProduct.id}`)
    await admin.put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: [`folio:${unboundFolioProduct.id}`], visible: true })
      .expect(200)

    await admin.get('/api/master-data-preferences')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    const previewCatalog = await admin.get('/api/folio-catalog?resource=products')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    expect(previewCatalog.body.records).toEqual([boundFolioProduct, unboundFolioProduct])
    expect(previewCatalog.body.bindings).toEqual([
      { folioRecordId: boundFolioProduct.id, sourceRecordId: localProduct.id },
    ])
    expect(previewCatalog.body.records).toContainEqual(expect.objectContaining({ id: unboundFolioProduct.id }))
    await admin.put('/api/master-data-preferences/products')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .send({ key: `local:${localProduct.id}`, visible: false })
      .expect(403)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual([])
    await admin.get('/api/auth/switch-token?target=stoka')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(403)
    await admin.get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', lizizhao.id)
      .expect(404)

    await request(app).get('/api/bootstrap')
      .set('Cookie', 'passauth_test=jessie-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(403)
  })

  it('changes bootstrap ETag when startup detects externally modified bootstrap data without rewriting it', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const beforeRepair = await agent.get('/api/bootstrap').expect(200)
    const beforeRepairEtag = beforeRepair.headers.etag
    const beforeRepairVersion = repository.getDataVersion()

    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update customers set name = '塔斯汀', short_name = '塔斯汀' where id = 'customer-tastient'").run()
    db.prepare(
      `insert into repository_metadata(key, value)
       values('bootstrap_fingerprint', 'stale-bootstrap-fingerprint')
       on conflict(key) do update set value = excluded.value`,
    ).run()
    db.prepare(
      `insert into repository_metadata(key, value)
       values('data_version', ?)
       on conflict(key) do update set value = excluded.value`,
    ).run(String(beforeRepairVersion))
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.getDataVersion()).toBeGreaterThan(beforeRepairVersion)
    expect(repository.listMasterData().customers).toContainEqual(
      expect.objectContaining({
        id: 'customer-tastient',
        name: '塔斯汀',
        shortName: '塔斯汀',
      }),
    )

    const repairedApp = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const repairedAgent = request.agent(repairedApp)

    await repairedAgent
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    const afterRepair = await repairedAgent.get('/api/bootstrap').set('If-None-Match', beforeRepairEtag).expect(200)

    expect(afterRepair.headers.etag).not.toBe(beforeRepairEtag)
  })

  it('keeps bootstrap data version and ETag stable across no-op repository restarts', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const firstBootstrap = await agent.get('/api/bootstrap').expect(200)
    const firstVersion = repository.getDataVersion()
    const firstEtag = firstBootstrap.headers.etag

    repository.close()
    repository = createTestRepository(sqlitePath)

    const restartedApp = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const restartedAgent = request.agent(restartedApp)

    await restartedAgent
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    const restartedBootstrap = await restartedAgent.get('/api/bootstrap').expect(200)

    expect(repository.getDataVersion()).toBe(firstVersion)
    expect(restartedBootstrap.headers.etag).toBe(firstEtag)
  })
})
