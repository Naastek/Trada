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
    // Simulate archived legacy_folio_id_aliases where legacy_source_id !== folio_record_id
    repository.archiveLegacyFolioAlias('customers', custA.id, 'folio-ent-A')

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

    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 migrated-grant'))
    const app = await createTestApp(repository, { corePool, renderPdf })
    const agentA = request.agent(app)
    await agentA.post('/api/auth/login').send({ username: userA.username, password: initialPasswordFor(userA.username) }).expect(200)

    const bootA = await agentA.get('/api/bootstrap').expect(200)
    // Core mode keys live master data by canonical Folio UUID
    expect(bootA.body.masterData.customers.find((c: { id: string }) => c.id === 'folio-ent-A')?.name).toBe('核心库客户A最新名')
    expect(bootA.body.masterData.customers.some((c: { id: string }) => c.id === custA.id)).toBe(false)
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
    repository.createRecord('customers', {
      name: '其他集团客户有限公司',
      shortName: '其他客户',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    repository.createRecord('warehouses', {
      customerId: legacyGroup.id,
      destinationName: '晋江',
      warehouseName: '晋江',
      receiverName: '旧联系人',
      receiverPhone: '13000000000',
      receiverAddress: '旧地址',
    })
    repository.createRecord('products', {
      officialName: '紫维艺起酥油',
      aliasName: '紫维艺',
      specification: '',
      unit: '箱',
      requiresContract: true,
    })

    repository.archiveLegacyFolioAlias('customers', jiagui.id, 'fe-jiagui')
    repository.upsertProductSettings('fp-ziweiyi', { aliasName: '紫维艺', unit: '箱', requiresContract: true })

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

    // Same-group warehouse match for 上海佳规 (canonical Folio ID fe-jiagui) -> 晋江 (canonical Folio ID fl-jinjiang)
    const matchedJinjiang = findReceiverWarehouseMatch(userBoot.body, 'fe-jiagui', '晋江')
    expect(matchedJinjiang).toMatchObject({
      id: 'fl-jinjiang',
      warehouseName: '晋江',
      receiverName: '章海锋',
      receiverPhone: '18771561366',
      receiverAddress: '福建省晋江市永和镇侨晖路南星海冷库',
    })
    // Same-group newly created Core PG warehouse is also visible & matched for restricted user
    const matchedQuanzhou = findReceiverWarehouseMatch(userBoot.body, 'fe-jiagui', '泉州新仓')
    expect(matchedQuanzhou).toMatchObject({
      id: 'fl-quanzhou-core-new',
      receiverName: '林仓管',
      receiverPhone: '13900001111',
    })
    // Unrelated group's newly created Core PG warehouse is NOT exposed to restricted user
    expect(userBoot.body.masterData.warehouses.some((w: { id: string }) => w.id === 'fl-other-group-warehouse')).toBe(false)

    // Product specification & tonnage calculation (1100 箱 * 16 kg = 17.6吨) on canonical Folio product ID
    const overlaidZiweiyi = userBoot.body.masterData.products.find((p: { id: string }) => p.id === 'fp-ziweiyi')
    expect(overlaidZiweiyi).toMatchObject({
      officialName: '紫维艺起酥油 16KG/箱',
      specification: '16 kg/箱',
      aliasName: '紫维艺',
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
    expect(findReceiverWarehouseMatch(adminBoot.body, 'fe-other', '晋江')).toBeNull()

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
    await adminAgent.put('/api/product-preferences/fp-ziweiyi').send({ favorite: true }).expect(200)

    // Legacy mapping routes (/api/folio-catalog, /api/draft-customer-catalog) are retired (410 Gone)
    await adminAgent.get('/api/folio-catalog?resource=customers').expect(410)
    await adminAgent.get('/api/folio-catalog?resource=products').expect(410)
    await adminAgent.get('/api/folio-catalog?resource=warehouses').expect(410)
    await adminAgent.get('/api/draft-customer-catalog').expect(410)
  })

  it('uses Folio Core PG as sole source for contracts/products/warehouses, enforces Stoka boundary, and persists FormDesk-only settings on Folio IDs', async () => {
    // Seed a legacy local contract and archived product in SQLite — neither should leak once Core PG is active
    const legacyCustomer = repository.createRecord('customers', {
      name: '贝沃（河南）食品有限公司',
      shortName: '贝沃',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    repository.archiveLegacyFolioAlias('customers', legacyCustomer.id, 'fe-bw')
    repository.createRecord('contracts', {
      customerId: legacyCustomer.id,
      contractNumber: 'LOCAL-ONLY-LEGACY',
      contractType: 'upstream',
      addedDate: '2026-01-01',
      description: '不应混入核心库模式',
    })
    repository.createRecord('products', {
      officialName: '奥尔良风味鸡腿排',
      aliasName: '',
      specification: '9.68 kg/箱',
      unit: '箱',
      requiresContract: true,
    })

    const userBeiwo = repository.createUser({
      username: 'user-beiwo',
      name: '贝沃专员',
      role: 'user',
      customerIds: [legacyCustomer.id],
    })

    const coreRecords = [
      { id: 'fg-zx', kind: 'groups', code: 'FG-000001', version: 1, availability: 'available', fields: { 集团名称: '正新集团', 往来角色: ['客户'] } },
      { id: 'fg-xsy', kind: 'groups', code: 'FG-000004', version: 1, availability: 'available', fields: { 集团名称: '星双耀集团', 往来角色: ['供应商'] } },
      { id: 'fe-hw', kind: 'entities', code: 'FE-000001', version: 1, availability: 'available', fields: { 全名: '恒伟实创', 简称: '恒伟实创', 主体用途: ['我方主体'], 资料状态: '正常' } },
      { id: 'fe-jg', kind: 'entities', code: 'FE-000005', version: 1, availability: 'available', fields: { 全名: '上海佳规供应链管理有限公司', 简称: '佳规', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['fg-zx'], 资料状态: '正常' } },
      { id: 'fe-bw', kind: 'entities', code: 'FE-000017', version: 1, availability: 'available', fields: { 全名: '贝沃（河南）食品有限公司', 简称: '贝沃', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: [], 资料状态: '正常' } },
      { id: 'fp-palm', kind: 'products', code: 'FP-000009', version: 1, availability: 'available', fields: { 产品全名: '棕榈液油', 产品名称: '棕榈液油', 规格名称: '散装', 资料状态: '正常' } },
      { id: 'fp-arch', kind: 'products', code: 'FP-000008', version: 1, availability: 'archived', fields: { 产品全名: '奥尔良风味鸡腿排 9.68KG/箱', 产品名称: '奥尔良风味鸡腿排', 规格名称: '9.68 kg/箱', 资料状态: '归档' } },
      { id: 'fl-bw', kind: 'locations', code: 'FL-000069', version: 1, availability: 'available', fields: { 仓库名称: '河南工厂', 所属集团: [], 所在地区: '河南工厂', 联系人: '冯海', 联系电话: '15937145804', 详细地址: '河南省周口市', 资料状态: '正常' } },
      { id: 'fl-stoka', kind: 'locations', code: 'FL-000061', version: 1, availability: 'available', fields: { 仓库名称: '上海仓', 所属集团: ['fg-xsy'], 资料状态: '正常' } },
    ]
    const coreContracts = [
      {
        id: 'fc-zx-1',
        code: 'FC-000005',
        title: '采购合同 2026110502',
        original_contract_number: '2026110502',
        contract_kind: 'purchase',
        customer_group_id: 'fg-zx',
        signed_date: '2026-11-08',
        created_at: '2026-11-08T00:00:00Z',
        counterparty_entity_id: null,
      },
    ]

    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) return { rows: coreContracts }
        return { rows: coreRecords }
      }) as CoreQueryable['query'],
    }

    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 migrated-grant'))
    const app = await createTestApp(repository, { corePool, renderPdf })
    const adminAgent = request.agent(app)
    await adminAgent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    // Local contract CRUD is retired when Core PG is active
    await adminAgent.post('/api/master-data/contracts').send({
      customerId: legacyCustomer.id,
      contractNumber: 'NEW-LOCAL',
      contractType: 'upstream',
      addedDate: '2026-11-25',
      description: '',
    }).expect(410)

    // FormDesk-only settings on Folio-native IDs succeed
    await adminAgent.put('/api/product-settings/fp-palm').send({ aliasName: '棕榈液油简称', unit: '吨', requiresContract: true }).expect(200)
    await adminAgent.put('/api/warehouse-settings/fl-bw').send({ customerId: 'fe-bw' }).expect(200)
    await adminAgent.put('/api/customer-assignments/fe-jg').send({ userIds: [userBeiwo.id] }).expect(200)
    await adminAgent.put('/api/customer-header-preferences/fe-jg').send({ pickupServiceCompanyId: 'fe-hw', deliveryServiceCompanyId: 'fe-hw' }).expect(200)

    const adminBoot = await adminAgent.get('/api/bootstrap').expect(200)
    // Local-only legacy contract does NOT leak; Folio contract appears with folioCode & customerGroupName
    expect(adminBoot.body.masterData.contracts).toEqual([
      expect.objectContaining({
        id: 'fc-zx-1',
        contractNumber: '2026110502',
        folioCode: 'FC-000005',
        customerGroupId: 'fg-zx',
        customerGroupName: '正新集团',
      }),
    ])
    // Archived product is excluded; Folio-native product carries FormDesk-only settings
    expect(adminBoot.body.masterData.products.some((p: { officialName: string }) => p.officialName.includes('奥尔良'))).toBe(false)
    expect(adminBoot.body.masterData.products.find((p: { id: string }) => p.id === 'fp-palm')).toMatchObject({
      aliasName: '棕榈液油简称',
      unit: '吨',
      requiresContract: true,
    })
    // Stoka supplier warehouse is excluded; 河南工厂 is linked to 贝沃 (canonical Folio UUID fe-bw)
    expect(adminBoot.body.masterData.warehouses.some((w: { id: string }) => w.id === 'fl-stoka')).toBe(false)
    expect(adminBoot.body.masterData.warehouses.find((w: { id: string }) => w.id === 'fl-bw')?.customerId).toBe('fe-bw')

    // Restricted user authorized for 贝沃 + 正新集团's 上海佳规 sees 河南工厂 AND 正新集团's upstream contract
    const userAgent = request.agent(app)
    await userAgent.post('/api/auth/login').send({ username: userBeiwo.username, password: initialPasswordFor(userBeiwo.username) }).expect(200)
    const userBoot = await userAgent.get('/api/bootstrap').expect(200)
    expect(userBoot.body.masterData.warehouses.some((w: { id: string }) => w.id === 'fl-bw')).toBe(true)
    expect(userBoot.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)).toContain('2026110502')

    // Point 3: Historical export with legacy customerId succeeds after grant migrates to Folio UUID, and returns 403 once revoked
    const legacyDraft = buildExportDraft({
      customerId: legacyCustomer.id,
      serviceCompanyId: 'fe-hw',
      pickupServiceCompanyId: 'fe-hw',
      deliveryServiceCompanyId: 'fe-hw',
      productId: 'fp-palm',
    })
    const histExportId = 'hist-migrated-grant-001'
    await userAgent.post('/api/document-export/pdf/pickup').send({
      exportId: histExportId,
      draft: legacyDraft,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(200)

    // Migrate userBeiwo's customer grant from legacyCustomer.id -> fe-bw (removing old customerId)
    await adminAgent.put(`/api/customer-assignments/${legacyCustomer.id}`).send({ userIds: [] }).expect(200)
    await adminAgent.put('/api/customer-assignments/fe-bw').send({ userIds: [userBeiwo.id] }).expect(200)

    // Re-exporting the SAME historical exportId with legacy customerId STILL SUCCEEDS under the active migrated grant
    await userAgent.post('/api/document-export/pdf/delivery').send({
      exportId: histExportId,
      draft: legacyDraft,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(200)

    // Revoking the migrated grant on fe-bw MUST deny access (403)
    await adminAgent.put('/api/customer-assignments/fe-bw').send({ userIds: [] }).expect(200)
    await userAgent.post('/api/document-export/pdf/delivery').send({
      exportId: histExportId,
      draft: legacyDraft,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(403)
  })

  it('aligns serviceCompanies visibility across bootstrap, resolve/capture/export, signing presets, and admin settings after Folio UUID migration', async () => {
    const adminUser = repository.getUserByUsername(adminUsername)!
    const giverny = repository.listRecords('serviceCompanies').find((c) => c.id === 'service-giverny')!
    const hengwei =
      repository.listRecords('serviceCompanies').find((c) => c.name === '恒伟实创（上海）食品科技有限公司') ??
      repository.createRecord('serviceCompanies', {
        name: '恒伟实创（上海）食品科技有限公司',
        shortName: '恒伟实创',
      })
    const guanghui =
      repository.listRecords('serviceCompanies').find((c) => c.name === '广荟（广州）食品有限公司') ??
      repository.createRecord('serviceCompanies', {
        name: '广荟（广州）食品有限公司',
        shortName: '广荟',
      })

    // Legacy customers bound to legacy service company IDs (mirroring production)
    const ensureCustomer = (name: string, shortName: string, serviceCompanyId: string) => {
      const existing = repository.listRecords('customers').find((c) => c.name === name)
      if (existing) {
        return repository.updateCustomerSettings(existing.id, {
          pickupServiceCompanyId: serviceCompanyId,
          deliveryServiceCompanyId: serviceCompanyId,
        })
      }
      return repository.createRecord('customers', {
        name,
        shortName,
        pickupServiceCompanyId: serviceCompanyId,
        deliveryServiceCompanyId: serviceCompanyId,
      })
    }
    const tastient = ensureCustomer('塔斯汀餐饮管理有限公司', '塔斯汀', giverny.id)
    const jiagui = ensureCustomer('上海佳规供应链管理有限公司', '佳规', hengwei.id)
    const otherCustomer = ensureCustomer('上海国际主题乐园有限公司', '迪士尼', '')

    // Bind legacy records to Folio UUIDs (status = active)
    const bindActive = (
      resource: 'customers' | 'serviceCompanies',
      sourceId: string,
      folioRecordId: string,
      name: string,
      shortName: string,
    ) => {
      repository.provisionExistingFolioRecord(
        resource,
        sourceId,
        folioRecordId,
        { name, shortName },
        { name, shortName },
        { name: folioRecordId, shortName: folioRecordId },
        adminUser,
      )
      repository.activateFolioRecord(resource, sourceId, adminUser, { name, shortName })
    }

    bindActive('serviceCompanies', giverny.id, 'fe-giverny', giverny.name, giverny.shortName)
    bindActive('serviceCompanies', hengwei.id, 'fe-hengwei', hengwei.name, hengwei.shortName)
    bindActive('serviceCompanies', guanghui.id, 'fe-guanghui', guanghui.name, guanghui.shortName)
    bindActive('customers', tastient.id, 'fe-tastient', tastient.name, tastient.shortName)
    bindActive('customers', jiagui.id, 'fe-jiagui', jiagui.name, jiagui.shortName)
    bindActive('customers', otherCustomer.id, 'fe-other', otherCustomer.name, otherCustomer.shortName)

    const jessie = repository.createUser({ username: 'jessie-sc', name: 'Jessie', role: 'user', customerIds: [] })
    const lizizhao = repository.createUser({ username: 'lizizhao-sc', name: 'Lizizhao', role: 'user', customerIds: [] })
    const johnson = repository.createUser({ username: 'johnson-sc', name: 'Johnson', role: 'user', customerIds: [] })

    // Stamps keyed by migrated Folio UUIDs
    repository.createSigningPreset({
      kind: 'stamp',
      name: '吉维尼业务章',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
      serviceCompanyId: 'fe-giverny',
      documentSides: ['pickup', 'delivery'],
      isDefault: false,
    })
    repository.createSigningPreset({
      kind: 'stamp',
      name: '恒伟实创章',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
      serviceCompanyId: 'fe-hengwei',
      documentSides: ['pickup', 'delivery'],
      isDefault: false,
    })

    const coreRecords = [
      { id: 'fe-giverny', kind: 'entities', code: 'FE-000001', version: 1, availability: 'available', fields: { 全名: giverny.name, 简称: '吉维尼', 主体用途: ['我方主体'], 资料状态: '正常' } },
      { id: 'fe-hengwei', kind: 'entities', code: 'FE-000002', version: 1, availability: 'available', fields: { 全名: hengwei.name, 简称: '恒伟实创', 主体用途: ['我方主体'], 资料状态: '正常' } },
      { id: 'fe-guanghui', kind: 'entities', code: 'FE-000003', version: 1, availability: 'available', fields: { 全名: guanghui.name, 简称: '广荟', 主体用途: ['我方主体'], 资料状态: '正常' } },
      { id: 'fe-tastient', kind: 'entities', code: 'FE-000010', version: 1, availability: 'available', fields: { 全名: tastient.name, 简称: '塔斯汀', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'fe-jiagui', kind: 'entities', code: 'FE-000011', version: 1, availability: 'available', fields: { 全名: jiagui.name, 简称: '佳规', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'fe-other', kind: 'entities', code: 'FE-000012', version: 1, availability: 'available', fields: { 全名: otherCustomer.name, 简称: '迪士尼', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'fp-item', kind: 'products', code: 'FP-000001', version: 1, availability: 'available', fields: { 产品全名: '测试产品', 产品名称: '测试产品', 规格名称: '10 kg/箱', 资料状态: '正常' } },
    ]
    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) return { rows: [] }
        return { rows: coreRecords }
      }) as CoreQueryable['query'],
    }
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 sc-visibility'))
    const app = await createTestApp(repository, { corePool, renderPdf })

    const adminAgent = request.agent(app)
    await adminAgent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    // Assign customers using migrated Folio UUIDs (no legacy customer IDs in user_customer_permissions)
    await adminAgent.put('/api/customer-assignments/fe-tastient').send({ userIds: [jessie.id] }).expect(200)
    await adminAgent.put('/api/customer-assignments/fe-jiagui').send({ userIds: [jessie.id, lizizhao.id] }).expect(200)
    await adminAgent.put('/api/customer-assignments/fe-other').send({ userIds: [johnson.id] }).expect(200)

    // Explicitly configure 恒伟实创 (jessie + lizizhao) and 吉维尼 (jessie only) on Folio UUIDs (leave 广荟 unconfigured -> visible to all)
    await adminAgent
      .put('/api/master-data-visibility/serviceCompanies/fe-giverny')
      .send({ userIds: [jessie.id] })
      .expect(200)
    const putVis = await adminAgent
      .put('/api/master-data-visibility/serviceCompanies/fe-hengwei')
      .send({ userIds: [jessie.id, lizizhao.id] })
      .expect(200)
    expect(putVis.body.assignments['fe-hengwei'].sort()).toEqual([jessie.id, lizizhao.id].sort())
    expect(putVis.body.assignments['fe-giverny']).toContain(jessie.id)
    expect(putVis.body.assignments['fe-giverny']).not.toContain(lizizhao.id)
    expect(putVis.body.assignments['fe-giverny']).not.toContain(johnson.id)
    expect(putVis.body.assignments['fe-guanghui']).toEqual(expect.arrayContaining([jessie.id, lizizhao.id, johnson.id]))

    // GET /api/master-data-visibility/serviceCompanies returns the same Folio UUID assignments
    const getVis = await adminAgent.get('/api/master-data-visibility/serviceCompanies').expect(200)
    expect(getVis.body.assignments['fe-hengwei'].sort()).toEqual([jessie.id, lizizhao.id].sort())
    expect(getVis.body.assignments['fe-giverny']).toContain(jessie.id)
    expect(getVis.body.assignments['fe-giverny']).not.toContain(lizizhao.id)
    expect(getVis.body.assignments['fe-giverny']).not.toContain(johnson.id)

    // 1. Jessie: sees 吉维尼, 恒伟实创, 广荟 + both stamps; snapshot/resolve/export all succeed for 吉维尼 & 恒伟实创
    const jessieAgent = request.agent(app)
    await jessieAgent.post('/api/auth/login').send({ username: jessie.username, password: initialPasswordFor(jessie.username) }).expect(200)
    const jessieBoot = await jessieAgent.get('/api/bootstrap').expect(200)
    expect(jessieBoot.body.masterData.serviceCompanies.map((c: { id: string }) => c.id).sort()).toEqual([
      'fe-giverny',
      'fe-guanghui',
      'fe-hengwei',
    ])
    expect(jessieBoot.body.signingPresets.map((p: { name: string }) => p.name)).toEqual(
      expect.arrayContaining(['吉维尼业务章', '恒伟实创章']),
    )

    for (const [label, scId, custId] of [
      ['giverny', 'fe-giverny', 'fe-tastient'],
      ['hengwei', 'fe-hengwei', 'fe-jiagui'],
    ] as const) {
      const draft = buildExportDraft({
        customerId: custId,
        serviceCompanyId: scId,
        pickupServiceCompanyId: scId,
        deliveryServiceCompanyId: scId,
        productId: 'fp-item',
      })
      await jessieAgent.post('/api/folio-document-snapshots').send({
        draft,
        sources: [{ sourceTable: 'service_companies', sourceRecordId: scId }],
      }).expect(200)
      await jessieAgent.post('/api/document/resolve').send({ draft }).expect(200)
      const batchId = `jessie-${label}-batch-001`
      await jessieAgent.post('/api/document-export/pdf/pickup').send({
        exportId: batchId,
        draft,
        signatureLayers: { pickup: [], delivery: [] },
      }).expect(200)
      await jessieAgent.post('/api/document-export/pdf/delivery').send({
        exportId: batchId,
        draft,
        signatureLayers: { pickup: [], delivery: [] },
      }).expect(200)
    }

    // 2. Lizizhao: sees 恒伟实创 & 广荟, NOT 吉维尼 (and not 吉维尼业务章); 吉维尼 resolve/export -> 403
    const lizizhaoAgent = request.agent(app)
    await lizizhaoAgent.post('/api/auth/login').send({ username: lizizhao.username, password: initialPasswordFor(lizizhao.username) }).expect(200)
    const lizizhaoBoot = await lizizhaoAgent.get('/api/bootstrap').expect(200)
    expect(lizizhaoBoot.body.masterData.serviceCompanies.map((c: { id: string }) => c.id).sort()).toEqual([
      'fe-guanghui',
      'fe-hengwei',
    ])
    expect(lizizhaoBoot.body.signingPresets.map((p: { name: string }) => p.name)).not.toContain('吉维尼业务章')
    await lizizhaoAgent.post('/api/document/resolve').send({
      draft: buildExportDraft({
        customerId: 'fe-jiagui',
        serviceCompanyId: 'fe-giverny',
        pickupServiceCompanyId: 'fe-giverny',
        deliveryServiceCompanyId: 'fe-giverny',
        productId: 'fp-item',
      }),
    }).expect(403)

    // 3. Johnson: cannot see or use 恒伟实创 until admin grants it, and clearing to [] blocks everyone except admin
    const johnsonAgent = request.agent(app)
    await johnsonAgent.post('/api/auth/login').send({ username: johnson.username, password: initialPasswordFor(johnson.username) }).expect(200)
    const johnsonBootBefore = await johnsonAgent.get('/api/bootstrap').expect(200)
    expect(johnsonBootBefore.body.masterData.serviceCompanies.map((c: { id: string }) => c.id)).toEqual(['fe-guanghui'])
    await johnsonAgent.post('/api/document/resolve').send({
      draft: buildExportDraft({
        customerId: 'fe-other',
        serviceCompanyId: 'fe-hengwei',
        pickupServiceCompanyId: 'fe-hengwei',
        deliveryServiceCompanyId: 'fe-hengwei',
        productId: 'fp-item',
      }),
    }).expect(403)

    // Admin clears 恒伟实创 visibility to [] (explicitly hidden from all ordinary users)
    await adminAgent.put('/api/master-data-visibility/serviceCompanies/fe-hengwei').send({ userIds: [] }).expect(200)
    const jessieBootAfterClear = await jessieAgent.get('/api/bootstrap').expect(200)
    expect(jessieBootAfterClear.body.masterData.serviceCompanies.map((c: { id: string }) => c.id)).not.toContain('fe-hengwei')
    await jessieAgent.post('/api/document/resolve').send({
      draft: buildExportDraft({
        customerId: 'fe-jiagui',
        serviceCompanyId: 'fe-hengwei',
        pickupServiceCompanyId: 'fe-hengwei',
        deliveryServiceCompanyId: 'fe-hengwei',
        productId: 'fp-item',
      }),
    }).expect(403)

    // 4. Archiving a service company in Core PG removes it from active bootstrap immediately
    coreRecords.find((r) => r.id === 'fe-guanghui')!.availability = 'archived'
    const jessieBootAfterArchive = await jessieAgent.get('/api/bootstrap').expect(200)
    expect(jessieBootAfterArchive.body.masterData.serviceCompanies.map((c: { id: string }) => c.id)).not.toContain('fe-guanghui')
  })

  it('never falls back to local shadow tables when Core PG is empty or unavailable', async () => {
    // Seed local shadow tables with data that MUST NOT leak when Core PG is empty or errors
    repository.createRecord('customers', {
      name: '影子表残留客户',
      shortName: '影子客户',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    repository.createRecord('products', {
      officialName: '影子表残留产品',
      aliasName: '影子产品',
      specification: '10kg/箱',
      unit: '箱',
      requiresContract: false,
    })

    let shouldFail = false
    const corePool: CoreQueryable = {
      query: (async () => {
        if (shouldFail) {
          throw new Error('connection refused')
        }
        return { rows: [] }
      }) as CoreQueryable['query'],
    }

    const app = await createTestApp(repository, { corePool })
    const adminAgent = request.agent(app)
    await adminAgent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    // 1. Empty Core PG must return empty arrays, never local shadow rows
    const emptyBoot = await adminAgent.get('/api/bootstrap').expect(200)
    expect(emptyBoot.body.masterData.customers).toEqual([])
    expect(emptyBoot.body.masterData.products).toEqual([])
    expect(emptyBoot.body.masterData.serviceCompanies).toEqual([])
    expect(emptyBoot.body.masterData.warehouses).toEqual([])
    expect(emptyBoot.body.masterData.contracts).toEqual([])

    const emptyPrefs = await adminAgent.get('/api/master-data-preferences').expect(200)
    expect(emptyPrefs.body.options.customers).toEqual([])
    expect(emptyPrefs.body.options.products).toEqual([])

    // 2. When Core PG fails, /api/bootstrap must fail with 503 instead of serving stale local shadow rows
    shouldFail = true
    const failedBoot = await adminAgent.get('/api/bootstrap').expect(503)
    expect(failedBoot.body.message ?? failedBoot.body.error).toMatch(/Folio|核心资料库/)
  })

  it('keeps upstream purchase contracts visible to restricted users even without customer_group_id while filtering unauthorized sale contracts', async () => {
    const allowedCust = repository.createRecord('customers', {
      name: '上海佳规供应链管理有限公司',
      shortName: '佳规',
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
    repository.archiveLegacyFolioAlias('customers', allowedCust.id, 'fe-jiagui')

    const restrictedUser = repository.createUser({
      username: 'user-purchase-check',
      name: '制单专员',
      role: 'user',
      customerIds: [allowedCust.id],
    })

    const coreRecords = [
      { id: 'fg-xsy', kind: 'groups', code: 'FG-000004', version: 1, availability: 'available', fields: { 集团名称: '星双耀集团', 往来角色: ['供应商'] } },
      { id: 'fe-jiagui', kind: 'entities', code: 'FE-000005', version: 1, availability: 'available', fields: { 全名: '上海佳规供应链管理有限公司', 简称: '佳规', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'fe-other-cust', kind: 'entities', code: 'FE-000006', version: 1, availability: 'available', fields: { 全名: '其他未授权客户', 简称: '其他客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'fe-xsy', kind: 'entities', code: 'FE-000008', version: 1, availability: 'available', fields: { 全名: '星双耀食品供应链有限公司', 简称: '星双耀', 主体用途: ['往来主体'], 往来角色: ['供应商'], 所属集团: ['fg-xsy'], 资料状态: '正常' } },
    ]
    const coreContracts = [
      {
        id: 'fc-purchase-no-group',
        code: 'FC-000015',
        title: '采购合同2026112003',
        original_contract_number: '2026112003',
        contract_kind: 'purchase',
        customer_group_id: null,
        signed_date: '2026-11-20',
        created_at: '2026-11-27T07:21:41Z',
        counterparty_entity_id: 'fe-xsy',
      },
      {
        id: 'fc-purchase-supplier-group',
        code: 'FC-000016',
        title: '采购合同2026112004',
        original_contract_number: '2026112004',
        contract_kind: 'purchase',
        customer_group_id: 'fg-xsy',
        signed_date: '2026-11-20',
        created_at: '2026-11-27T07:22:00Z',
        counterparty_entity_id: 'fe-xsy',
      },
      {
        id: 'fc-sale-unauthorized',
        code: 'FC-000017',
        title: '未授权销售合同',
        original_contract_number: 'SALE-OTHER-01',
        contract_kind: 'sale',
        customer_group_id: null,
        signed_date: '2026-11-20',
        created_at: '2026-11-27T07:23:00Z',
        counterparty_entity_id: 'fe-other-cust',
      },
    ]

    const corePool: CoreQueryable = {
      query: (async (sql: string) => {
        if (sql.includes('from folio.contracts')) return { rows: coreContracts }
        return { rows: coreRecords }
      }) as CoreQueryable['query'],
    }

    const app = await createTestApp(repository, { corePool })
    const userAgent = request.agent(app)
    await userAgent.post('/api/auth/login').send({ username: restrictedUser.username, password: initialPasswordFor(restrictedUser.username) }).expect(200)
    const boot = await userAgent.get('/api/bootstrap').expect(200)

    const numbers = boot.body.masterData.contracts.map((c: { contractNumber: string }) => c.contractNumber)
    expect(numbers).toEqual(expect.arrayContaining(['2026112003', '2026112004']))
    expect(numbers).not.toContain('SALE-OTHER-01')
  })
})
