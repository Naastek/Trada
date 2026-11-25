import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { adoptCoreFolioRecord, listCoreFolioCatalog, resetCoreFolioTableCache } from './coreFolioCatalog.js'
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
