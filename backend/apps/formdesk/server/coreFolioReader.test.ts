import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { calculatePickupTonnage, findReceiverWarehouseMatch } from '../shared/draftModel.js'
import { assertCoreFolioReadable, type CoreQueryable } from './coreFolioReader.js'
import type { Repository } from './repository.js'
import { loadRuntimeConfig } from './runtimeConfig.js'
import { adminUsername, buildExportDraft, initialPasswordFor, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture.js'

let repository: Repository
const { createTestApp } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
  },
  currentRepository: () => repository,
})

describe('FormDesk Core PG reader & authorization', () => {
  it('filters core folio.contracts by customer authorization and resolves legacy folio_source_bindings', async () => {
    const custA = repository.createRecord('customers', {
      name: '旧客户A名称',
      shortName: '旧A',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    const custB = repository.createRecord('customers', {
      name: '旧客户B名称',
      shortName: '旧B',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    // Simulate legacy binding where source_id !== folio_record_id
    const adminUser = repository.getUserByUsername(adminUsername)!
    repository.provisionExistingFolioRecord(
      'customers',
      custA.id,
      'folio-ent-A',
      { name: '核心库客户A全称', shortName: '核心A' },
      { name: custA.name, shortName: custA.shortName },
      { name: 'folio-ent-A', shortName: 'folio-ent-A' },
      adminUser,
    )
    repository.activateFolioRecord('customers', custA.id, adminUser, { name: '核心库客户A全称', shortName: '核心A' })

    // Create restricted user authorized ONLY for custA
    const userA = repository.createUser({
      username: 'user-only-a',
      name: '仅客户A同事',
      role: 'user',
      customerIds: [custA.id],
    })

    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) {
          return {
            rows: [
              {
                id: 'core-contract-a',
                code: 'FC-000010',
                title: '客户A年度框架协议',
                original_contract_number: 'HT-A-2026',
                contract_kind: 'sale',
                signed_date: '2026-10-01',
                created_at: '2026-10-01T00:00:00Z',
                counterparty_entity_id: 'folio-ent-A',
              },
              {
                id: 'core-contract-b',
                code: 'FC-000011',
                title: '客户B机密销售合同',
                original_contract_number: 'HT-B-SECRET',
                contract_kind: 'sale',
                signed_date: '2026-10-02',
                created_at: '2026-10-02T00:00:00Z',
                counterparty_entity_id: custB.id,
              },
            ],
          }
        }
        return {
          rows: [
            {
              id: 'folio-ent-A',
              kind: 'entities',
              code: 'FE-000010',
              version: 2,
              availability: 'available',
              fields: { 全名: '核心库客户A最新名', 简称: '核心A新', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
            },
            {
              id: 'folio-ent-new',
              kind: 'entities',
              code: 'FE-000099',
              version: 1,
              availability: 'available',
              fields: { 全名: '新建Folio客户', 简称: '新客', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
            },
          ],
        }
      }) as CoreQueryable['query'],
    }

    const app = await createTestApp(repository, { corePool })
    const agentA = request.agent(app)
    await agentA.post('/api/auth/login').send({ username: userA.username, password: initialPasswordFor(userA.username) }).expect(200)

    const bootA = await agentA.get('/api/bootstrap').expect(200)
    // Legacy binding resolved live name from Core PG
    expect(bootA.body.masterData.customers.find((c: { id: string }) => c.id === custA.id)?.name).toBe('核心库客户A最新名')
    // User A sees Customer A's contract, NEVER Customer B's contract number or title
    const contractNumbersA = bootA.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)
    const contractDescsA = bootA.body.masterData.contracts.map((c: { description: string }) => c.description)
    expect(contractNumbersA).toContain('HT-A-2026')
    expect(contractNumbersA).not.toContain('HT-B-SECRET')
    expect(contractDescsA).not.toContain('客户B机密销售合同')

    // Admin sees both contracts AND newly created Folio customer entity
    const agentAdmin = request.agent(app)
    await agentAdmin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootAdmin = await agentAdmin.get('/api/bootstrap').expect(200)
    expect(bootAdmin.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)).toEqual(
      expect.arrayContaining(['HT-A-2026', 'HT-B-SECRET']),
    )
    expect(bootAdmin.body.masterData.customers.some((c: { id: string }) => c.id === 'folio-ent-new')).toBe(true)
  })

  it('requires CORE_DATABASE_URL or DATABASE_URL in production and verifies folio tables on startup', async () => {
    expect(() =>
      loadRuntimeConfig({
        NODE_ENV: 'production',
        AUTH_BRIDGE_SECRET: 'a-very-strong-production-secret-32chars',
        TRADA_INTERNAL_TOKEN: 'b-very-strong-production-token-32chars',
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: 'https://trada.example.com/internal/passauth',
        SESSION_COOKIE_SECURE: 'true',
      }),
    ).toThrow(/CORE_DATABASE_URL|DATABASE_URL/)

    const brokenPool: CoreQueryable = {
      query: (async () => {
        throw new Error('relation "folio.records" does not exist')
      }) as CoreQueryable['query'],
    }
    await expect(assertCoreFolioReadable(brokenPool)).rejects.toThrow(/folio\.records/)
  })

  it('matches same-group receiving warehouses, maps product specs for tonnage, allows core-only export, and serves real Folio catalog codes', async () => {
    // Unbound legacy SQLite records mirroring production (no rows in folio_source_bindings)
    const legacyGroup =
      repository.listRecords('customers').find((c) => c.name === '正新集团') ??
      repository.createRecord('customers', {
        name: '正新集团',
        shortName: '正新',
        pickupServiceCompanyId: '',
        deliveryServiceCompanyId: '',
      })
    const jiagui =
      repository.listRecords('customers').find((c) => c.name === '上海佳规供应链管理有限公司') ??
      repository.createRecord('customers', {
        name: '上海佳规供应链管理有限公司',
        shortName: '',
        pickupServiceCompanyId: '',
        deliveryServiceCompanyId: '',
      })
    const otherCustomer = repository.createRecord('customers', {
      name: '其他集团客户有限公司',
      shortName: '其他客户',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    const jinjiang = repository.createRecord('warehouses', {
      customerId: legacyGroup.id,
      destinationName: '晋江',
      warehouseName: '晋江',
      receiverName: '旧联系人',
      receiverPhone: '13000000000',
      receiverAddress: '旧地址',
    })
    const ziweiyi = repository.createRecord('products', {
      officialName: '紫维艺起酥油',
      aliasName: '紫维艺',
      specification: '',
      unit: '箱',
      requiresContract: true,
    })

    // Ordinary user authorized ONLY for 上海佳规 (NOT 正新集团, NOT 其他集团客户)
    const lizizhao = repository.createUser({
      username: 'lizizhao-core-regression',
      name: '李子钊回归测试',
      role: 'user',
      customerIds: [jiagui.id],
    })

    const coreRecords = [
      {
        id: 'fg-zhengxin',
        kind: 'groups',
        code: 'FG-000001',
        version: 7,
        availability: 'available',
        fields: { 集团名称: '正新集团', 简称: '正新', 往来角色: ['客户'], 资料状态: null },
      },
      {
        id: 'fg-other',
        kind: 'groups',
        code: 'FG-000002',
        version: 1,
        availability: 'available',
        fields: { 集团名称: '其他集团', 简称: '其他', 往来角色: ['客户'], 资料状态: '正常' },
      },
      {
        id: 'fe-jiagui',
        kind: 'entities',
        code: 'FE-000005',
        version: 10,
        availability: 'available',
        fields: { 全名: '上海佳规供应链管理有限公司', 简称: null, 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['fg-zhengxin'], 资料状态: null },
      },
      {
        id: 'fe-other',
        kind: 'entities',
        code: 'FE-000088',
        version: 1,
        availability: 'available',
        fields: { 全名: '其他集团客户有限公司', 简称: '其他客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['fg-other'], 资料状态: '正常' },
      },
      {
        id: 'fe-core-only-customer',
        kind: 'entities',
        code: 'FE-000099',
        version: 1,
        availability: 'available',
        fields: { 全名: '核心库新建客户有限公司', 简称: '核心新客', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' },
      },
      {
        id: 'fe-core-only-own',
        kind: 'entities',
        code: 'FE-000100',
        version: 1,
        availability: 'available',
        fields: { 全名: '核心库新建我方主体有限公司', 简称: '核心我方', 主体用途: ['我方主体'], 资料状态: '正常' },
      },
      {
        id: 'fl-jinjiang',
        kind: 'locations',
        code: 'FL-000016',
        version: 6,
        availability: 'available',
        fields: {
          仓库名称: '晋江',
          所属集团: ['fg-zhengxin'],
          所在地区: null,
          详细地址: '福建省晋江市永和镇侨晖路南星海冷库',
          联系人: '章海锋',
          联系电话: '18771561366',
          资料状态: null,
        },
      },
      {
        id: 'fl-quanzhou-core-new',
        kind: 'locations',
        code: 'FL-000099',
        version: 1,
        availability: 'available',
        fields: {
          仓库名称: '泉州新仓',
          所属集团: ['fg-zhengxin'],
          所在地区: '泉州',
          详细地址: '福建省泉州市冷库',
          联系人: '林仓管',
          联系电话: '13900001111',
          资料状态: '正常',
        },
      },
      {
        id: 'fl-other-group-warehouse',
        kind: 'locations',
        code: 'FL-000077',
        version: 1,
        availability: 'available',
        fields: {
          仓库名称: '他组仓库',
          所属集团: ['fg-other'],
          所在地区: '杭州',
          详细地址: '浙江省杭州市他组地址',
          联系人: '他组联系人',
          联系电话: '13800009999',
          资料状态: '正常',
        },
      },
      {
        id: 'fp-ziweiyi',
        kind: 'products',
        code: 'FP-000003',
        version: 7,
        availability: 'available',
        fields: {
          产品全名: '紫维艺起酥油 16KG/箱',
          产品名称: '紫维艺起酥油',
          规格名称: '16 kg/箱',
          每包装净含量: 16,
          计量单位: 'kg',
          包装单位: '箱',
          每包装净重: 16,
          净重单位: 'kg',
          资料状态: '正常',
        },
      },
      {
        id: 'fp-core-only-fallback',
        kind: 'products',
        code: 'FP-000099',
        version: 1,
        availability: 'available',
        fields: {
          产品全名: '核心库新建奶粉 25KG/袋',
          产品名称: '核心库新建奶粉',
          规格名称: '待完善规格',
          每包装净含量: 25,
          计量单位: 'kg',
          包装单位: '袋',
          资料状态: '正常',
        },
      },
    ]

    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) return { rows: [] }
        return { rows: coreRecords }
      }) as CoreQueryable['query'],
    }
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 core-ok'))
    const app = await createTestApp(repository, { corePool, renderPdf })

    // 1. Ordinary user: 上海佳规 + 晋江 & 泉州新仓, 紫维艺起酥油 16KG/箱 + 1100 箱
    const userAgent = request.agent(app)
    await userAgent.post('/api/auth/login').send({ username: lizizhao.username, password: initialPasswordFor(lizizhao.username) }).expect(200)
    const userBoot = await userAgent.get('/api/bootstrap').expect(200)

    // No duplicate 上海佳规 or 晋江
    expect(userBoot.body.masterData.customers.filter((c: { name: string }) => c.name === '上海佳规供应链管理有限公司')).toHaveLength(1)
    expect(userBoot.body.masterData.warehouses.filter((w: { warehouseName: string }) => w.warehouseName === '晋江')).toHaveLength(1)

    // Same-group warehouse match for 上海佳规 -> 晋江 (overlaid with live 联系人/联系电话/详细地址)
    const matchedJinjiang = findReceiverWarehouseMatch(userBoot.body, jiagui.id, '晋江')
    expect(matchedJinjiang).toMatchObject({
      id: jinjiang.id,
      warehouseName: '晋江',
      receiverName: '章海锋',
      receiverPhone: '18771561366',
      receiverAddress: '福建省晋江市永和镇侨晖路南星海冷库',
    })
    // Same-group newly created Core PG warehouse is also visible & matched for restricted user
    const matchedQuanzhou = findReceiverWarehouseMatch(userBoot.body, jiagui.id, '泉州新仓')
    expect(matchedQuanzhou).toMatchObject({
      id: 'fl-quanzhou-core-new',
      receiverName: '林仓管',
      receiverPhone: '13900001111',
    })
    // Unrelated group's newly created Core PG warehouse is NOT exposed to restricted user
    expect(userBoot.body.masterData.warehouses.some((w: { id: string }) => w.id === 'fl-other-group-warehouse')).toBe(false)

    // Product specification & tonnage calculation (1100 箱 * 16 kg = 17.6吨)
    const overlaidZiweiyi = userBoot.body.masterData.products.find((p: { id: string }) => p.id === ziweiyi.id)
    expect(overlaidZiweiyi).toMatchObject({
      officialName: '紫维艺起酥油 16KG/箱',
      specification: '16 kg/箱',
    })
    expect(calculatePickupTonnage(overlaidZiweiyi, '1100 箱')).toBe('17.6吨')

    const coreOnlyProduct = userBoot.body.masterData.products.find((p: { id: string }) => p.id === 'fp-core-only-fallback')
    expect(coreOnlyProduct?.specification).toBe('25 kg/袋')
    expect(calculatePickupTonnage(coreOnlyProduct, '40 袋')).toBe('1吨')

    // Restricted user cannot capture or export with unauthorized core-only customer
    await userAgent.post('/api/folio-document-snapshots').send({
      draft: buildExportDraft({ customerId: 'fe-core-only-customer', productId: 'fp-core-only-fallback' }),
      sources: [{ sourceTable: 'customers', sourceRecordId: 'fe-core-only-customer' }],
    }).expect(403)

    // 2. Admin: cross-group isolation, core-only snapshot capture + PDF export + preferences, and real Folio catalog codes
    const adminAgent = request.agent(app)
    await adminAgent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const adminBoot = await adminAgent.get('/api/bootstrap').expect(200)

    // Strict isolation: 其他集团客户 MUST NOT match 正新集团's 晋江 warehouse
    expect(findReceiverWarehouseMatch(adminBoot.body, otherCustomer.id, '晋江')).toBeNull()

    // Core-only customer + service company + product pass snapshot capture, export, and favorite preference
    const coreOnlyDraft = buildExportDraft({
      customerId: 'fe-core-only-customer',
      serviceCompanyId: 'fe-core-only-own',
      pickupServiceCompanyId: 'fe-core-only-own',
      deliveryServiceCompanyId: 'fe-core-only-own',
      productId: 'fp-core-only-fallback',
    })
    await adminAgent.post('/api/folio-document-snapshots').send({
      draft: coreOnlyDraft,
      sources: [
        { sourceTable: 'customers', sourceRecordId: 'fe-core-only-customer' },
        { sourceTable: 'service_companies', sourceRecordId: 'fe-core-only-own' },
        { sourceTable: 'products', sourceRecordId: 'fp-core-only-fallback' },
      ],
    }).expect(200)

    const exportId = 'core-only-export-batch-001'
    await adminAgent.post('/api/document-export/pdf/pickup').send({
      exportId,
      draft: coreOnlyDraft,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(200)
    await adminAgent.post('/api/document-export/pdf/delivery').send({
      exportId,
      draft: coreOnlyDraft,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(200)
    await adminAgent.put('/api/master-data-preferences/products').send({ key: 'local:fp-core-only-fallback', visible: false }).expect(200)
    await adminAgent.put('/api/master-data-preferences/products').send({ key: 'local:fp-core-only-fallback', visible: true }).expect(200)
    await adminAgent.put(`/api/product-preferences/${ziweiyi.id}`).send({ favorite: true }).expect(200)

    // Settings Folio catalog returns real codes (eliminating false「关联待核对」)
    const customerCatalog = await adminAgent.get('/api/folio-catalog?resource=customers').expect(200)
    expect(customerCatalog.body.bindings).toEqual(expect.arrayContaining([
      { sourceRecordId: jiagui.id, folioRecordId: 'fe-jiagui' },
      { sourceRecordId: legacyGroup.id, folioRecordId: 'fg-zhengxin' },
    ]))
    expect(customerCatalog.body.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'fe-jiagui', code: 'FE-000005' }),
      expect.objectContaining({ id: 'fg-zhengxin', kind: 'groups', code: 'FG-000001' }),
    ]))
    expect(customerCatalog.body.unmappedSourceIds).not.toContain(jiagui.id)

    const productCatalog = await adminAgent.get('/api/folio-catalog?resource=products').expect(200)
    expect(productCatalog.body.bindings).toContainEqual({ sourceRecordId: ziweiyi.id, folioRecordId: 'fp-ziweiyi' })
    expect(productCatalog.body.records).toContainEqual(expect.objectContaining({ id: 'fp-ziweiyi', code: 'FP-000003' }))

    const warehouseCatalog = await adminAgent.get('/api/folio-catalog?resource=warehouses').expect(200)
    expect(warehouseCatalog.body.bindings).toContainEqual({ sourceRecordId: jinjiang.id, folioRecordId: 'fl-jinjiang' })
    expect(warehouseCatalog.body.records).toContainEqual(expect.objectContaining({ id: 'fl-jinjiang', code: 'FL-000016' }))

    // Draft customer identity catalog distinguishes legacy group vs real customer entity without leaking fields
    const draftCustomerCatalog = await adminAgent.get('/api/draft-customer-catalog').expect(200)
    expect(draftCustomerCatalog.body.bindings).toEqual(expect.arrayContaining([
      { sourceRecordId: jiagui.id, folioRecordId: 'fe-jiagui' },
      { sourceRecordId: legacyGroup.id, folioRecordId: 'fg-zhengxin' },
    ]))
    expect(draftCustomerCatalog.body.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'fe-jiagui', kind: 'entities', fields: {} }),
      expect.objectContaining({ id: 'fg-zhengxin', kind: 'groups', fields: {} }),
    ]))
  })
})
