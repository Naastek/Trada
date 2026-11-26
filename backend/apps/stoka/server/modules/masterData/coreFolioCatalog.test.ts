import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import {
  adoptCoreFolioRecord,
  enrichCustomersWithCoreFolio,
  enrichProductsWithCoreFolio,
  enrichWarehousesWithCoreFolio,
  listCoreFolioCatalog,
  reconcileStokaFolioBindings,
  resetCoreFolioTableCache,
} from './coreFolioCatalog.js'
import { resolveFolioProductSpecOverlay } from './folioProduct.js'
import { createMasterDataRoutes } from './masterDataRoutes.js'

type FolioRow = {
  id: string
  kind: 'groups' | 'products' | 'locations'
  code: string | null
  availability: string
  fields: Record<string, unknown>
}

function createFakePool(options: {
  folioRecords: FolioRow[]
  existingCustomers?: string[]
  existingWarehouses?: string[]
  customerScopes?: Record<string, string[]>
}) {
  const insertedWarehouses: unknown[][] = []
  const insertedBindings: unknown[][] = []
  const queriedTables: string[] = []

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase()
    queriedTables.push(normalized)

    if (normalized === 'select 1 from folio.records limit 0') {
      return { rows: [], rowCount: 0 }
    }
    if (normalized.startsWith('select id, kind, code, availability, fields from folio.records where kind in')) {
      return { rows: options.folioRecords.filter((r) => r.availability === 'available'), rowCount: options.folioRecords.length }
    }
    if (normalized.startsWith('select id, kind, code, availability, fields from folio.records where id = $1 and kind = $2')) {
      const match = options.folioRecords.find((r) => r.id === params[0] && r.kind === params[1])
      return { rows: match ? [match] : [], rowCount: match ? 1 : 0 }
    }
    if (normalized.startsWith("select id, fields from folio.records where kind = 'groups' and id in")) {
      const matches = options.folioRecords.filter((r) => r.kind === 'groups' && params.includes(r.id))
      return { rows: matches, rowCount: matches.length }
    }
    if (normalized.startsWith('select customer_id from user_customer_scopes where user_id = $1')) {
      const ids = options.customerScopes?.[String(params[0])] ?? []
      return { rows: ids.map((customer_id) => ({ customer_id })), rowCount: ids.length }
    }
    if (normalized.startsWith('select permission_key, effect from user_permission_overrides')) {
      return { rows: [], rowCount: 0 }
    }
    if (normalized.startsWith('select id from warehouses where id = $1')) {
      const exists = options.existingWarehouses?.includes(String(params[0])) ?? false
      return { rows: exists ? [{ id: params[0] }] : [], rowCount: exists ? 1 : 0 }
    }
    if (normalized.startsWith('select id from customers where id = $1')) {
      const exists = options.existingCustomers?.includes(String(params[0])) ?? false
      return { rows: exists ? [{ id: params[0] }] : [], rowCount: exists ? 1 : 0 }
    }
    if (normalized.startsWith('insert into warehouses')) {
      insertedWarehouses.push(params)
      return { rows: [], rowCount: 1 }
    }
    if (normalized.startsWith('insert into folio_source_bindings')) {
      insertedBindings.push(params)
      return { rows: [], rowCount: 1 }
    }
    if (normalized.startsWith('insert into operation_logs')) {
      return { rows: [], rowCount: 1 }
    }
    if (normalized === 'begin' || normalized === 'commit' || normalized === 'rollback') {
      return { rows: [], rowCount: 0 }
    }
    return { rows: [], rowCount: 0 }
  })

  const pool = {
    query,
    connect: vi.fn(async () => ({
      query,
      release: vi.fn(),
    })),
  } as unknown as Queryable & { connect: () => Promise<unknown> }

  return { pool, insertedWarehouses, insertedBindings, queriedTables }
}

