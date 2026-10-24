import { pbkdf2Sync } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp'
import { ensureFolioSourceBindingStorage, folioSourceBindingSchemaSql } from './folioSourceBindingStorage'
import { createRepository, type Repository } from './repository'
import { createTestServerRegistry } from './testServer'

const testInitialPasswordFor = (username: string) => `TestOnly-${username}-InitialPassword!`

function passwordHash(password: string): string {
  const salt = '00112233445566778899aabbccddeeff'
  const hash = pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex')

  return `pbkdf2_sha256$120000$${salt}$${hash}`
}

describe('FormDesk repository seed password safety', () => {
  const testServers = createTestServerRegistry()
  let tempDir = ''
  let repository: Repository | null = null

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'formdesk-repository-seed-'))
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository?.close()
    repository = null
    await rm(tempDir, { recursive: true, force: true })
  })

  function openRepository(sqlitePath: string): Repository {
    repository = createRepository({
      sqlitePath,
      initialPasswordProvider: testInitialPasswordFor,
    })
    return repository
  }

  function closeRepository() {
    repository?.close()
    repository = null
  }

  it('keeps baseline Folio CREATE definitions and adds new columns through ALTER', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(folioSourceBindingSchemaSql)
    const names = (table: string) => (db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    expect(names('folio_source_bindings')).toEqual([
      'resource_type', 'source_id', 'folio_record_id', 'creator_user_id', 'field_records_json',
      'status', 'created_at', 'activated_at', 'updated_at',
    ])
    expect(names('folio_source_binding_audit_logs')).toEqual([
      'id', 'resource_type', 'source_id', 'folio_record_id', 'actor_user_id',
      'action_type', 'field_records_json', 'created_at',
    ])
    ensureFolioSourceBindingStorage(db)
    expect(names('folio_source_bindings')).toEqual(expect.arrayContaining(['binding_origin', 'pending_values_json']))
    expect(names('folio_source_binding_audit_logs')).toContain('pending_values_json')
    db.close()
  })

  it('initializes a fresh Folio binding database with additive defaults', () => {
    const sqlitePath = join(tempDir, 'folio-binding-fresh.sqlite')
    const source = openRepository(sqlitePath).provisionFolioRecord(
      'serviceCompanies',
      'folio-fresh-binding',
      { name: '新库主体', shortName: '新主体' },
      { name: 'folio-fresh-binding' },
    ).record
    expect(repository?.getFolioBindingMetadata('serviceCompanies', source.id)).toMatchObject({
      bindingOrigin: 'new',
      pendingValues: {},
    })
    closeRepository()
    const inspected = new DatabaseSync(sqlitePath, { readOnly: true })
    const binding = inspected.prepare(
      'select binding_origin as origin, pending_values_json as pendingValues from folio_source_bindings where source_id = ?',
    ).get(source.id)
    expect(binding).toEqual({ origin: 'new', pendingValues: '{}' })
    const audit = inspected.prepare(
      'select pending_values_json as pendingValues from folio_source_binding_audit_logs where source_id = ?',
    ).get(source.id)
    expect(audit).toEqual({ pendingValues: '{}' })
    inspected.close()
  })

  it('keeps detached repository methods bound across runtime initialization', () => {
    const sqlitePath = join(tempDir, 'bound-runtime.sqlite')
    const opened = openRepository(sqlitePath)
    const { getUserByUsername, listSigningPresets, getDataVersion } = opened

    expect(getUserByUsername('junyu')).toMatchObject({ id: 'user-admin' })
    expect(listSigningPresets()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'signing-preset-default-stamp' }),
    ]))
    const version = getDataVersion()
    expect(version).toBeGreaterThan(0)

    closeRepository()
    expect(openRepository(sqlitePath).getDataVersion()).toBe(version)
  })

  it('upgrades an intermediate master-data preference audit table without deleting its rows', () => {
    const sqlitePath = join(tempDir, 'preference-audit-upgrade.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.exec('alter table master_data_preference_audit_logs drop column target_auth_user_id')
    db.prepare(
      `insert into master_data_preference_audit_logs(
         id, actor_auth_user_id, actor_username, actor_display_name,
         target_user_id, resource_type, preference_keys, visible,
         old_hidden_keys, new_hidden_keys, created_at
       ) values('MDPA-existing', 'auth-admin', 'admin', '管理员', 'user-jessie', 'products', '["local:product-sample"]', 0, '[]', '["local:product-sample"]', '2026-09-22T00:00:00.000Z')`,
    ).run()
    db.close()

    openRepository(sqlitePath)
    closeRepository()
    const inspected = new DatabaseSync(sqlitePath, { readOnly: true })
    const columns = (inspected.prepare('pragma table_info(master_data_preference_audit_logs)').all() as Array<{ name: string }>).map((column) => column.name)
    expect(columns).toContain('target_auth_user_id')
    expect(inspected.prepare("select id, target_auth_user_id as targetAuthUserId from master_data_preference_audit_logs where id = 'MDPA-existing'").get()).toEqual({
      id: 'MDPA-existing',
      targetAuthUserId: '',
    })
    inspected.close()
  })

  it('recovers from a first Folio ALTER then preserves old and user-maintained values on rerun', () => {
    const sqlitePath = join(tempDir, 'folio-binding-upgrade.sqlite')
    const source = openRepository(sqlitePath).provisionFolioRecord(
      'serviceCompanies',
      'folio-existing-binding',
      { name: '升级前主体', shortName: '旧主体' },
      { name: 'folio-existing-binding' },
    ).record
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    const beforeBinding = db.prepare(
      'select resource_type, source_id, folio_record_id, creator_user_id, field_records_json, status, created_at, activated_at, updated_at from folio_source_bindings where source_id = ?',
    ).get(source.id)
    const beforeAudit = db.prepare(
      'select id, resource_type, source_id, folio_record_id, actor_user_id, action_type, field_records_json, created_at from folio_source_binding_audit_logs where source_id = ?',
    ).get(source.id)
    const beforePermissions = db.prepare('select user_id, customer_id from user_customer_permissions order by user_id, customer_id').all()
    db.exec('alter table folio_source_bindings drop column binding_origin')
    db.exec('alter table folio_source_bindings drop column pending_values_json')
    db.exec('alter table folio_source_binding_audit_logs drop column pending_values_json')
    // Simulate interruption after the first new column was committed.
    db.exec("alter table folio_source_bindings add column binding_origin text not null default 'new' check(binding_origin in ('new', 'existing'))")
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.getFolioBindingMetadata('serviceCompanies', source.id)).toMatchObject({
      status: 'pending',
      folioRecordId: 'folio-existing-binding',
      bindingOrigin: 'new',
      fieldRecords: { name: 'folio-existing-binding' },
      pendingValues: {},
    })
    closeRepository()
    const edited = new DatabaseSync(sqlitePath)
    edited.prepare('update folio_source_bindings set pending_values_json = ? where source_id = ?').run('{"name":"人工待写值"}', source.id)
    edited.prepare('update folio_source_binding_audit_logs set pending_values_json = ? where source_id = ?').run('{"name":"审计保留值"}', source.id)
    edited.close()
    for (let restart = 0; restart < 2; restart += 1) {
      const reopened = openRepository(sqlitePath)
      expect(reopened.getFolioBindingMetadata('serviceCompanies', source.id)).toMatchObject({
        pendingValues: { name: '人工待写值' },
      })
      closeRepository()
    }
    const inspected = new DatabaseSync(sqlitePath, { readOnly: true })
    expect(inspected.prepare(
      'select resource_type, source_id, folio_record_id, creator_user_id, field_records_json, status, created_at, activated_at, updated_at from folio_source_bindings where source_id = ?',
    ).get(source.id)).toEqual(beforeBinding)
    expect(inspected.prepare(
      'select id, resource_type, source_id, folio_record_id, actor_user_id, action_type, field_records_json, created_at from folio_source_binding_audit_logs where source_id = ?',
    ).get(source.id)).toEqual(beforeAudit)
    expect(inspected.prepare('select user_id, customer_id from user_customer_permissions order by user_id, customer_id').all()).toEqual(beforePermissions)
    const auditColumns = (inspected.prepare('pragma table_info(folio_source_binding_audit_logs)').all() as Array<{ name: string }>).map((column) => column.name)
    expect(auditColumns).toContain('pending_values_json')
    expect(inspected.prepare(
      `select pending_values_json as pendingValues
       from folio_source_binding_audit_logs
       where resource_type = 'serviceCompanies' and source_id = ?`,
    ).get(source.id)).toEqual({ pendingValues: '{"name":"审计保留值"}' })
    inspected.close()
  })

  it('preserves customized default-admin fields and password across repeated restarts', () => {
    const sqlitePath = join(tempDir, 'admin.sqlite')
    const customPassword = 'Custom-Admin-Password!'
    openRepository(sqlitePath).setUserPassword('user-admin', customPassword)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update users
       set username = 'custom-admin',
           role = 'user',
           name = 'Custom Admin',
           phone = '13900000001',
           signature_image = 'data:image/png;base64,custom-admin-signature',
           initial_password_hash = null
       where id = 'user-admin'`,
    ).run()
    db.prepare("delete from user_customer_permissions where user_id = 'user-admin'").run()
    db.close()

    for (let restart = 0; restart < 2; restart += 1) {
      const restarted = openRepository(sqlitePath)
      expect(restarted.authenticateUser('custom-admin', customPassword)).toMatchObject({
        id: 'user-admin',
        username: 'custom-admin',
        role: 'user',
        name: 'Custom Admin',
        phone: '13900000001',
        signatureImage: 'data:image/png;base64,custom-admin-signature',
        customerIds: [],
      })
      expect(restarted.getUserByUsername('junyu')).toBeNull()
      closeRepository()
    }
  })

  it('does not seed a guest profile', () => {
    const sqlitePath = join(tempDir, 'without-guest.sqlite')

    const seeded = openRepository(sqlitePath)

    expect(seeded.getUserByUsername('guest')).toBeNull()
    expect(seeded.listUsers()).not.toContainEqual(expect.objectContaining({ role: 'guest' }))
  })

  it('keeps a legacy guest profile inaccessible instead of upgrading it to a writable user', () => {
    const sqlitePath = join(tempDir, 'legacy-guest.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update users set role = 'guest' where username = 'jessie'").run()
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.getUserByUsername('jessie')).toBeNull()
    expect(restarted.authenticateUser('jessie', testInitialPasswordFor('jessie'))).toBeNull()
    expect(restarted.listUsers()).not.toContainEqual(expect.objectContaining({ username: 'jessie' }))
    expect(() => restarted.provisionPlatformUserProfile('auth-user-new', {
      username: 'jessie',
      displayName: 'Jessie',
    })).toThrowError('FormDesk 游客角色已停用，请先删除旧 profile')
    closeRepository()

    const inspected = new DatabaseSync(sqlitePath, { readOnly: true })
    expect(inspected.prepare("select role, auth_user_id as authUserId from users where username = 'jessie'").get()).toEqual({
      role: 'guest',
      authUserId: null,
    })
    inspected.close()
  })

  it('does not restore a seeded account signature that a user cleared', () => {
    const sqlitePath = join(tempDir, 'signature.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update users set signature_image = '' where id = 'user-jessie'").run()
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.getUserByUsername('jessie')?.signatureImage).toBe('')
  })

  it('preserves existing customer and service-company fields and associations', () => {
    const sqlitePath = join(tempDir, 'customer-service-company.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update customers
       set name = '塔斯汀',
           short_name = '塔斯汀',
           pickup_service_company_id = '',
           delivery_service_company_id = ''
       where id = 'customer-tastient'`,
    ).run()
    db.prepare(
      `update service_companies
       set name = '用户维护服务公司',
           short_name = '用户简称'
       where id = 'service-giverny'`,
    ).run()
    db.close()

    const restarted = openRepository(sqlitePath)
    const masterData = restarted.listMasterData()
    expect(masterData.customers.find((customer) => customer.id === 'customer-tastient')).toMatchObject({
      name: '塔斯汀',
      shortName: '塔斯汀',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    expect(masterData.serviceCompanies.find((company) => company.id === 'service-giverny')).toMatchObject({
      name: '用户维护服务公司',
      shortName: '用户简称',
    })
  })

  it('preserves existing warehouse names and receiver details', () => {
    const sqlitePath = join(tempDir, 'warehouse.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update warehouses
       set destination_name = '用户目的地',
           warehouse_name = '青岛仓',
           receiver_name = '用户收货人',
           receiver_phone = '13900000003',
           receiver_address = '用户维护地址'
       where id = 'warehouse-青岛'`,
    ).run()
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.listMasterData().warehouses.find((warehouse) => warehouse.id === 'warehouse-青岛')).toMatchObject({
      destinationName: '用户目的地',
      warehouseName: '青岛仓',
      receiverName: '用户收货人',
      receiverPhone: '13900000003',
      receiverAddress: '用户维护地址',
    })
  })

  it('preserves every field of existing signing presets', () => {
    const sqlitePath = join(tempDir, 'signing-presets.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const customLayers = {
      pickup: { x: 1, y: 2, width: 3, height: 4, rotation: 5 },
      delivery: { x: 6, y: 7, width: 8, height: 9, rotation: 10 },
    }
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update signing_presets
       set name = '用户默认图章',
           image_data = 'TRADA-user-maintained-stamp',
           service_company_id = 'service-nanjing-hengwei',
           default_layers = ?,
           is_default = 0
       where id = 'signing-preset-default-stamp'`,
    ).run(JSON.stringify(customLayers))
    db.prepare(
      `update signing_presets
       set kind = 'signature',
           name = '用户业务素材',
           image_data = 'data:image/png;base64,user-business-asset',
           user_id = 'user-admin',
           service_company_id = '',
           default_layers = ?,
           is_default = 1
       where id = 'signing-preset-giverny-business-stamp'`,
    ).run(JSON.stringify(customLayers))
    db.prepare(
      `update signing_presets
       set name = '用户清空的签名',
           image_data = '',
           service_company_id = 'service-giverny',
           default_layers = ?,
           is_default = 0
       where id = 'signing-preset-user-jessie-signature'`,
    ).run(JSON.stringify(customLayers))
    db.close()

    const restarted = openRepository(sqlitePath)
    const presets = restarted.listSigningPresets()
    expect(presets.find((preset) => preset.id === 'signing-preset-default-stamp')).toMatchObject({
      kind: 'stamp',
      name: '用户默认图章',
      imageData: 'TRADA-user-maintained-stamp',
      userId: '',
      serviceCompanyId: 'service-nanjing-hengwei',
      defaultLayers: customLayers,
      isDefault: false,
    })
    expect(presets.find((preset) => preset.id === 'signing-preset-giverny-business-stamp')).toMatchObject({
      kind: 'signature',
      name: '用户业务素材',
      imageData: 'data:image/png;base64,user-business-asset',
      userId: 'user-admin',
      serviceCompanyId: '',
      defaultLayers: customLayers,
      isDefault: true,
    })
    expect(presets.find((preset) => preset.id === 'signing-preset-user-jessie-signature')).toMatchObject({
      kind: 'signature',
      name: '用户清空的签名',
      imageData: '',
      userId: 'user-jessie',
      serviceCompanyId: 'service-giverny',
      defaultLayers: customLayers,
      isDefault: false,
    })
  })

  it('seeds the complete baseline on a fresh database', () => {
    const sqlitePath = join(tempDir, 'fresh-baseline.sqlite')
    const fresh = openRepository(sqlitePath)

    expect(
      Object.fromEntries(
        fresh.listUsers().map((user) => [user.id, {
          username: user.username,
          role: user.role,
          customerIds: user.customerIds,
        }]),
      ),
    ).toEqual({
      'user-admin': {
        username: 'junyu',
        role: 'admin',
        customerIds: ['customer-tastient', 'customer-zhengxin'],
      },
      'user-jessie': {
        username: 'jessie',
        role: 'user',
        customerIds: ['customer-tastient'],
      },
      'user-lizizhao': {
        username: 'lizizhao',
        role: 'user',
        customerIds: ['customer-zhengxin'],
      },
    })

    const masterData = fresh.listMasterData()
    expect(masterData.customers).toHaveLength(2)
    expect(masterData.customers.find((customer) => customer.id === 'customer-tastient')).toMatchObject({
      name: '塔斯汀餐饮管理有限公司',
      shortName: '塔斯汀',
      pickupServiceCompanyId: 'service-giverny',
      deliveryServiceCompanyId: 'service-giverny',
    })
    expect(masterData.customers.find((customer) => customer.id === 'customer-zhengxin')).toMatchObject({
      name: '正新集团',
      shortName: '正新',
      pickupServiceCompanyId: 'service-nanjing-hengwei',
      deliveryServiceCompanyId: 'service-hengwei-shichuang',
    })
    expect(masterData.serviceCompanies.map((company) => company.id).sort()).toEqual([
      'service-giverny',
      'service-hengwei-shichuang',
      'service-nanjing-hengwei',
    ])
    expect(masterData.upstreamCompanies.map((company) => company.id)).toEqual(['upstream-xingshuangyao'])
    expect(masterData.products.map((product) => product.id)).toEqual(['product-sample'])
    expect(masterData.warehouses).toHaveLength(21)
    expect(masterData.warehouses.find((warehouse) => warehouse.id === 'warehouse-青岛')).toMatchObject({
      customerId: 'customer-tastient',
      destinationName: '青岛',
      warehouseName: '青岛',
      receiverName: '张家于',
      receiverPhone: '15159336009',
      receiverAddress: '山东省青岛市即墨区大信镇天山三路26号的万纬青即墨园区',
    })

    expect(fresh.listSigningPresets().map((preset) => preset.id).sort()).toEqual([
      'signing-preset-default-signature',
      'signing-preset-default-stamp',
      'signing-preset-giverny-business-stamp',
      'signing-preset-user-jessie-signature',
      'signing-preset-user-lizizhao-signature',
    ])
  })

  it('rotates a legacy predictable password even when its initial marker is missing', () => {
    const sqlitePath = join(tempDir, 'legacy-password.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const legacyPassword = 'hwscjessie123321@#'
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update users
       set password_hash = ?, initial_password_hash = null
       where id = 'user-jessie'`,
    ).run(passwordHash(legacyPassword))
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.authenticateUser('jessie', legacyPassword)).toBeNull()
    expect(restarted.authenticateUser('jessie', testInitialPasswordFor('jessie'))).toMatchObject({
      id: 'user-jessie',
    })
  })


  it('rotates a password that still equals its stored initial hash', () => {
    const sqlitePath = join(tempDir, 'stored-initial.sqlite')
    openRepository(sqlitePath)
    closeRepository()

    const retiredInitialPassword = 'Retired-Random-Initial!'
    const retiredInitialHash = passwordHash(retiredInitialPassword)
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update users
       set password_hash = ?, initial_password_hash = ?
       where id = 'user-jessie'`,
    ).run(retiredInitialHash, retiredInitialHash)
    db.close()

    const restarted = openRepository(sqlitePath)
    expect(restarted.authenticateUser('jessie', retiredInitialPassword)).toBeNull()
    expect(restarted.authenticateUser('jessie', testInitialPasswordFor('jessie'))).toMatchObject({
      id: 'user-jessie',
    })
  })

  it('uses one injected initial password per username during a repository lifecycle', () => {
    const sqlitePath = join(tempDir, 'provider-cache.sqlite')
    const calls = new Map<string, number>()
    const provider = (username: string) => {
      const nextCall = (calls.get(username) ?? 0) + 1
      calls.set(username, nextCall)
      return `TestOnly-${username}-${nextCall}`
    }

    repository = createRepository({ sqlitePath, initialPasswordProvider: provider })
    repository.resetUserToInitialPassword('user-admin')
    repository.resetUserToInitialPassword('user-admin')

    expect(calls.get('junyu')).toBe(1)
    expect(repository.authenticateUser('junyu', 'TestOnly-junyu-1')).toMatchObject({ id: 'user-admin' })
  })

  it('derives distinct default initial passwords from each repository entropy source', () => {
    const firstPath = join(tempDir, 'random-first.sqlite')
    const secondPath = join(tempDir, 'random-second.sqlite')
    const firstEntropy = Buffer.alloc(32, 0x11)
    const secondEntropy = Buffer.alloc(32, 0x22)
    const firstPassword = firstEntropy.toString('base64url')
    const secondPassword = secondEntropy.toString('base64url')

    repository = createRepository({
      sqlitePath: firstPath,
      initialPasswordEntropyProvider: () => firstEntropy,
    })
    expect(repository.authenticateUser('junyu', firstPassword)).toMatchObject({ id: 'user-admin' })
    expect(repository.authenticateUser('junyu', secondPassword)).toBeNull()
    expect(repository.authenticateUser('junyu', 'hwscjunyu123321@#')).toBeNull()
    expect(repository.authenticateUser('guest', 'hwscguest111')).toBeNull()
    closeRepository()

    repository = createRepository({
      sqlitePath: secondPath,
      initialPasswordEntropyProvider: () => secondEntropy,
    })
    expect(repository.authenticateUser('junyu', secondPassword)).toMatchObject({ id: 'user-admin' })
    expect(repository.authenticateUser('junyu', firstPassword)).toBeNull()
    expect(repository.authenticateUser('junyu', 'hwscjunyu123321@#')).toBeNull()
    expect(repository.authenticateUser('guest', 'hwscguest111')).toBeNull()
  })

  it('keeps a Folio provision pending until its exact source binding is activated', () => {
    const sqlitePath = join(tempDir, 'folio-provision.sqlite')
    const opened = openRepository(sqlitePath)
    const before = opened.getDataVersion()
    const first = opened.provisionFolioRecord(
      'products',
      'folio-product-palm-oil',
      {
        officialName: '棕榈液油',
        aliasName: '',
        specification: '20kg/箱',
        unit: '箱',
        requiresContract: true,
      },
      { officialName: 'folio-product-palm-oil', specification: 'folio-sku-palm-oil' },
    )

    expect(first.created).toBe(true)
    expect(opened.getDataVersion()).toBeGreaterThan(before)
    expect(opened.listRecords('products')).not.toContainEqual(expect.objectContaining({ id: first.record.id }))
    expect(opened.getFolioSourceRecord('products', first.record.id)).toMatchObject({
      id: first.record.id,
      officialName: '棕榈液油',
    })
    expect(opened.getFolioBindings('products', first.record.id)).toBeUndefined()

    const retried = opened.provisionFolioRecord(
      'products',
      'folio-product-palm-oil',
      {
        officialName: '不应按名称覆盖',
        aliasName: '',
        specification: '20kg/箱',
        unit: '箱',
        requiresContract: true,
      },
      { specification: 'folio-sku-palm-oil', officialName: 'folio-product-palm-oil' },
    )
    expect(retried).toEqual({ record: first.record, created: false })

    expect(() => opened.provisionFolioRecord(
      'products',
      'folio-product-palm-oil',
      {
        officialName: '不应按名称覆盖',
        aliasName: '',
        specification: '',
        unit: '',
        requiresContract: false,
      },
      { officialName: 'folio-product-palm-oil' },
    )).toThrow('Folio 资料已选择不同字段绑定')

    opened.activateFolioRecord('products', first.record.id)
    expect(opened.listRecords('products')).toContainEqual(expect.objectContaining({ id: first.record.id }))
    expect(opened.getFolioBindings('products', first.record.id)).toEqual({
      officialName: 'folio-product-palm-oil',
      specification: 'folio-sku-palm-oil',
    })
  })

  it('lets another authorized user reuse an active Folio identity without changing its local product settings', () => {
    const opened = openRepository(join(tempDir, 'folio-active-reuse.sqlite'))
    const firstUser = opened.getUserByUsername('jessie')!
    const secondUser = opened.getUserByUsername('lizizhao')!
    const first = opened.provisionFolioRecord(
      'products',
      'folio-product-shared-identity',
      { officialName: '共享产品', aliasName: '首个别名', specification: '12kg/箱', unit: '箱', requiresContract: true },
      { officialName: 'folio-product-shared-identity', specification: 'folio-sku-shared-identity' },
      firstUser,
    )
    opened.activateFolioRecord('products', first.record.id, firstUser)

    const reused = opened.provisionFolioRecord(
      'products',
      'folio-product-shared-identity',
      { officialName: '不应覆盖', aliasName: '不应覆盖', specification: '', unit: '', requiresContract: false },
      { specification: 'folio-sku-shared-identity', officialName: 'folio-product-shared-identity' },
      secondUser,
    )

    expect(reused).toEqual({ record: first.record, created: false })
    expect(opened.getFolioSourceRecord('products', first.record.id)).toMatchObject({
      officialName: '共享产品', aliasName: '首个别名', specification: '12kg/箱', unit: '箱', requiresContract: true,
    })
  })

  it('stores product favourites per user without making them a product visibility rule', () => {
    const sqlitePath = join(tempDir, 'product-favourites.sqlite')
    const opened = openRepository(sqlitePath)
    const productId = opened.listRecords('products')[0]?.id
    const jessie = opened.getUserByUsername('jessie')
    const lizizhao = opened.getUserByUsername('lizizhao')

    expect(productId).toBeTruthy()
    expect(jessie).not.toBeNull()
    expect(lizizhao).not.toBeNull()
    expect(opened.setUserFavoriteProduct(jessie!.id, productId!, true)).toEqual([productId])
    expect(opened.getUserByUsername('jessie')?.favoriteProductIds).toEqual([productId])
    expect(opened.getUserByUsername('lizizhao')?.favoriteProductIds).toEqual([])
    expect(opened.listRecords('products', jessie!)).toContainEqual(expect.objectContaining({ id: productId }))
    expect(opened.setUserFavoriteProduct(jessie!.id, productId!, false)).toEqual([])
  })

  it('allows local admin login through an explicit test provider without creating guest access', async () => {
    const sqlitePath = join(tempDir, 'local-login.sqlite')
    const app = await testServers.listen(createApp(openRepository(sqlitePath), { sessionCookieName: 'test_session' }))

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'junyu', password: testInitialPasswordFor('junyu') })
      .expect(200)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'guest', password: testInitialPasswordFor('guest') })
      .expect(401)
  })
})
