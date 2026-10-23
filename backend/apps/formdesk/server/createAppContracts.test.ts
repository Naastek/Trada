import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import request from 'supertest'
import { todayInputValue } from '../shared/draftModel'
import type { Repository } from './repository'
import { describe, expect, it } from 'vitest'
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
  it('keeps FormDesk contracts writable while common data is Folio-only', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/master-data/contracts').send({}).expect(401)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const customer = repository.listRecords('customers')[0]!
    const created = await agent.post('/api/master-data/contracts').send({ customerId: customer.id, contractNumber: 'FD-LOCAL-001', contractType: 'general' }).expect(201)
    await agent.delete('/api/master-data/contracts/' + created.body.id).expect(204)
  })
  it('rejects a customer default subject that the user cannot access', async () => {
    const customer = repository.listRecords('customers')[0]!
    const subject = repository.listRecords('serviceCompanies')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') }).expect(200)
    await agent.put('/api/customer-settings/' + customer.id).send({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: '' }).expect(403)
  })
  it('scopes signature presets to their owner, including admins', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const users = repository.listUsers()
    const jessieUser = users.find((user) => user.username === 'jessie')
    const lizizhaoUser = users.find((user) => user.username === 'lizizhao')
    expect(jessieUser).toBeTruthy()
    expect(lizizhaoUser).toBeTruthy()
    const jessieAccount = jessieUser!
    const lizizhaoAccount = lizizhaoUser!

    const adminBootstrap = await admin.get('/api/bootstrap').expect(200)
    const jessiePreset = repository
      .listSigningPresets(jessieAccount)
      .find((preset) => preset.kind === 'signature' && preset.userId === jessieAccount.id)
    const lizizhaoPreset = repository
      .listSigningPresets(lizizhaoAccount)
      .find((preset) => preset.kind === 'signature' && preset.userId === lizizhaoAccount.id)

    expect(adminBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: jessieAccount.id }),
    )
    expect(adminBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: lizizhaoAccount.id }),
    )

    expect(jessiePreset).toEqual(expect.objectContaining({ name: 'Jessie签名' }))
    expect(lizizhaoPreset).toEqual(expect.objectContaining({ name: '李子钊签名' }))

    const adminUpdate = await admin.put(`/api/signing-presets/${jessiePreset!.id}`).send({
      ...jessiePreset,
      name: 'Jessie默认签名',
      isDefault: true,
      defaultLayers: {
        pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        delivery: { x: 101, y: 22, width: 198, height: 76, rotation: -4 },
      },
    })

    expect(adminUpdate.status).toBe(403)

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const jessieUpdate = await jessie.put(`/api/signing-presets/${jessiePreset!.id}`).send({
      ...jessiePreset,
      name: 'Jessie默认签名',
      isDefault: true,
      defaultLayers: {
        pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        delivery: { x: 101, y: 22, width: 198, height: 76, rotation: -4 },
      },
    })

    expect(jessieUpdate.status).toBe(200)
    expect(jessieUpdate.body).toEqual(
      expect.objectContaining({
        userId: jessieAccount.id,
        name: 'Jessie默认签名',
        defaultLayers: expect.objectContaining({
          pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        }),
      }),
    )

    const jessieBootstrap = await jessie.get('/api/bootstrap').expect(200)

    expect(jessieBootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({ id: jessiePreset!.id, userId: jessieAccount.id, name: 'Jessie默认签名' }),
    )
    expect(jessieBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: lizizhaoPreset!.id }),
    )

    const lizizhao = request.agent(app)
    await lizizhao.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') }).expect(200)
    const lizizhaoBootstrap = await lizizhao.get('/api/bootstrap').expect(200)

    expect(lizizhaoBootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({ id: lizizhaoPreset!.id, userId: lizizhaoAccount.id }),
    )
    expect(lizizhaoBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: jessiePreset!.id }),
    )

    const forbidden = await jessie.put(`/api/signing-presets/${lizizhaoPreset!.id}`).send({
      ...lizizhaoPreset,
      name: '越权签名',
    })

    expect(forbidden.status).toBe(403)

    const createdByJessie = await jessie.post('/api/signing-presets').send({
      kind: 'signature',
      name: 'Jessie补充签名',
      imageData: 'data:image/png;base64,jessie-extra',
      userId: lizizhaoAccount.id,
      isDefault: true,
    })

    expect(createdByJessie.status).toBe(201)
    expect(createdByJessie.body).toEqual(
      expect.objectContaining({
        kind: 'signature',
        name: 'Jessie补充签名',
        userId: jessieAccount.id,
        isDefault: true,
      }),
    )
  })

  it('keeps renamed admin accounts scoped to their own signature', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const users = repository.listUsers()
    const jessieUser = users.find((user) => user.username === 'jessie')
    const lizizhaoUser = users.find((user) => user.username === 'lizizhao')
    expect(jessieUser).toBeTruthy()
    expect(lizizhaoUser).toBeTruthy()
    const jessieAccount = jessieUser!
    const lizizhaoAccount = lizizhaoUser!

    await request(app).post('/api/auth/login').send({ username: 'admin', password: initialPasswordFor('admin') }).expect(401)

    const renamedBootstrap = await admin.get('/api/bootstrap').expect(200)

    expect(renamedBootstrap.body.currentUser).toEqual(expect.objectContaining({ username: adminUsername, role: 'admin' }))
    expect(renamedBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: jessieAccount.id }),
    )
    expect(renamedBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: lizizhaoAccount.id }),
    )
  })

  it('binds contracts to customers and filters them by account permissions', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await admin.get('/api/bootstrap')
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )
    const zhengxinCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '正新',
    )

    expect(bootstrap.body.masterData.contracts).toEqual([])

    await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'TST-2026-001',
      contractType: 'downstream',
      description: '塔斯汀业务',
    })
    await admin.post('/api/master-data/contracts').send({
      customerId: zhengxinCustomer.id,
      contractNumber: 'ZX-2026-001',
      contractType: 'upstream',
      description: '正新业务',
    })

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') })
    const jessieBootstrap = await jessie.get('/api/bootstrap')

    expect(jessieBootstrap.body.masterData.contracts).toEqual([
      expect.objectContaining({ contractNumber: 'TST-2026-001', customerId: tastientCustomer.id }),
    ])

    const lizizhao = request.agent(app)
    await lizizhao.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') })
    const lizizhaoBootstrap = await lizizhao.get('/api/bootstrap')

    expect(lizizhaoBootstrap.body.masterData.contracts).toEqual([
      expect.objectContaining({ contractNumber: 'ZX-2026-001', customerId: zhengxinCustomer.id }),
    ])

    const forbidden = await jessie.post('/api/master-data/contracts').send({
      customerId: zhengxinCustomer.id,
      contractNumber: 'JESSIE-ZX-2026-001',
      contractType: 'upstream',
      description: '越权合同',
    })

    expect(forbidden.status).toBe(403)
  })

  it('keeps pending Folio customers out of normal FormDesk lists until activation', async () => {
    const user = repository.getUserByUsername('jessie')!
    const provision = repository.provisionFolioRecord('customers', 'folio-customer-pending', { name: '待接入客户', shortName: '待接入', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }, { name: 'folio-customer-pending' }, user)
    expect(repository.listRecords('customers', user)).not.toContainEqual(expect.objectContaining({ id: provision.record.id }))
    repository.activateFolioRecord('customers', provision.record.id, user)
    expect(repository.listRecords('customers', repository.getUserByUsername('jessie')!)).toContainEqual(expect.objectContaining({ id: provision.record.id }))
  })
  it('rejects a Folio binding retry with different field identities', async () => {
    const first = repository.provisionFolioRecord('products', 'folio-product-identity', { officialName: '身份产品', aliasName: '', specification: '', unit: '', requiresContract: true }, { officialName: 'folio-product-identity' })
    expect(() => repository.provisionFolioRecord('products', 'folio-product-identity', { officialName: '身份产品', aliasName: '', specification: '', unit: '', requiresContract: true }, { specification: 'folio-sku-other' })).toThrow('Folio 资料已选择不同字段绑定')
    expect(repository.findFolioBindingSource('products', 'folio-product-identity')).toBe(first.record.id)
  })
  it('lets admins assign a customer to FormDesk users from the customer page permissions API', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )
    const jessie = repository.getUserByUsername('jessie')
    const lizizhao = repository.getUserByUsername('lizizhao')

    const initialAssignments = await admin.get('/api/customer-assignments').expect(200)
    expect(initialAssignments.body.users).toContainEqual(
      expect.objectContaining({ id: jessie?.id, username: 'jessie', name: 'Jessie' }),
    )
    expect(initialAssignments.body.assignments[tastientCustomer.id]).toContain(jessie?.id)

    const updatedAssignments = await admin
      .put(`/api/customer-assignments/${tastientCustomer.id}`)
      .send({ userIds: [lizizhao?.id] })
      .expect(200)

    expect(updatedAssignments.body.assignments[tastientCustomer.id]).toEqual([lizizhao?.id])
    expect(repository.getUserByUsername('jessie')?.customerIds).not.toContain(tastientCustomer.id)
    expect(repository.getUserByUsername('lizizhao')?.customerIds).toContain(tastientCustomer.id)

    const normalUser = request.agent(app)
    await normalUser.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await normalUser
      .put(`/api/customer-assignments/${tastientCustomer.id}`)
      .send({ userIds: [jessie?.id] })
      .expect(403)
  })

  it('keeps products selectable for every FormDesk user while favourites stay personal', async () => {
    const product = repository.listRecords('products')[0]!
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    repository.setUserFavoriteProduct(jessie.id, product.id, true)
    expect(repository.listRecords('products', jessie)).toContainEqual(expect.objectContaining({ id: product.id }))
    expect(repository.listRecords('products', lizizhao)).toContainEqual(expect.objectContaining({ id: product.id }))
    expect(repository.getUserByUsername('lizizhao')?.favoriteProductIds).not.toContain(product.id)
  })
  it('attributes visibility changes to the real administrator during permission debug', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-debug-target')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    const permissionDebug = {
      actor: { accountId: 'auth-real-admin', username: 'real-admin', displayName: '真实管理员' },
      target: { accountId: 'auth-debug-target', username: adminUsername, displayName: '调试目标' },
      moduleKey: 'formdesk' as const,
      expiresAt: '2026-07-20T18:00:00.000Z',
    }
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-debug-target',
        moduleKey: 'formdesk',
        username: adminUsername,
        permissionDebug,
      }),
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
    })
    const productId = repository.listMasterData().products[0]!.id

    await request(app)
      .put(`/api/master-data-visibility/products/${productId}`)
      .set('Cookie', 'passauth_test=allowed-session; passauth_debug_formdesk=debug-token')
      .send({ userIds: [] })
      .expect(200)

    const auditDb = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const audit = auditDb.prepare(
      `select actor_auth_user_id as actorAuthUserId, actor_username as actorUsername,
              actor_display_name as actorDisplayName
       from master_data_visibility_audit_logs
       order by rowid desc limit 1`,
    ).get() as { actorAuthUserId: string; actorUsername: string; actorDisplayName: string }
    auditDb.close()
    expect(audit).toEqual({
      actorAuthUserId: 'auth-real-admin',
      actorUsername: 'real-admin',
      actorDisplayName: '真实管理员',
    })
  })

  it('updates only FormDesk-local product settings', async () => {
    const product = repository.listRecords('products')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const updated = await agent.put('/api/product-settings/' + product.id).send({ aliasName: '本地别称', unit: '托', requiresContract: false }).expect(200)
    expect(updated.body).toMatchObject({ aliasName: '本地别称', unit: '托', requiresContract: false })
    await agent.put('/api/master-data/products/' + product.id).send({}).expect(410)
  })
  it('stores contract added dates and returns newest contracts first', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await admin.get('/api/bootstrap')
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )

    const oldContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'A-OLD-2026',
      contractType: 'upstream',
      addedDate: '2026-04-01',
      description: '旧合同',
    })
    const newContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'Z-NEW-2026',
      contractType: 'upstream',
      addedDate: '2026-04-29',
      description: '新合同',
    })
    const defaultDateContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'M-TODAY-2026',
      contractType: 'upstream',
      description: '默认日期合同',
    })

    expect(oldContract.body).toMatchObject({ contractNumber: 'A-OLD-2026', addedDate: '2026-04-01' })
    expect(newContract.body).toMatchObject({ contractNumber: 'Z-NEW-2026', addedDate: '2026-04-29' })
    expect(defaultDateContract.body).toMatchObject({
      contractNumber: 'M-TODAY-2026',
      addedDate: todayInputValue(),
    })

    const nextBootstrap = await admin.get('/api/bootstrap')

    expect(
      nextBootstrap.body.masterData.contracts
        .filter((contract: { contractNumber: string }) =>
          ['A-OLD-2026', 'Z-NEW-2026'].includes(contract.contractNumber),
        )
        .map((contract: { contractNumber: string }) => contract.contractNumber),
    ).toEqual(['Z-NEW-2026', 'A-OLD-2026'])
  })

  it('saves customer default subjects through the dedicated local settings API', async () => {
    const customer = repository.listRecords('customers')[0]!
    const subject = repository.listRecords('serviceCompanies')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const updated = await agent.put('/api/customer-settings/' + customer.id).send({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: subject.id }).expect(200)
    expect(updated.body).toMatchObject({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: subject.id })
  })
  it('preserves existing placeholder account signatures during seed startup', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const placeholderSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>负责人签名</text></svg>',
    )}`

    repository.close()
    const db = new DatabaseSync(sqlitePath)
    db.prepare("update users set signature_image = ? where username in ('jessie', 'lizizhao')").run(
      placeholderSignature,
    )
    db.close()
    repository = createTestRepository(sqlitePath)

    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') })

    const bootstrap = await jessie.get('/api/bootstrap')

    expect(bootstrap.body.currentUser.signatureImage).toBe(placeholderSignature)
  })

  it('retires public local account lifecycle APIs while keeping own signature editable', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const jessie = repository.listUsers().find((user) => user.username === 'jessie')
    expect(jessie).toBeTruthy()

    await admin.get('/api/users').expect(404)
    await admin
      .post('/api/users')
      .send({ username: 'blocked', name: 'Blocked', password: 'blocked123' })
      .expect(404)
    await admin
      .put(`/api/users/${jessie!.id}`)
      .send({ username: 'jessie', name: 'Jessie', customerIds: [] })
      .expect(404)
    await admin.put(`/api/users/${jessie!.id}/password`).send({ password: 'blocked123' }).expect(404)
    await admin.post(`/api/users/${jessie!.id}/reset-initial-password`).expect(404)
    await admin.post('/api/auth/impersonation').send({ userId: jessie!.id }).expect(404)
    await admin.delete('/api/auth/impersonation').expect(404)

    const jessieAgent = request.agent(app)
    await jessieAgent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const updated = await jessieAgent
      .put('/api/account/signature')
      .send({ signatureImage: 'data:image/png;base64,self-signature' })
      .expect(200)

    expect(updated.body.currentUser).toEqual(
      expect.objectContaining({ username: 'jessie', signatureImage: 'data:image/png;base64,self-signature' }),
    )
  })

  it('keeps different users logged in while limiting each account to one session', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const firstAdminDevice = request.agent(app)
    const secondAdminDevice = request.agent(app)
    const jessieDevice = request.agent(app)

    await firstAdminDevice
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    await jessieDevice
      .post('/api/auth/login')
      .send({ username: 'jessie', password: initialPasswordFor('jessie') })
      .expect(200)

    await firstAdminDevice.get('/api/bootstrap').expect(200)
    await jessieDevice.get('/api/bootstrap').expect(200)

    await secondAdminDevice
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)

    await firstAdminDevice.get('/api/bootstrap').expect(401)
    await secondAdminDevice.get('/api/bootstrap').expect(200)
    await jessieDevice.get('/api/bootstrap').expect(200)

  })

  it('uses explicit local roles without exposing account simulation', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const users = repository.listUsers()
    const adminUser = users.find((user) => user.username === adminUsername)
    const jessieUser = users.find((user) => user.username === 'jessie')

    expect(adminUser).toEqual(expect.objectContaining({ role: 'admin' }))
    expect(jessieUser).toEqual(expect.objectContaining({ role: 'user' }))

    await admin.post('/api/auth/impersonation').send({ userId: jessieUser!.id }).expect(404)
    await admin.delete('/api/auth/impersonation').expect(404)

    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.currentUser).toEqual(expect.objectContaining({ username: adminUsername, role: 'admin' }))
    expect(bootstrap.body.simulatedUser).toBeUndefined()
  })

  it('keeps bootstrap ETag unchanged after rejected account simulation', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)

    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const jessieUser = repository.listUsers().find((user) => user.username === 'jessie')
    expect(jessieUser).toBeTruthy()
    const initialBootstrap = await admin.get('/api/bootstrap').expect(200)
    const initialEtag = initialBootstrap.headers.etag
    const initialDataVersion = repository.getDataVersion()

    await admin.post('/api/auth/impersonation').send({ userId: jessieUser!.id }).expect(404)

    expect(repository.getDataVersion()).toBe(initialDataVersion)

    const restoredBootstrap = await admin.get('/api/bootstrap').expect(200)

    expect(restoredBootstrap.headers.etag).toBe(initialEtag)
    expect(restoredBootstrap.body.simulatedUser).toBeUndefined()
  })


  it('stores shared signing presets for stamps', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')

    const created = await agent.post('/api/signing-presets').send({
      kind: 'stamp',
      name: '委托方业务章',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
      serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
      isDefault: true,
    })

    expect(created.status).toBe(201)
    expect(created.body).toEqual(
      expect.objectContaining({
        kind: 'stamp',
        name: '委托方业务章',
        serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
        isDefault: true,
      }),
    )

    const afterCreate = await agent.get('/api/bootstrap')
    expect(afterCreate.body.signingPresets).toContainEqual(
      expect.objectContaining({
        id: created.body.id,
        kind: 'stamp',
        name: '委托方业务章',
        serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
        isDefault: true,
      }),
    )
    expect(
      afterCreate.body.signingPresets.filter((preset: { kind: string; isDefault: boolean }) =>
        preset.kind === 'stamp' && preset.isDefault,
      ),
    ).toHaveLength(1)

    const updated = await agent.put(`/api/signing-presets/${created.body.id}`).send({
      kind: 'stamp',
      name: '委托方业务章新版',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp-new%22%3E%3C/svg%3E',
      serviceCompanyId: '',
      isDefault: true,
    })

    expect(updated.status).toBe(200)
    expect(updated.body.name).toBe('委托方业务章新版')
    expect(updated.body.serviceCompanyId).toBe('')

    const deleted = await agent.delete(`/api/signing-presets/${created.body.id}`)
    const afterDelete = await agent.get('/api/bootstrap')

    expect(deleted.status).toBe(204)
    expect(afterDelete.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: created.body.id }),
    )
  })

  it('keeps signing presets local while subjects are managed in Folio', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await agent.post('/api/master-data/serviceCompanies').send({ name: 'Folio 主体' }).expect(410)
    const created = await agent.post('/api/signing-presets').send({ kind: 'stamp', name: '本地图章', imageData: 'data:image/png;base64,c3RhbXA=', documentSides: ['pickup', 'delivery'] }).expect(201)
    await agent.delete('/api/signing-presets/' + created.body.id).expect(204)
  })
  it('stores default signing layer geometry with signing presets', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const created = await agent.post('/api/signing-presets').send({
      kind: 'stamp',
      name: '带默认位置业务章',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
      isDefault: false,
      defaultLayers: {
        pickup: { x: 101, y: 12, width: 190, height: 98, rotation: 8 },
        delivery: { x: 202, y: 24, width: 180, height: 88, rotation: -4 },
      },
    })

    expect(created.status).toBe(201)
    expect(created.body.defaultLayers).toEqual({
      pickup: { x: 101, y: 12, width: 190, height: 98, rotation: 8 },
      delivery: { x: 202, y: 24, width: 180, height: 88, rotation: -4 },
    })

    const updated = await agent.put(`/api/signing-presets/${created.body.id}`).send({
      ...created.body,
      defaultLayers: {
        pickup: { x: 111, y: 22, width: 210, height: 108, rotation: 10 },
        delivery: { x: 212, y: 34, width: 200, height: 98, rotation: -2 },
      },
    })

    expect(updated.status).toBe(200)
    expect(updated.body.defaultLayers.pickup).toEqual({ x: 111, y: 22, width: 210, height: 108, rotation: 10 })
  })
})