describe('coreFolioCatalog adoption and isolation guards', () => {
  beforeEach(() => {
    resetCoreFolioTableCache()
  })

  it('adopts a valid inventory warehouse with required Stoka attributes and records source binding', async () => {
    const { pool, insertedWarehouses, insertedBindings } = createFakePool({
      folioRecords: [
        { id: 'grp-xsy', kind: 'groups', code: 'FG-001', availability: 'available', fields: { 集团名称: '星双耀', 往来角色: ['供应商'], 资料状态: '正常' } },
        { id: 'loc-sh', kind: 'locations', code: 'FL-001', availability: 'available', fields: { 仓库名称: '上海大仓', 所属集团: ['grp-xsy'], 所在地区: '华东', 资料状态: '正常' } },
      ],
    })

    const created = await adoptCoreFolioRecord(pool, 'u-1', 'warehouses', 'loc-sh', {
      portName: '上海港',
      warehouseType: '星双耀港口大仓',
    })

    expect(created).toMatchObject({
      id: 'loc-sh',
      warehouseCode: 'FL-001',
      warehouseName: '上海大仓',
      portName: '上海港',
      warehouseType: '星双耀港口大仓',
    })
    expect(insertedWarehouses).toHaveLength(1)
    expect(insertedBindings).toHaveLength(1)
    expect(insertedBindings[0]).toEqual(['fsb-warehouses-loc-sh', 'warehouses', 'loc-sh', 'loc-sh', 'u-1'])
  })

  it('rejects customer receiving locations from warehouse catalog and adoption', async () => {
    const { pool, insertedWarehouses } = createFakePool({
      folioRecords: [
        { id: 'grp-cust', kind: 'groups', code: 'FG-002', availability: 'available', fields: { 集团名称: '塔斯汀', 往来角色: ['客户'], 资料状态: '正常' } },
        { id: 'loc-cust-dc', kind: 'locations', code: 'FL-002', availability: 'available', fields: { 仓库名称: '晋江收货仓', 所属集团: ['grp-cust'], 所在地区: '华南', 资料状态: '正常' } },
      ],
    })

    const catalog = await listCoreFolioCatalog(pool)
    expect(catalog.warehouses).toEqual([])

    await expect(
      adoptCoreFolioRecord(pool, 'u-1', 'warehouses', 'loc-cust-dc', {
        portName: '厦门港',
        warehouseType: '普通仓库',
      }),
    ).rejects.toThrow('客户收货地点不能接入为 Stoka 库存仓库')
    expect(insertedWarehouses).toHaveLength(0)
  })

  it('requires portName and warehouseType when adopting a new inventory warehouse', async () => {
    const { pool } = createFakePool({
      folioRecords: [
        { id: 'loc-sh', kind: 'locations', code: 'FL-001', availability: 'available', fields: { 仓库名称: '上海大仓', 所属集团: [], 所在地区: '华东', 资料状态: '正常' } },
      ],
    })

    await expect(adoptCoreFolioRecord(pool, 'u-1', 'warehouses', 'loc-sh', {})).rejects.toThrow('接入库存仓库前请填写港口')
    await expect(adoptCoreFolioRecord(pool, 'u-1', 'warehouses', 'loc-sh', { portName: '上海港' })).rejects.toThrow('接入库存仓库前请填写仓库类型')
  })

  it('rejects pure supplier groups when adopting as Stoka customer', async () => {
    const { pool } = createFakePool({
      folioRecords: [
        { id: 'grp-sup', kind: 'groups', code: 'FG-003', availability: 'available', fields: { 集团名称: '上游供应商集团', 往来角色: ['供应商'], 资料状态: '正常' } },
      ],
    })

    await expect(adoptCoreFolioRecord(pool, 'u-1', 'customers', 'grp-sup')).rejects.toThrow('仅带有“客户”角色的往来集团可接入 Stoka')
  })

  it('blocks restricted customer-workbench users from adopting out-of-scope customers before reading customer rows', async () => {
    const { pool, queriedTables } = createFakePool({
      folioRecords: [
        { id: 'cust-secret', kind: 'groups', code: 'FG-009', availability: 'available', fields: { 集团名称: '机密客户', 往来角色: ['客户'], 资料状态: '正常' } },
      ],
      existingCustomers: ['cust-secret'],
      customerScopes: { 'u-scoped': ['cust-allowed'] },
    })

    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      req.pool = pool as unknown as typeof req.pool
      req.currentUser = {
        id: 'u-scoped',
        username: 'planner-scoped',
        displayName: '受限计划员',
        role: 'planner',
      } as typeof req.currentUser
      next()
    })
    app.use('/api', createMasterDataRoutes())
    app.use((error: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      void _next
      res.status(error.status ?? 500).json({ message: error.message })
    })

    const response = await request(app)
      .post('/api/folio-catalog/customers/adopt')
      .send({ recordId: 'cust-secret' })

    expect(response.status).toBe(403)
    expect(queriedTables.some((sql) => sql.includes('from customers'))).toBe(false)
    expect(queriedTables.some((sql) => sql.includes('from folio.records'))).toBe(false)
  })
})

