// @vitest-environment node
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../createApp.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { TEST_ONLY_PASSWORDS } from '../../../tests/fixtures/testCredentials.js'
import { installCurrentFeishuInventorySource } from '../../../tests/fixtures/feishuInventorySource.js'
import { upsertInventory } from './inventoryService.js'
import {
  adoptMatrixFolioWarehouse,
  adoptXsyFolioWarehouse,
  listMatrixFolioWarehouses,
  listXsyFolioWarehouses,
  resetCoreFolioTableCache,
} from '../masterData/coreFolioCatalog.js'
import type { Queryable } from '../../shared/types.js'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

function isoWeekFromDate(date: Date): { year: number; week: number; key: string; availableDate: string } {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7)
  const year = utc.getUTCFullYear()
  const sunday = new Date(utc)
  sunday.setUTCDate(utc.getUTCDate() + 3)
  return {
    year,
    week,
    key: `${year}-W${String(week).padStart(2, '0')}`,
    availableDate: sunday.toISOString().slice(0, 10),
  }
}

function shiftDays(days: number): Date {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + days)
  return d
}

describe('inventory & transit web matrix backend', () => {
  beforeEach(() => {
    resetCoreFolioTableCache()
  })

  it('reads existing feishu_sheets snapshots losslessly and saves web_matrix edits per product without losing other products', async () => {
    const pool = await createTestPool(true)
    const { snapshotId } = await installCurrentFeishuInventorySource(pool, { snapshotDate: '2026-11-17' })
    await pool.query(
      `update shipment_schedule_snapshots
       set sheet_sources = $2::jsonb
       where id = $1`,
      [
        snapshotId,
        JSON.stringify([
          { sheetName: '黄维艺', productId: 'SKU-001', inventoryDate: '2026-11-17', transitDate: '2026-11-17', scheduleYear: 2026 },
          { sheetName: '紫维艺', productId: 'SKU-002', inventoryDate: '2026-11-17', transitDate: '2026-11-17', scheduleYear: 2026 },
        ]),
      ],
    )
    // Seed existing stock & transit for both SKU-001 and SKU-002
    await upsertInventory(pool, 'USER-ADMIN', {
      warehouseId: 'WH-007', productId: 'SKU-001', onHandQtyTon: 310, balanceDate: '2026-11-17',
      updateSource: 'feishu_sheets', sourceSnapshotId: snapshotId,
    })
    await upsertInventory(pool, 'USER-ADMIN', {
      warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 1800, balanceDate: '2026-11-17',
      updateSource: 'feishu_sheets', sourceSnapshotId: snapshotId,
    })
    await upsertInventory(pool, 'USER-ADMIN', {
      warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 730, balanceDate: '2026-11-17',
      updateSource: 'feishu_sheets', sourceSnapshotId: snapshotId,
    })
    const pastWeek = isoWeekFromDate(shiftDays(-14))
    const activeWeek = isoWeekFromDate(shiftDays(7))
    await pool.query(
      `insert into shipment_schedule_lines
        (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, delay_days, sheet_name, row_number, column_name)
       values
        ('LINE-PAST', $1, 'SKU-001', 'WH-007', 999, $2, $3, $4, 0, '黄维艺', 3, 'C'),
        ('LINE-1', $1, 'SKU-001', 'WH-007', 102, $5, $6, $7, 2, '黄维艺', 3, 'D'),
        ('LINE-2', $1, 'SKU-002', 'WH-001', 121, $5, $6, $7, 3, '紫维艺', 6, 'D')`,
      [snapshotId, pastWeek.year, pastWeek.week, pastWeek.availableDate, activeWeek.year, activeWeek.week, activeWeek.availableDate],
    )

    const app = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      runtimeEnvironment: 'test',
    }))
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    // 1. Lossless read of existing Feishu snapshot: hides past week, keeps current/upcoming week with 12 default weeks
    const initial = await admin.get('/api/inventory-matrix').expect(200)
    expect(initial.body.snapshot.id).toBe(snapshotId)
    const sku1Before = initial.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    const sku2Before = initial.body.products.find((p: { productId: string }) => p.productId === 'SKU-002')
    expect(sku1Before.weeks.length).toBeGreaterThanOrEqual(12)
    expect(sku1Before.weeks.some((w: { key: string }) => w.key === pastWeek.key)).toBe(false)
    expect(sku1Before.rows.map((r: { warehouseId: string }) => r.warehouseId)).toEqual(['WH-007', 'WH-001'])
    expect(sku1Before.rows[0].onHandQtyTon).toBe('310.000')
    expect(sku1Before.rows[0].transitByWeek[pastWeek.key]).toBeUndefined()
    expect(sku1Before.rows[0].transitByWeek[activeWeek.key]).toBe('102.000')
    expect(sku1Before.rows[0].delayByWeek[activeWeek.key].delayDays).toBe(2)
    expect(sku2Before.rows[0].onHandQtyTon).toBe('730.000')

    // 2. Save SKU-001 with reordered rows (WH-001 before WH-007, plus WH-002) and cross-year weeks (2026-W52, W53, 2027-W01)
    const saveRes = await admin
      .put('/api/inventory-matrix/products/SKU-001')
      .send({
        expectedSnapshotId: snapshotId,
        warehouseIds: ['WH-001', 'WH-007', 'WH-002'],
        inventoryDate: '2026-11-24',
        inventoryByWarehouse: { 'WH-001': '2000', 'WH-007': '350', 'WH-002': '0' },
        transitDate: '2026-11-24',
        weeks: [
          { year: 2026, week: 52 },
          { year: 2026, week: 53 },
          { year: 2027, week: 1 },
        ],
        transitCells: [
          { warehouseId: 'WH-001', year: 2026, week: 52, quantityTon: '500' },
          { warehouseId: 'WH-007', year: 2027, week: 1, quantityTon: '240.5' },
        ],
      })
      .expect(200)

    expect(saveRes.body.snapshotId).not.toBe(snapshotId)
    expect(saveRes.body.calculation?.calculationRunId).toBeTruthy()

    // 3. Re-read matrix: SKU-001 has new order, values, cross-year weeks; SKU-002 is 100% preserved including delay_days = 3!
    const after = await admin.get('/api/inventory-matrix').expect(200)
    const sku1After = after.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    const sku2After = after.body.products.find((p: { productId: string }) => p.productId === 'SKU-002')
    expect(sku1After.rows.map((r: { warehouseId: string }) => r.warehouseId)).toEqual(['WH-001', 'WH-007', 'WH-002'])
    expect(sku1After.rows[0].onHandQtyTon).toBe('2000.000')
    expect(sku1After.rows[1].transitByWeek['2027-W01']).toBe('240.500')
    expect(sku1After.inventoryDate).toBe('2026-11-24')
    expect(sku1After.transitDate).toBe('2026-11-24')

    expect(sku2After.rows.map((r: { warehouseId: string }) => r.warehouseId)).toEqual(['WH-001'])
    expect(sku2After.rows[0].onHandQtyTon).toBe('730.000')
    expect(sku2After.rows[0].transitByWeek[activeWeek.key]).toBe('121.000')
    expect(sku2After.rows[0].delayByWeek[activeWeek.key].delayDays).toBe(3)
    expect(sku2After.inventoryDate).toBe('2026-11-17')

    // 3a. Removing a warehouse from SKU-001 and saving persists independently without pulling it back or affecting SKU-002
    const removeRes = await admin
      .put('/api/inventory-matrix/products/SKU-001')
      .send({
        expectedSnapshotId: after.body.snapshot.id,
        warehouseGroupId: '__all__',
        warehouseIds: ['WH-001'],
        inventoryDate: '2026-11-24',
        inventoryByWarehouse: { 'WH-001': '2000' },
        transitDate: '2026-11-24',
        weeks: [{ year: 2026, week: 52 }],
        transitCells: [{ warehouseId: 'WH-001', year: 2026, week: 52, quantityTon: '500' }],
      })
      .expect(200)
    expect(removeRes.body.warehouseCount).toBe(1)

    const afterRemove = await admin.get('/api/inventory-matrix').expect(200)
    const sku1Removed = afterRemove.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    const sku2Still = afterRemove.body.products.find((p: { productId: string }) => p.productId === 'SKU-002')
    expect(sku1Removed.rows.map((r: { warehouseId: string }) => r.warehouseId)).toEqual(['WH-001'])
    expect(sku1Removed.warehouseGroupId).toBe('__all__')
    expect(sku2Still.rows.map((r: { warehouseId: string }) => r.warehouseId)).toEqual(['WH-001'])
    expect(sku2Still.warehouseGroupId).not.toBe('__all__')

    // 3b. Planning products setting filters and orders matrix & /api/products site-wide
    await admin
      .put('/api/planning-products')
      .send({ productIds: ['SKU-002', 'SKU-001'] })
      .expect(200)
    const reorderedMatrix = await admin.get('/api/inventory-matrix').expect(200)
    expect(reorderedMatrix.body.products.map((p: { productId: string }) => p.productId)).toEqual(['SKU-002', 'SKU-001'])

    const productsRes = await admin.get('/api/products').expect(200)
    const sku2Meta = productsRes.body.rows.find((p: { id: string }) => p.id === 'SKU-002')
    const sku1Meta = productsRes.body.rows.find((p: { id: string }) => p.id === 'SKU-001')
    expect(sku2Meta.planning_enabled).toBe(true)
    expect(sku2Meta.planning_sort_order).toBe(0)
    expect(sku1Meta.planning_enabled).toBe(true)
    expect(sku1Meta.planning_sort_order).toBe(1)

    // 4. Optimistic concurrency rejects stale expectedSnapshotId with 409
    await admin
      .put('/api/inventory-matrix/products/SKU-001')
      .send({
        expectedSnapshotId: snapshotId,
        warehouseIds: ['WH-001'],
        inventoryDate: '2026-11-24',
        inventoryByWarehouse: { 'WH-001': '100' },
      })
      .expect(409)

    // 5. Downstream /api/inventories & /api/shipments immediately reflect web_matrix data
    const invApi = await admin.get('/api/inventories').expect(200)
    expect(invApi.body.rows.some((r: { product_id: string; warehouse_id: string; on_hand_qty_ton: string }) =>
      r.product_id === 'SKU-001' && r.warehouse_id === 'WH-001' && Number(r.on_hand_qty_ton) === 2000)).toBe(true)
    const shipApi = await admin.get('/api/shipments').expect(200)
    expect(shipApi.body.rows.some((r: { product_id: string; schedule_year: number; schedule_week: number; quantity_ton: string }) =>
      r.product_id === 'SKU-001' && r.schedule_year === 2026 && r.schedule_week === 52 && r.quantity_ton === '500.000')).toBe(true)
  })

  it('enforces RBAC split between inventory-only, transit-only, and read-only roles', async () => {
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      runtimeEnvironment: 'test',
    }))
    const activeWeek = isoWeekFromDate(shiftDays(7))
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await admin.put('/api/inventory-matrix/products/SKU-001').send({
      warehouseIds: ['WH-001'],
      inventoryDate: '2026-11-24',
      inventoryByWarehouse: { 'WH-001': '500' },
      transitDate: '2026-11-24',
      weeks: [{ year: activeWeek.year, week: activeWeek.week }],
      transitCells: [{ warehouseId: 'WH-001', year: activeWeek.year, week: activeWeek.week, quantityTon: '120' }],
    }).expect(200)

    // AAstar (upstream_china): inventory write only
    const invClerk = await login(app, 'AAstar', TEST_ONLY_PASSWORDS.compatibleUser)
    const invGet = await invClerk.get('/api/inventory-matrix').expect(200)
    expect(invGet.body.permissions).toMatchObject({ canReadInventory: true, canWriteInventory: true, canReadShipments: false, canWriteShipments: false })
    await invClerk.put('/api/inventory-matrix/products/SKU-001').send({
      warehouseIds: ['WH-001'],
      transitDate: '2026-11-24',
      transitCells: [],
    }).expect(403)
    await invClerk.put('/api/inventory-matrix/products/SKU-001').send({
      warehouseIds: ['WH-001'],
      inventoryDate: '2026-11-25',
      inventoryByWarehouse: { 'WH-001': '620' },
    }).expect(200)

    // KPNSG (upstream_singapore): transit write only
    const shipClerk = await login(app, 'KPNSG', TEST_ONLY_PASSWORDS.compatibleUser)
    const shipGet = await shipClerk.get('/api/inventory-matrix').expect(200)
    expect(shipGet.body.permissions).toMatchObject({ canReadInventory: false, canWriteInventory: false, canReadShipments: true, canWriteShipments: true })
    await shipClerk.put('/api/inventory-matrix/products/SKU-001').send({
      warehouseIds: ['WH-001'],
      inventoryDate: '2026-11-25',
      inventoryByWarehouse: { 'WH-001': '10' },
    }).expect(403)

    // Verify AAstar's inventory update preserved KPNSG's transit line!
    const verify = await admin.get('/api/inventory-matrix').expect(200)
    const sku1 = verify.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    expect(sku1.rows[0].onHandQtyTon).toBe('620.000')
    expect(sku1.rows[0].transitByWeek[activeWeek.key]).toBe('120.000')

    // KA (johnson): read-only
    const ka = await login(app, 'johnson', TEST_ONLY_PASSWORDS.compatibleUser)
    await ka.get('/api/inventory-matrix').expect(200)
    await ka.put('/api/inventory-matrix/products/SKU-001').send({
      warehouseIds: ['WH-001'],
      inventoryDate: '2026-11-25',
      inventoryByWarehouse: { 'WH-001': '1' },
    }).expect(403)
  })

  it('strictly restricts Folio warehouse candidates and adoption to 星双耀港口大仓', async () => {
    const folioRows = [
      { id: 'grp-xsy', kind: 'groups', code: 'FG-000004', availability: 'available', fields: { 集团名称: '星双耀集团', 往来角色: ['供应商'], 资料状态: '使用中' } },
      { id: 'grp-cust', kind: 'groups', code: 'FG-000001', availability: 'available', fields: { 集团名称: '正新集团', 往来角色: ['客户'], 资料状态: '正常' } },
      { id: 'loc-sh', kind: 'locations', code: 'FL-000061', availability: 'available', fields: { 仓库名称: '上海仓', 所属集团: ['grp-xsy'], 所在地区: '上海', 资料状态: '使用中' } },
      { id: 'loc-nb', kind: 'locations', code: 'FL-000071', availability: 'available', fields: { 仓库名称: '浙江宁波仓', 所属集团: ['grp-xsy'], 所在地区: '浙江', 资料状态: '正常' } },
      { id: 'loc-cust-dc', kind: 'locations', code: 'FL-000001', availability: 'available', fields: { 仓库名称: '正新上海收货仓', 所属集团: ['grp-cust'], 所在地区: '上海', 资料状态: '正常' } },
      { id: 'loc-ungrouped', kind: 'locations', code: 'FL-000069', availability: 'available', fields: { 仓库名称: '河南工厂', 所属集团: [], 所在地区: '河南', 资料状态: '正常' } },
    ]
    const stokaWarehouses = [
      { id: 'WH-001', warehouse_code: '02-SH', warehouse_name: '上海仓', port_name: '上海', region: '未分区', warehouse_type: '星双耀港口大仓', status: 'active' },
    ]
    const insertedWarehouses: unknown[][] = []
    const pool = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase()
        if (normalized === 'select 1 from folio.records limit 0') return { rows: [], rowCount: 0 }
        if (normalized.startsWith('select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where id = $1')) {
          const match = stokaWarehouses.find((w) => w.id === params[0])
          return { rows: match ? [match] : [], rowCount: match ? 1 : 0 }
        }
        if (normalized.startsWith('select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where warehouse_name = $1')) {
          const match = stokaWarehouses.find((w) => w.warehouse_name === params[0] && w.warehouse_type === params[1])
          return { rows: match ? [match] : [], rowCount: match ? 1 : 0 }
        }
        if (normalized.startsWith('select id, warehouse_code, warehouse_name')) return { rows: stokaWarehouses, rowCount: stokaWarehouses.length }
        if (normalized.startsWith('select source_id, folio_record_id from folio_source_bindings')) return { rows: [], rowCount: 0 }
        if (normalized.startsWith('select source_id from folio_source_bindings')) return { rows: [], rowCount: 0 }
        if (normalized.startsWith("select id, kind, code, availability, fields from folio.records where kind in ('groups', 'locations')")) {
          return { rows: folioRows, rowCount: folioRows.length }
        }
        if (normalized.startsWith("select id, kind, code, availability, fields from folio.records where id = $1 and kind = 'locations'")) {
          const match = folioRows.find((r) => r.id === params[0] && r.kind === 'locations')
          return { rows: match ? [match] : [], rowCount: match ? 1 : 0 }
        }
        if (normalized.startsWith("select id, fields from folio.records where kind = 'groups' and id in")) {
          const matches = folioRows.filter((r) => r.kind === 'groups' && params.includes(r.id))
          return { rows: matches, rowCount: matches.length }
        }
        if (normalized.startsWith('insert into warehouses')) {
          insertedWarehouses.push(params)
          return { rows: [], rowCount: 1 }
        }
        return { rows: [], rowCount: 0 }
      }),
    } as unknown as Queryable

    const candidates = await listXsyFolioWarehouses(pool)
    expect(candidates.map((c) => c.name)).toEqual(['上海仓', '浙江宁波仓'])
    expect(candidates[0]).toMatchObject({ warehouseId: 'WH-001', folioRecordId: 'loc-sh', adopted: true })
    expect(candidates[1]).toMatchObject({ warehouseId: null, folioRecordId: 'loc-nb', adopted: false })

    // Rejects customer receiving location and ungrouped non-星双耀 location
    await expect(adoptXsyFolioWarehouse(pool, 'u-1', 'loc-cust-dc')).rejects.toThrow('仅星双耀港口大仓可添加到库存与船期')
    await expect(adoptXsyFolioWarehouse(pool, 'u-1', 'loc-ungrouped')).rejects.toThrow('仅星双耀港口大仓可添加到库存与船期')

    // Auto-adopts new 星双耀港口大仓
    const adopted = await adoptXsyFolioWarehouse(pool, 'u-1', 'loc-nb')
    expect(adopted).toMatchObject({
      warehouseId: 'loc-nb',
      folioRecordId: 'loc-nb',
      name: '浙江宁波仓',
      portName: '浙江宁波',
      adopted: true,
    })
    expect(insertedWarehouses).toHaveLength(1)

    // Generalized matrix warehouse catalog includes non-customer warehouses (including other suppliers/ungrouped) while strictly blocking customer receiving locations
    const matrixCatalog = await listMatrixFolioWarehouses(pool)
    expect(matrixCatalog.warehouses.map((c) => c.name)).toEqual(['上海仓', '浙江宁波仓', '河南工厂'])
    expect(matrixCatalog.warehouses.some((c) => c.name === '正新上海收货仓')).toBe(false)
    expect(matrixCatalog.xsyGroupId).toBe('grp-xsy')

    await expect(adoptMatrixFolioWarehouse(pool, 'u-1', 'loc-cust-dc')).rejects.toThrow('客户收货地点不能添加到库存与船期')
    const adoptedOther = await adoptMatrixFolioWarehouse(pool, 'u-1', 'loc-ungrouped')
    expect(adoptedOther).toMatchObject({
      warehouseId: 'loc-ungrouped',
      name: '河南工厂',
      isXsy: false,
      adopted: true,
    })
  })
})