describe('reconcileStokaFolioBindings & live product spec passthrough', () => {
  type LocalCustomer = { id: string; customer_name: string }
  type LocalProduct = {
    id: string
    product_name: string
    specification: string
    package_unit: string
    package_quantity: string | null
    measure_unit: string
    box_weight_kg: string | null
    box_conversion_rate: string | null
    storage_state?: string
  }
  type LocalWarehouse = { id: string; warehouse_name: string; warehouse_type: string; region?: string }
  type BindingRow = { id: string; source_table: string; source_id: string; folio_record_id: string }

  function createStatefulPool(state: {
    folioRecords: FolioRow[]
    customers: LocalCustomer[]
    products: LocalProduct[]
    warehouses: LocalWarehouse[]
    bindings: BindingRow[]
  }) {
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase()
      if (normalized === 'select 1 from folio.records limit 0') {
        return { rows: [], rowCount: 0 }
      }
      if (normalized.startsWith("delete from folio_source_bindings b where b.source_table = 'customers'")) {
        const before = state.bindings.length
        state.bindings = state.bindings.filter((b) =>
          b.source_table !== 'customers' ||
          (state.customers.some((c) => c.id === b.source_id) && state.folioRecords.some((f) => f.id === b.folio_record_id && f.kind === 'groups')),
        )
        return { rows: [], rowCount: before - state.bindings.length }
      }
      if (normalized.startsWith("delete from folio_source_bindings b where b.source_table = 'products'")) {
        const before = state.bindings.length
        state.bindings = state.bindings.filter((b) =>
          b.source_table !== 'products' ||
          (state.products.some((p) => p.id === b.source_id) && state.folioRecords.some((f) => f.id === b.folio_record_id && f.kind === 'products')),
        )
        return { rows: [], rowCount: before - state.bindings.length }
      }
      if (normalized.startsWith("delete from folio_source_bindings b where b.source_table = 'warehouses'")) {
        const before = state.bindings.length
        state.bindings = state.bindings.filter((b) =>
          b.source_table !== 'warehouses' ||
          (state.warehouses.some((w) => w.id === b.source_id) && state.folioRecords.some((f) => f.id === b.folio_record_id && f.kind === 'locations')),
        )
        return { rows: [], rowCount: before - state.bindings.length }
      }
      if (normalized.startsWith('delete from folio_source_bindings where source_table = $1 and folio_record_id = $2')) {
        const [sourceTable, folioId, sourceId] = params as [string, string, string]
        const before = state.bindings.length
        state.bindings = state.bindings.filter((b) => {
          if (b.source_table !== sourceTable || b.folio_record_id !== folioId || b.source_id === sourceId) return true
          if (sourceTable === 'customers') return state.customers.some((c) => c.id === b.source_id)
          if (sourceTable === 'warehouses') return state.warehouses.some((w) => w.id === b.source_id)
          return state.products.some((p) => p.id === b.source_id)
        })
        return { rows: [], rowCount: before - state.bindings.length }
      }
      if (normalized.startsWith('insert into folio_source_bindings')) {
        const [id, sourceTable, sourceId, folioRecordId] = params as [string, string, string, string]
        const conflict = state.bindings.some(
          (b) =>
            (b.source_table === sourceTable && b.source_id === sourceId) ||
            (b.source_table === sourceTable && b.folio_record_id === folioRecordId),
        )
        if (!conflict) {
          state.bindings.push({ id, source_table: sourceTable, source_id: sourceId, folio_record_id: folioRecordId })
          return { rows: [], rowCount: 1 }
        }
        return { rows: [], rowCount: 0 }
      }
      if (normalized.startsWith("select source_table, source_id, folio_record_id from folio_source_bindings")) {
        return { rows: [...state.bindings], rowCount: state.bindings.length }
      }
      if (normalized.startsWith('select source_id, folio_record_id from folio_source_bindings')) {
        const [sourceTable, ...sourceIds] = params as [string, ...string[]]
        const rows = state.bindings.filter((b) => b.source_table === sourceTable && sourceIds.includes(b.source_id))
        return { rows, rowCount: rows.length }
      }
      if (normalized.startsWith('select id, customer_name from customers')) {
        return { rows: [...state.customers], rowCount: state.customers.length }
      }
      if (normalized.startsWith('select id, product_name from products')) {
        return { rows: [...state.products], rowCount: state.products.length }
      }
      if (normalized.startsWith('select id, warehouse_name, warehouse_type from warehouses')) {
        return { rows: [...state.warehouses], rowCount: state.warehouses.length }
      }
      if (normalized.startsWith('select id, kind, availability, fields from folio.records')) {
        return { rows: [...state.folioRecords], rowCount: state.folioRecords.length }
      }
      if (normalized.startsWith('select id, kind, code, availability, fields from folio.records where id in')) {
        const rows = state.folioRecords.filter((r) => params.includes(r.id))
        return { rows, rowCount: rows.length }
      }
      return { rows: [], rowCount: 0 }
    })
    return { query } as unknown as Queryable
  }

  beforeEach(() => {
    resetCoreFolioTableCache()
  })

  it('cleans dangling bindings, backfills active customers/warehouses/products without importing customer locations, and survives Folio renames', async () => {
    const state = {
      folioRecords: [
        { id: 'fg-tst', kind: 'groups' as const, code: 'FG-000002', availability: 'available', fields: { 集团名称: '塔斯汀', 往来角色: ['客户'], 资料状态: '正常' } },
        { id: 'fg-xsy', kind: 'groups' as const, code: 'FG-000004', availability: 'available', fields: { 集团名称: '星双耀集团', 往来角色: ['供应商'], 资料状态: '使用中' } },
        { id: 'fl-sh', kind: 'locations' as const, code: 'FL-000061', availability: 'available', fields: { 仓库名称: '上海仓', 所在地区: '华东', 所属集团: ['fg-xsy'], 资料状态: '使用中' } },
        { id: 'fl-cust-dc', kind: 'locations' as const, code: 'FL-000001', availability: 'available', fields: { 仓库名称: '上海仓', 所在地区: '华东', 所属集团: ['fg-tst'], 资料状态: '使用中' } },
        { id: 'fp-1', kind: 'products' as const, code: 'FP-000001', availability: 'available', fields: { 产品名称: '黄维艺起酥油', 产品全名: '黄维艺起酥油 16KG/箱', 规格名称: '16 kg/箱', 每包装净重: 16, 净重单位: 'kg', 包装单位: '箱', 资料状态: '正常' } },
        { id: 'fp-unused', kind: 'products' as const, code: 'FP-000002', availability: 'available', fields: { 产品名称: '1/4细薯', 规格名称: '12 kg', 每包装净重: 12, 净重单位: 'kg', 资料状态: '正常' } },
      ],
      customers: [{ id: 'CUST-001', customer_name: '塔斯汀' }],
      warehouses: [{ id: 'WH-001', warehouse_name: '上海仓', warehouse_type: '星双耀港口大仓', region: '未分区' }],
      products: [{
        id: 'SKU-001',
        product_name: '黄维艺起酥油',
        specification: '16kg/箱',
        package_unit: '箱',
        package_quantity: null,
        measure_unit: 'kg',
        box_weight_kg: '16.000',
        box_conversion_rate: '62.500',
      }],
      bindings: [
        // Dangling warehouse binding pointing to deleted local row
        { id: 'fsb-dangling-wh', source_table: 'warehouses', source_id: 'FOLIO-deleted-wh', folio_record_id: 'fl-cust-dc' },
        // Dangling product binding pointing to deleted local row
        { id: 'fsb-dangling-prod', source_table: 'products', source_id: 'FOLIO-deleted-prod', folio_record_id: 'fp-unused' },
      ],
    }

    const pool = createStatefulPool(state)
    const first = await reconcileStokaFolioBindings(pool)

    expect(first.skipped).toBe(false)
    expect(first.removedDangling).toEqual({ customers: 0, products: 1, warehouses: 1 })
    expect(first.createdBindings).toEqual({ customers: 1, products: 1, warehouses: 1 })
    expect(state.bindings).toEqual([
      { id: 'fsb-customers-CUST-001', source_table: 'customers', source_id: 'CUST-001', folio_record_id: 'fg-tst' },
      { id: 'fsb-warehouses-WH-001', source_table: 'warehouses', source_id: 'WH-001', folio_record_id: 'fl-sh' },
      { id: 'fsb-products-SKU-001', source_table: 'products', source_id: 'SKU-001', folio_record_id: 'fp-1' },
    ])

    // Second run is strictly idempotent
    const second = await reconcileStokaFolioBindings(pool)
    expect(second.removedDangling).toEqual({ customers: 0, products: 0, warehouses: 0 })
    expect(second.createdBindings).toEqual({ customers: 0, products: 0, warehouses: 0 })

    // Folio renames all three records and updates product spec/box weight -> Stoka stays linked and reflects live values
    state.folioRecords[0].fields['集团名称'] = '塔斯汀汉堡集团'
    state.folioRecords[2].fields['仓库名称'] = '上海外高桥仓'
    state.folioRecords[4].fields['产品名称'] = '黄维艺起酥油（升级版）'
    state.folioRecords[4].fields['每包装净重'] = 20
    state.folioRecords[4].fields['净重单位'] = 'kg'
    state.folioRecords[4].fields['包装单位'] = '桶'

    const [customers, warehouses, products] = await Promise.all([
      enrichCustomersWithCoreFolio(pool, state.customers),
      enrichWarehousesWithCoreFolio(pool, state.warehouses),
      enrichProductsWithCoreFolio(pool, state.products),
    ])

    expect(customers[0]).toMatchObject({
      id: 'CUST-001',
      customer_name: '塔斯汀汉堡集团',
      folio_record_id: 'fg-tst',
    })
    expect(warehouses[0]).toMatchObject({
      id: 'WH-001',
      warehouse_name: '上海外高桥仓',
      region: '华东',
      folio_record_id: 'fl-sh',
    })
    expect(products[0]).toMatchObject({
      id: 'SKU-001',
      product_name: '黄维艺起酥油（升级版）',
      specification: '20 kg/桶',
      package_unit: '桶',
      package_quantity: '20.000',
      measure_unit: 'kg',
      box_weight_kg: '20.000',
      box_conversion_rate: '50.000',
      folio_record_id: 'fp-1',
    })
  })

  it('preserves local box_weight_kg when Folio lacks valid weight and keeps pending product box_weight_kg null', async () => {
    const state = {
      folioRecords: [
        { id: 'fp-bulk', kind: 'products' as const, code: 'FP-000009', availability: 'available', fields: { 产品名称: '棕榈液油', 规格名称: '散装', 资料状态: '正常' } },
        { id: 'fp-gram', kind: 'products' as const, code: 'FP-000010', availability: 'available', fields: { 产品名称: '测试小包装', 每包装净重: 500, 净重单位: 'g', 包装单位: '袋', 资料状态: '正常' } },
      ],
      customers: [],
      warehouses: [],
      products: [
        {
          id: 'SKU-BULK',
          product_name: '棕榈液油',
          specification: '16kg/箱',
          package_unit: '箱',
          package_quantity: '16.000',
          measure_unit: 'kg',
          box_weight_kg: '16.000',
          box_conversion_rate: '62.500',
          storage_state: 'ready',
        },
        {
          id: 'SKU-PEND',
          product_name: '测试小包装',
          specification: '500 g/袋',
          package_unit: '袋',
          package_quantity: '500.000',
          measure_unit: 'g',
          box_weight_kg: null,
          box_conversion_rate: null,
          storage_state: 'pending',
        },
      ],
      bindings: [
        { id: 'b1', source_table: 'products', source_id: 'SKU-BULK', folio_record_id: 'fp-bulk' },
        { id: 'b2', source_table: 'products', source_id: 'SKU-PEND', folio_record_id: 'fp-gram' },
      ],
    }

    const pool = createStatefulPool(state)
    const enriched = await enrichProductsWithCoreFolio(pool, state.products)

    expect(enriched[0]).toMatchObject({
      id: 'SKU-BULK',
      specification: '散装',
      box_weight_kg: '16.000',
      box_conversion_rate: '62.500',
    })
    expect(enriched[1]).toMatchObject({
      id: 'SKU-PEND',
      specification: '500 g/袋',
      box_weight_kg: null,
      box_conversion_rate: null,
    })

    // Direct unit check on resolveFolioProductSpecOverlay with gram conversion
    expect(resolveFolioProductSpecOverlay({ 每包装净重: '500', 净重单位: 'g', 包装单位: '袋' })).toEqual({
      measure_unit: 'g',
      package_quantity: '500.000',
      package_unit: '袋',
      box_weight_kg: '0.500',
      box_conversion_rate: '2000.000',
      specification: '500 g/袋',
    })
  })
})
