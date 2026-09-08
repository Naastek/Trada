import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql'
import { insertCurrentWeeklyShipmentFixture } from '../../../tests/fixtures/weeklyShipments'
import { currentSourceFingerprint, PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from './inspectionService'

const FEISHU_INVENTORY_SOURCE_URL = 'https://fixture.feishu.cn/sheets/inventory'
const FEISHU_INVENTORY_SNAPSHOT_ID = 'SCHEDULE-SNAPSHOT-1'
const FEISHU_BITABLE_APP_TOKEN = 'fixture-bitable-app'
const FEISHU_PLAN_TABLE_ID = 'fixture-plans'
const FEISHU_ORDER_TABLE_ID = 'fixture-orders'
const FEISHU_PLAN_SOURCE = feishuBitableSourceKey(
  FEISHU_BITABLE_APP_TOKEN, FEISHU_PLAN_TABLE_ID, parseFieldMapping(null).plans,
)!
const FEISHU_ORDER_SOURCE = feishuBitableSourceKey(
  FEISHU_BITABLE_APP_TOKEN, FEISHU_ORDER_TABLE_ID, parseFieldMapping(null).orders,
)!

async function createTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported test date format')
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
  // pg-mem does not keep these partial indexes in sync after fixture inserts,
  // so queries using `feishu_record_id is not null` would incorrectly return
  // no rows. PostgreSQL maintains the indexes normally.
  db.public.none('drop index idx_customer_plans_feishu_record_id; drop index idx_actual_pickups_feishu_record_id;')
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()

  await pool.query(
    `insert into users (id, username, display_name, role, password_hash)
     values ('USER-ADMIN', 'admin', '管理员', 'admin', 'fixture')`,
  )
  await pool.query(
    `insert into inventory_import_templates
       (id, name, is_default, total_row_policy, sheet_product_mappings,
        warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings)
     values ('INV-IMPORT-TPL-AASTAR', 'fixture inventory template', true, 'ignore', '{}'::jsonb,
       'B', 'C', 3, 'ton', '{}'::jsonb)`,
  )

  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-1', 'C001', '塔斯汀')`,
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-2', 'C002', '正新鸡排')`,
  )
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ('PROD-1', 'P001', '起酥油', '油脂', '10kg/箱', 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-SH', 'SH001', '上海仓', '上海', '华东', '星双耀港口大仓', 'active')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ('PCB-1', 'PROD-1', 'CUST-1')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ('PCB-2', 'PROD-1', 'CUST-2')`,
  )
  await pool.query(
    `insert into feishu_bitable_settings
       (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
     values ('default', $1, $2, $3, '{}'::jsonb)`,
    [FEISHU_BITABLE_APP_TOKEN, FEISHU_PLAN_TABLE_ID, FEISHU_ORDER_TABLE_ID],
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, update_source, source_snapshot_id, status)
     values ('INV-1', 'WH-SH', 'PROD-1', 50, 50, 0, 0, 0,
       'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('ORDER-1', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-16', 60, 6000,
       'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-1')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('ORDER-HISTORY', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-10', 30, 3000,
       'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-HISTORY')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('ORDER-2', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-17', 30, 3000,
       'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-2')`,
  )
  await pool.query(
    `insert into shipments
       (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
        expected_warehouse_date, expected_available_date, status)
     values ('SHIP-1', 'SHIP-001', 'PROD-1', 80, '上海', 'WH-SH', '2026-06-18', '2026-06-18', 'planned')`,
  )
  await insertCurrentWeeklyShipmentFixture(pool, {
    snapshotId: FEISHU_INVENTORY_SNAPSHOT_ID,
    lineId: 'SCHEDULE-LINE-1',
    productId: 'PROD-1',
    warehouseId: 'WH-SH',
    quantityTon: 80,
    scheduleYear: 2026,
    scheduleWeek: 25,
    availableDate: '2026-06-21',
    snapshotDate: '2026-06-12',
  })
  await pool.query(
    `update shipment_schedule_snapshots
     set source_document = $2::jsonb
     where id = $1`,
    [FEISHU_INVENTORY_SNAPSHOT_ID, JSON.stringify({
      kind: 'feishu_sheets',
      sourceUrl: FEISHU_INVENTORY_SOURCE_URL,
      revision: 1,
    })],
  )
  await pool.query(
    `insert into feishu_inventory_settings
       (id, source_url, revision, last_snapshot_id)
     values ('default', $1, 'fixture-revision', $2)`,
    [FEISHU_INVENTORY_SOURCE_URL, FEISHU_INVENTORY_SNAPSHOT_ID],
  )
  await pool.query(
    `insert into inventory_snapshots
       (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton,
        balance_date, snapshot_at, source, source_snapshot_id)
     values ('SNAP-PAST', 'WH-SH', 'PROD-1', 120, 10, 0, 0,
       '2026-06-10', '2026-06-10T08:00:00Z', 'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}')`,
  )
  expect(await loadCurrentFeishuSourceKeys(pool)).toEqual({
    plans: FEISHU_PLAN_SOURCE,
    orders: FEISHU_ORDER_SOURCE,
  })
  await pool.query(
    "insert into calculation_runs (id, created_at, summary_json) values ('RUN-1', '2026-06-12T00:00:00Z', $1)",
    [JSON.stringify({
      planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
      sourceFingerprint: await currentSourceFingerprint(pool),
      runDate: '2026-06-12',
    })],
  )

  return pool
}

async function addSkuTrendContributorRows(pool: Awaited<ReturnType<typeof createTestPool>>) {
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('ORDER-CUST-2', 'CUST-2', 'WH-SH', 'PROD-1', '2026-06-17', 70, 7000,
       'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-CUST-2')`,
  )
  await pool.query(
    `update shipment_schedule_lines
     set quantity_ton = 100
     where id = 'SCHEDULE-LINE-1'`,
  )
}

async function addSecondWarehouseInventory(pool: Awaited<ReturnType<typeof createTestPool>>) {
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-NB', 'NB001', '宁波仓', '宁波', '华东', '星双耀港口大仓', 'active')`,
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, update_source, source_snapshot_id, status)
     values ('INV-2', 'WH-NB', 'PROD-1', 40, 40, 0, 0, 0,
       'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
  )
}

async function publishFixturePlanAmplification(
  pool: Awaited<ReturnType<typeof createTestPool>>,
  planId: string,
  amplificationPct: number,
) {
  await pool.query(
    `insert into plan_amplification_publications
       (id, version, revision, published_by, publisher_name, source_key, settings_json)
     values (1, 1, 'fixture-publication', 'USER-ADMIN', '管理员', $1, $2::jsonb)
     on conflict (id) do update set
       version = plan_amplification_publications.version + 1,
       revision = excluded.revision,
       source_key = excluded.source_key,
       settings_json = excluded.settings_json`,
    [FEISHU_PLAN_SOURCE, JSON.stringify({ [planId]: amplificationPct.toFixed(2) })],
  )
}

async function insertEmptyCurrentTransitSnapshot(
  pool: Awaited<ReturnType<typeof createTestPool>>,
  id: string,
) {
  await pool.query(
    `insert into shipment_schedule_snapshots
       (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
        file_sha256, source_document, is_current, confirmed_by)
     values ($1, '2026-06-17', 2026, 'INV-IMPORT-TPL-AASTAR', 'fixture inventory template',
       '{}'::jsonb, $2, $3::jsonb, true, 'USER-ADMIN')`,
    [id, `fixture-${id}`, JSON.stringify({ kind: 'feishu_sheets', sourceUrl: FEISHU_INVENTORY_SOURCE_URL, revision: 2 })],
  )
  await pool.query("update feishu_inventory_settings set last_snapshot_id = $1 where id = 'default'", [id])
  await pool.query("update inventories set source_snapshot_id = $1 where update_source = 'feishu_sheets'", [id])
}

async function addUrgencySortRows(pool: Awaited<ReturnType<typeof createTestPool>>) {
  await pool.query('delete from actual_pickups')
  await pool.query('delete from shipment_schedule_lines')
  await pool.query('delete from inventories')
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values
       ('URG-A', 'URG-A', '紧急排序 A 仓', '上海', '华东', '港口大仓', 'active'),
       ('URG-B', 'URG-B', '紧急排序 B 仓', '宁波', '华东', '港口大仓', 'active')`,
  )

  const products = [
    { id: 'URG-A-MISSING', code: 'URG-A-MISSING', name: '丙同仓已覆盖 SKU', warehouseId: 'URG-A', qty: 50, balanceDate: '2026-06-14' },
    { id: 'URG-A-COVERED', code: 'URG-A-COVERED', name: '丁同仓已覆盖 SKU', warehouseId: 'URG-A', qty: 50, balanceDate: '2026-06-14' },
    ...Array.from({ length: 301 }, (_, index) => ({
      id: `URG-B-${String(index).padStart(3, '0')}`,
      code: `URG-B-${String(index).padStart(3, '0')}`,
      name: `000${String(index).padStart(3, '0')}其他仓已覆盖 SKU`,
      warehouseId: 'URG-B',
      qty: 50,
      balanceDate: '2026-06-14',
    })),
  ]
  const productValues = products.flatMap((product) => [
    product.id, product.code, product.name, '排序测试', '10kg/箱', 0.01, 'active',
  ])
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ${products.map((_, index) => {
       const start = index * 7
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, $${start + 6}, $${start + 7})`
     }).join(', ')}`,
    productValues,
  )
  const inventoryValues = products.flatMap((product) => [
    `INV-${product.id}`, product.warehouseId, product.id, product.qty, product.qty, product.balanceDate,
  ])
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, balance_date, update_source, source_snapshot_id, status)
     values ${products.map((_, index) => {
       const start = index * 6
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, 0, 0, 0,
         $${start + 6}, 'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`
     }).join(', ')}`,
    inventoryValues,
  )
  await pool.query("insert into product_customer_bindings (id, product_id, customer_id) values ('PCB-URG-A-MISSING', 'URG-A-MISSING', 'CUST-1')")
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ('ORDER-URG-A-MISSING', 'CUST-1', 'URG-A', 'URG-A-MISSING', '2026-06-15', 60, 6000,
       'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-URG-A-MISSING')`,
  )
}

async function addUrgencyVectorRows(pool: Awaited<ReturnType<typeof createTestPool>>) {
  await pool.query('delete from actual_pickups')
  await pool.query('delete from shipment_schedule_lines')
  await pool.query('delete from inventories')
  const definitions = [
    ['URG-V-M', '缺货优先', '2026-06-14'],
    ['URG-V-C', '临界优先', '2026-06-14'],
    ['URG-V-R', '风险优先', '2026-06-14'],
    ['URG-V-W', '预警优先', '2026-06-14'],
    ['URG-V-P', '待确认 SKU', null],
    ['URG-V-P-COVERED', '待确认仓已覆盖 SKU', '2026-06-14'],
    ['URG-V-COVERED', '已覆盖仓 SKU', '2026-06-14'],
  ] as const
  const warehouseIds = ['URG-V-M', 'URG-V-C', 'URG-V-R', 'URG-V-W', 'URG-V-P', 'URG-V-COVERED']
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ${warehouseIds.map((id, index) =>
       `('${id}', '${id}', '向量排序${index}', '上海', '华东', '港口大仓', 'active')`).join(', ')}`,
  )
  const products = definitions.map(([id, name, balanceDate]) => ({
    id,
    name,
    balanceDate,
    warehouseId: id === 'URG-V-P-COVERED' ? 'URG-V-P' : id,
  }))
  const productValues = products.flatMap((product) => [
    product.id, product.id, product.name, '向量排序', '10kg/箱', 0.01, 'active',
  ])
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ${products.map((_, index) => {
       const start = index * 7
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, $${start + 6}, $${start + 7})`
     }).join(', ')}`,
    productValues,
  )
  const inventoryValues = products.flatMap((product) => [
    `INV-${product.id}`, product.warehouseId, product.id, 50, 50, product.balanceDate,
  ])
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, balance_date, update_source, source_snapshot_id, status)
     values ${products.map((_, index) => {
       const start = index * 6
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, 0, 0, 0,
         $${start + 6}, 'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`
     }).join(', ')}`,
    inventoryValues,
  )
  const orderedProducts = [
    ['URG-V-M', '2026-06-15'],
    ['URG-V-C', '2026-06-18'],
    ['URG-V-R', '2026-06-25'],
    ['URG-V-W', '2026-07-05'],
  ] as const
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ${orderedProducts.map(([productId]) => `('PCB-${productId}', '${productId}', 'CUST-1')`).join(', ')}`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
     values ${orderedProducts.map(([productId, date]) =>
       `('ORDER-${productId}', 'CUST-1', '${productId}', '${productId}', '${date}', 60, 6000,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-${productId}')`).join(', ')}`,
  )
}

describe('getFullMatrix', () => {
  it('orders warehouse and SKU urgency vectors from the earliest visible card', async () => {
    const pool = await createTestPool()
    try {
      await addUrgencyVectorRows(pool)
      const query = { from: '2026-06-15', to: '2026-07-05', grain: 'day', today: '2026-06-15' }
      const baseline = await getFullMatrix(pool, query)
      const baselineRows = new Map(baseline.rows.map((row) => [row.rowKey, row]))
      expect(baseline.transitSnapshotAvailable).toBe(true)
      expect(baselineRows.get('URG-V-M::URG-V-M')?.cells['2026-06-15']?.status).toBe('missing')
      expect(baselineRows.get('URG-V-C::URG-V-C')?.cells['2026-06-15']?.status).toBe('critical')
      expect(baselineRows.get('URG-V-R::URG-V-R')?.cells['2026-06-15']?.status).toBe('risk')
      expect(baselineRows.get('URG-V-W::URG-V-W')?.cells['2026-06-15']?.status).toBe('warning')
      expect(baselineRows.get('URG-V-P::URG-V-P')?.projectionAvailable).toBe(false)
      expect(baselineRows.get('URG-V-P::URG-V-P')?.cells['2026-06-15']).toMatchObject({
        status: 'none', projectedBalanceQtyTon: null,
      })
      expect(baselineRows.get('URG-V-COVERED::URG-V-COVERED')?.cells['2026-06-15']?.status).toBe('none')

      const urgency = await getFullMatrix(pool, { ...query, sort: 'urgency' })
      expect(urgency.rows.map((row) => row.rowKey)).toEqual([
        'URG-V-M::URG-V-M',
        'URG-V-C::URG-V-C',
        'URG-V-R::URG-V-R',
        'URG-V-W::URG-V-W',
        'URG-V-P::URG-V-P',
        'URG-V-P-COVERED::URG-V-P',
        'URG-V-COVERED::URG-V-COVERED',
      ])
    } finally {
      await pool.end()
    }
  })

  it('sorts complete warehouse blocks by visible urgency before the 300-row cap', async () => {
    const pool = await createTestPool()
    try {
      await addUrgencySortRows(pool)
      const query = { from: '2026-06-15', to: '2026-06-15', grain: 'day', today: '2026-06-15' }
      const [defaultMatrix, urgencyMatrix] = await Promise.all([
        getFullMatrix(pool, query),
        getFullMatrix(pool, { ...query, sort: 'urgency' }),
      ])

      expect(defaultMatrix.rows[1]?.warehouseId).toBe('URG-B')
      expect(urgencyMatrix).toMatchObject({
        truncated: true,
        totalRowCount: 303,
      })
      expect(urgencyMatrix.rows).toHaveLength(300)
      expect(urgencyMatrix.rows.slice(0, 2).map((row) => row.rowKey)).toEqual([
        'URG-A-MISSING::URG-A',
        'URG-A-COVERED::URG-A',
      ])
      expect(urgencyMatrix.rows.slice(2).every((row) => row.warehouseId === 'URG-B')).toBe(true)
      expect(urgencyMatrix.rows.slice(2).map((row) => row.rowKey)).toEqual(
        defaultMatrix.rows.slice(1, 299).map((row) => row.rowKey),
      )

      const filtered = await getFullMatrix(pool, { ...query, sort: 'urgency', warehouseIds: 'URG-B' })
      expect(filtered).toMatchObject({ truncated: false, totalRowCount: 301 })
      expect(filtered.rows).toHaveLength(301)
      expect(filtered.rows.every((row) => row.warehouseId === 'URG-B')).toBe(true)

      const riskOnly = await getFullMatrix(pool, { ...query, sort: 'urgency', riskOnly: true })
      expect(riskOnly.rows.map((row) => row.rowKey)).toEqual(['URG-A-MISSING::URG-A'])

      await pool.query('update shipment_schedule_snapshots set is_current = false')
      const unknown = await getFullMatrix(pool, {
        ...query,
        sort: 'urgency',
        productIds: 'URG-A-MISSING,URG-A-COVERED',
      })
      expect(unknown.transitSnapshotAvailable).toBe(false)
      expect(unknown.rows.map((row) => row.rowKey)).toEqual([
        'URG-A-MISSING::URG-A',
      ])
      expect(unknown.rows[0]?.cells['2026-06-15']).toMatchObject({
        status: 'none',
        projectedBalanceQtyTon: null,
      })

      await expect(getFullMatrix(pool, { ...query, sort: 'priority' })).rejects.toThrow('全盘透视排序方式无效')
    } finally {
      await pool.end()
    }
  })

  it('keeps overstock separate from stockout colors, dates and risk filtering when the query start moves', async () => {
    const pool = await createTestPool()
    try {
      await pool.query("update inventories set on_hand_qty_ton = 1855, available_qty_ton = 1855, balance_date = '2026-06-14'")
      await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
        planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
        sourceFingerprint: await currentSourceFingerprint(pool),
        runDate: '2026-06-12',
      })])
      await pool.query(`insert into alerts
        (id, calculation_run_id, alert_type, risk_level, warehouse_id, product_id, affected_qty_ton, reason, suggested_action)
        values ('OVERSTOCK', 'RUN-1', 'overstock', 'P2', 'WH-SH', 'PROD-1', 1000, '库存积压', 'fixture')`)

      const query = { from: '2026-06-15', to: '2026-06-28', grain: 'week', today: '2026-06-15' }
      const full = await getFullMatrix(pool, query)
      const shifted = await getFullMatrix(pool, { ...query, from: '2026-06-22' })
      for (const matrix of [full, shifted]) {
        expect(matrix.calculationFreshness.status).toBe('current')
        expect(matrix.summary).toMatchObject({ riskComboCount: 0, p0p1ComboCount: 0, openAlertCount: 0, earliestStockoutDate: null })
        expect(matrix.rows[0]).toMatchObject({ hasRisk: false, nearestRiskLevel: null, earliestRiskDate: null, earliestStockoutDate: null })
      }
      expect(shifted.rows[0].cells['2026-06-22'].status).toBe(full.rows[0].cells['2026-06-22'].status)
      expect(shifted.rows[0].cells['2026-06-22'].projectedBalanceQtyTon).toBe(full.rows[0].cells['2026-06-22'].projectedBalanceQtyTon)
      expect((await getFullMatrix(pool, { ...query, riskOnly: true })).rows).toEqual([])
      // This is a read-model correction, not deletion or acknowledgement of the stored alert.
      expect((await pool.query("select status from alerts where id = 'OVERSTOCK'")).rows).toEqual([{ status: 'open' }])
    } finally { await pool.end() }
  })

  it('does not treat saved shortages or an open warning as a stockout absent from the current forecast', async () => {
    const pool = await createTestPool()
    try {
      await pool.query("update inventories set on_hand_qty_ton = 1855, available_qty_ton = 1855, balance_date = '2026-06-14'")
      await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
        planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
        sourceFingerprint: await currentSourceFingerprint(pool),
        runDate: '2026-06-12',
      })])
      await pool.query(`insert into alerts
        (id, calculation_run_id, alert_type, risk_level, warehouse_id, product_id, affected_date, affected_qty_ton, reason, suggested_action)
        values ('SAVED-WARNING', 'RUN-1', 'plan_supply_shortage', 'P0', 'WH-SH', 'PROD-1', '2026-06-16', 20, 'fixture', 'fixture')`)
      await pool.query(`insert into shortages
        (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
        values ('SAVED-SHORTAGE', 'RUN-1', 'DEMAND', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-16',
          20, 0, 20, 'fixture', 'P0', 'fixture')`)
      const matrix = await getFullMatrix(pool, { from: '2026-06-15', to: '2026-06-21', grain: 'week', today: '2026-06-15' })
      expect(matrix.rows[0].cells['2026-06-15']).toMatchObject({
        shortageQtyTon: '20.000', openAlertCount: 1, status: 'covered', riskLevel: null, intraPeriodStockoutDate: null,
      })
      expect(matrix.rows[0]).toMatchObject({ hasRisk: false, earliestStockoutDate: null })
      expect(matrix.summary.riskComboCount).toBe(0)
    } finally { await pool.end() }
  })

  it('keeps missing transit unknown across matrix and SKU trend while accepting an explicit empty snapshot', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')

    const missingMatrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-18', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })
    const missingRow = missingMatrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')!
    expect(missingMatrix.transitSnapshotAvailable).toBe(false)
    expect(missingRow.projectionAvailable).toBe(false)
    expect(missingRow.cells['2026-06-17']).toMatchObject({
      openingBalanceQtyTon: null,
      inboundQtyTon: null,
      netChangeQtyTon: null,
      projectedBalanceQtyTon: null,
    })
    expect(missingRow.cells['2026-06-18']).toMatchObject({
      openingBalanceQtyTon: null,
      inboundQtyTon: null,
      netChangeQtyTon: null,
      projectedBalanceQtyTon: null,
    })

    const missingTrend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-18',
      today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(missingTrend.transitSnapshotAvailable).toBe(false)
    expect(missingTrend.openingInventoryWarning).toContain('无当前库存余额')
    expect(missingTrend.points[0]).toMatchObject({
      inboundQtyTon: null,
      openingBalanceQtyTon: null,
      inventoryBalanceQtyTon: null,
    })
    expect(missingTrend.points[1]).toMatchObject({
      inboundQtyTon: null,
      netChangeQtyTon: null,
      inventoryBalanceQtyTon: null,
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-SNAPSHOT-EMPTY')
    const knownMatrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-18', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(knownMatrix.transitSnapshotAvailable).toBe(true)
    expect(knownMatrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')).toMatchObject({
      projectionAvailable: true,
      cells: { '2026-06-18': { inboundQtyTon: '0.000' } },
    })
    const knownTrend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-18', to: '2026-06-18',
      today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(knownTrend.transitSnapshotAvailable).toBe(true)
    expect(knownTrend.points[0]).toMatchObject({ inboundQtyTon: '0.000' })
    expect(knownTrend.points[0].inventoryBalanceQtyTon).not.toBeNull()
  })

  it('keeps only the D+1 remainder of an ISO week plan after a current inventory baseline', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-09-10' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
          planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
       values ('PLAN-WEEKLY-D-REMAINDER', 'CUST-1', 'PROD-1', '2026-09-07', '2026-09-13', 70, 7000,
          100, 70, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-WEEKLY-D-REMAINDER')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
          buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-WEEKLY-D-REMAINDER', 'PLAN-WEEKLY-D-REMAINDER', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000,
          70, 7000, 0)`,
    )

    const matrix = await getFullMatrix(pool, {
      from: '2026-09-07', to: '2026-09-13', grain: 'week', today: '2026-09-10', planModel: 'iso_week_linear',
    })

    expect(matrix.rows[0]?.cells['2026-09-07']).toMatchObject({
      plannedQtyTon: '30.000',
      bufferedPlannedQtyTon: '30.000',
      projectedDemandQtyTon: '30.000',
      projectedBalanceQtyTon: '20.000',
    })
  })

  it('treats the current inventory effective date as an end-of-day baseline and skips that date events', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query("update inventories set balance_date = '2026-06-21' where id = 'INV-1'")
    await pool.query(
      `insert into actual_pickups
         (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-ON-BASELINE', 'CUST-2', 'WH-SH', 'PROD-1', '2026-06-21', 10, 1000,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-ON-BASELINE')`,
    )
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
          planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
       values ('PLAN-ON-BASELINE', 'CUST-1', 'PROD-1', '2026-06-21', '2026-06-21', 10, 1000,
          100, 10, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-ON-BASELINE')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
          buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-ON-BASELINE', 'PLAN-ON-BASELINE', 'CUST-1', 'WH-SH', 'PROD-1', 10, 1000,
          10, 1000, 0)`,
    )

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-21', to: '2026-06-21', grain: 'day', today: '2026-06-21', planModel: 'daily_linear',
    })

    const cell = matrix.rows[0].cells['2026-06-21']
    // 6/21's physical stock is already its day-end quantity.  Its order,
    // plan and Sunday weekly-arrival supply may not be applied again. It is
    // not evidence for a start-of-day opening balance.
    expect(cell).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '0.000',
      plannedQtyTon: '0.000',
      inboundQtyTon: '0.000',
      projectedBalanceQtyTon: '50.000',
    })
    expect(cell.inboundEvents).toEqual([])
  })

  it('rolls a stale current inventory balance forward from D+1 before the selected matrix window', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-17', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })

    // 6/16's 60-ton order is after D and therefore part of the read-only
    // carry-in estimate.  6/17 then deducts its own 30-ton order.
    expect(matrix.rows[0].cells['2026-06-17']).toMatchObject({
      openingBalanceQtyTon: '-10.000',
      customerOrderQtyTon: '30.000',
      projectedBalanceQtyTon: '-40.000',
    })
  })

  it('marks a weekly cell missing when outbound demand causes stockout before later inbound arrives', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-15',
      to: '2026-06-21',
      grain: 'week',
      today: '2026-06-15',
      planModel: 'iso_week_linear',
    })

    expect(matrix.summary.earliestStockoutDate).toBe('2026-06-16')
    expect(matrix.summary.riskComboCount).toBe(1)
    expect(matrix.rows).toHaveLength(1)

    const row = matrix.rows[0]
    expect(row.rowKey).toBe('PROD-1::WH-SH')
    expect(row.productName).toBe('起酥油')
    expect(row.warehouseName).toBe('上海仓')
    expect(row.earliestRiskDate).toBe('2026-06-16')
    expect(row.hasRisk).toBe(true)

    const cell = row.cells['2026-06-15']
    expect(cell).toMatchObject({
      periodLabel: 'W25 06-15~06-21',
      openingBalanceQtyTon: '50.000',
      customerOrderQtyTon: '90.000',
      inboundQtyTon: '80.000',
      projectedBalanceQtyTon: '40.000',
      intraPeriodLowestBalanceQtyTon: '-40.000',
      intraPeriodStockoutDate: '2026-06-16',
      intraPeriodStockoutGapQtyTon: '10.000',
      runwayDays: 1,
      status: 'missing',
      riskLevel: 'P1',
    })
    expect(cell.inboundEvents).toEqual([{ date: '2026-06-21', qtyTon: '80.000' }])
  })

  it('counts forward to the W42 stockout from W37, even with no historical consumption', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-09-06' where id = 'INV-1'")
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
      values ('ORDER-W42', 'CUST-1', 'WH-SH', 'PROD-1', '2026-10-12', 60, 6000,
        'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-W42')`)
    await pool.query(`insert into shortages
      (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
       required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
      values ('LOW-RISK', 'RUN-1', 'DEMO-DEMAND', 'CUST-1', 'WH-SH', 'PROD-1', '2026-10-05',
        1, 0, 1, 'fixture', 'P2', 'fixture')`)
    const matrix = await getFullMatrix(pool, {
      from: '2026-09-07', to: '2026-10-18', today: '2026-09-07', grain: 'week',
    })
    const row = matrix.rows[0]
    expect(row.currentRunwayDays).toBeNull()
    expect(row.cells['2026-09-07']).toMatchObject({ runwayDays: 35, runwayCensored: false, projectedBalanceQtyTon: '50.000' })
    expect(row.cells['2026-10-05']).toMatchObject({ runwayDays: 7, status: 'critical' })
    expect(row.cells['2026-10-12']).toMatchObject({ runwayDays: 0, status: 'missing', projectedBalanceQtyTon: '-10.000' })
    expect(matrix.summary.earliestStockoutDate).toBe('2026-10-12')
  })

  it('keeps runway independent of display grain while preserving the selected plan model', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-06-14' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
          planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
       values ('PLAN-RUNWAY-GRAIN', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-21', 70, 7000,
          100, 70, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-RUNWAY-GRAIN')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
          buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-RUNWAY-GRAIN', 'PLAN-RUNWAY-GRAIN', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000,
          70, 7000, 0)`,
    )

    const range = { from: '2026-06-15', to: '2026-06-21', today: '2026-06-15' }
    for (const planModel of ['iso_week_linear', 'daily_linear'] as const) {
      const [weekly, daily] = await Promise.all([
        getFullMatrix(pool, { ...range, grain: 'week', planModel }),
        getFullMatrix(pool, { ...range, grain: 'day', planModel }),
      ])
      const weeklyCell = weekly.rows[0]!.cells['2026-06-15']
      const dailyCell = daily.rows[0]!.cells['2026-06-15']

      // Both views replay the same dated demand events.  Only the card
      // grouping changes, so the first weekly card must agree with its D0
      // daily card rather than rounding to a seven-day display interval.
      expect(weeklyCell).toMatchObject({
        runwayDays: dailyCell.runwayDays,
        runwayCensored: dailyCell.runwayCensored,
      })
    }

    const weeklyModel = await getFullMatrix(pool, { ...range, grain: 'day', planModel: 'iso_week_linear' })
    const dailyModel = await getFullMatrix(pool, { ...range, grain: 'day', planModel: 'daily_linear' })
    expect(weeklyModel.rows[0]!.cells['2026-06-15']).toMatchObject({
      runwayDays: 0,
      intraPeriodStockoutDate: '2026-06-15',
    })
    expect(dailyModel.rows[0]!.cells['2026-06-15']).toMatchObject({
      runwayDays: 5,
    })
    expect(dailyModel.summary.earliestStockoutDate).toBe('2026-06-20')
  })

  it('uses the visible midweek start, and only claims a lower bound when no stockout is observed', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-09-06' where id = 'INV-1'")
    const matrix = await getFullMatrix(pool, {
      from: '2026-09-09', to: '2026-09-11', today: '2026-09-07', grain: 'week',
    })
    expect(matrix.rows[0].cells['2026-09-07']).toMatchObject({ runwayDays: 3, runwayCensored: true })
    expect(matrix.rows[0].cells['2026-09-07'].status).not.toBe('critical')
    expect(matrix.summary.earliestStockoutDate).toBeNull()
  })

  it('starts a recovered period runway at the next stockout instead of a prior interruption', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
      values ('ORDER-RECOVERY', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-23', 60, 6000,
        'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-RECOVERY')`)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-15', to: '2026-06-28', today: '2026-06-15', grain: 'week',
    })
    expect(matrix.rows[0].cells['2026-06-15']).toMatchObject({ runwayDays: 1, projectedBalanceQtyTon: '40.000' })
    expect(matrix.rows[0].cells['2026-06-22']).toMatchObject({ runwayDays: 1, intraPeriodStockoutDate: '2026-06-23' })
  })

  it('does not report a stockout from fractional percentage rounding noise', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set on_hand_qty_ton = 0.3, available_qty_ton = 0.3, balance_date = '2026-05-31' where id = 'INV-1'")
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
       planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
      values ('PLAN-ROUNDING', 'CUST-1', 'PROD-1', '2026-06-01', '2026-06-01', 0.2, 20,
        120, 0.24, 0.04, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-ROUNDING')`)
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
       buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
      values ('SPLIT-ROUNDING', 'PLAN-ROUNDING', 'CUST-1', 'WH-SH', 'PROD-1', 0.2, 20, 0.24, 24, 0.04)`)
    await pool.query("update customer_plans set amplification_pct = 150 where id = 'PLAN-ROUNDING'")
    await publishFixturePlanAmplification(pool, 'PLAN-ROUNDING', 150)
    const result = await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-01', today: '2026-06-01', grain: 'day',
      planModel: 'daily_linear',
    })
    expect(result.rows[0].cells['2026-06-01']).toMatchObject({
      projectedBalanceQtyTon: '0.000', status: 'covered', riskLevel: null, intraPeriodStockoutDate: null,
    })
    expect(result.summary.earliestStockoutDate).toBeNull()
  })

  it('keeps historical consumption estimates separate from the observed forecast runway', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const query = {
      from: '2026-06-15',
      to: '2026-06-15',
      today: '2026-06-15',
      grain: 'day' as const,
    }
    const sourceDataBefore = await pool.query<{ inventory: string; pickups: string }>(
      `select
         (select on_hand_qty_ton::text from inventories where id = 'INV-1') as inventory,
         (select sum(qty_ton)::text from actual_pickups) as pickups`,
    )
    const baseline = await getFullMatrix(pool, query)
    const baselineRow = baseline.rows[0]
    const baselineCell = baselineRow.cells['2026-06-15']

    expect(baselineRow.dailyConsumptionQtyTon).toBe('1.000')
    expect(baselineRow.currentRunwayDays).toBe(50)
    expect(baselineCell.projectedBalanceQtyTon).toBe('50.000')

    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values ('demand_consumption_lookback_days', '6'::jsonb, '消耗速率回看天数', 'inventory')`,
    )
    const configured = await getFullMatrix(pool, query)
    const configuredRow = configured.rows[0]
    const configuredCell = configuredRow.cells['2026-06-15']

    expect(configuredRow.dailyConsumptionQtyTon).toBe('5.000')
    expect(configuredRow.currentRunwayDays).toBe(10)
    expect(configuredCell.runwayDays).toBe(1)
    expect(configuredCell.runwayCensored).toBe(true)
    expect(configuredCell.runwayDays).toBe(baselineCell.runwayDays)
    expect(configuredCell.projectedBalanceQtyTon).toBe(baselineCell.projectedBalanceQtyTon)
    expect(configuredRow.currentInventoryQtyTon).toBe(baselineRow.currentInventoryQtyTon)
    expect(await pool.query(
      `select
         (select on_hand_qty_ton::text from inventories where id = 'INV-1') as inventory,
         (select sum(qty_ton)::text from actual_pickups) as pickups`,
    )).toEqual(sourceDataBefore)
  })

  it('simulates only the uncovered plan tail without adding historical reserve quantities', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query("update inventories set on_hand_qty_ton = 60, available_qty_ton = 60, balance_date = '2026-05-31' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
         planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
       values ('PLAN-SCENARIO-SERVICE', 'CUST-1', 'PROD-1', '2026-06-01', '2026-06-07', 70, 7000,
         120, 84, 14, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-SCENARIO-SERVICE')`,
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
         buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('PLAN-SCENARIO-SERVICE-SPLIT', 'PLAN-SCENARIO-SERVICE', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000,
         84, 8400, 14)`,
    )
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-SCENARIO-TAKEOVER', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-02', 10, 1000,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-SCENARIO-TAKEOVER')`,
    )
    const before = await pool.query<{ plans: string; orders: string; inventory: string }>(
      `select
         (select count(*) from customer_plans)::text as plans,
         (select count(*) from actual_pickups)::text as orders,
         (select sum(on_hand_qty_ton)::text from inventories) as inventory`,
    )

    await pool.query("update customer_plans set amplification_pct = 150 where id = 'PLAN-SCENARIO-SERVICE'")
    await publishFixturePlanAmplification(pool, 'PLAN-SCENARIO-SERVICE', 150)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-01',
      to: '2026-06-07',
      grain: 'week',
      today: '2026-06-01',
    })
    const cell = matrix.rows[0].cells['2026-06-01']
    expect(matrix.planScenario).toEqual({})
    expect(cell).toMatchObject({
      customerOrderQtyTon: '10.000',
      plannedQtyTon: '75.000',
      bufferedPlannedQtyTon: '75.000',
      projectedBalanceQtyTon: '-25.000',
      intraPeriodStockoutDate: '2026-06-03',
      status: 'missing',
    })

    const detail = await getFullMatrixDetail(pool, {
      customerId: 'CUST-1',
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-01',
      to: '2026-06-07',
      today: '2026-06-01',
    })
    expect(detail.context.planScenario).toEqual({})
    expect(detail.orders.map((order) => order.qtyTon)).toEqual(['10.000'])
    expect(detail.plans.reduce((sum, plan) => sum + Number(plan.periodPlannedQtyTon), 0)).toBe(75)
    expect(detail.plans.reduce((sum, plan) => sum + Number(plan.periodBufferedQtyTon), 0)).toBe(75)

    const trend = await getSkuTrend(pool, {
      customerId: 'CUST-1', productId: 'PROD-1', warehouseId: 'WH-SH',
      from: '2026-06-01', to: '2026-06-07', today: '2026-06-01',
    })
    expect(trend.planScenario).toEqual({})
    expect(trend.points.reduce((sum, point) => sum + Number(point.plannedQtyTon), 0)).toBe(75)
    expect(trend.points.reduce((sum, point) => sum + Number(point.customerOrderQtyTon), 0)).toBe(10)

    await pool.query("update customer_plans set amplification_pct = 100 where id = 'PLAN-SCENARIO-SERVICE'")
    await publishFixturePlanAmplification(pool, 'PLAN-SCENARIO-SERVICE', 100)
    const baseline = await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01',
    })
    expect(baseline.rows[0].cells['2026-06-01'].bufferedPlannedQtyTon).toBe('50.000')
    expect(await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01',
      planScenario: { 'CUST-1': '100' },
    })).toEqual(baseline)

    const after = await pool.query<{ plans: string; orders: string; inventory: string }>(
      `select
         (select count(*) from customer_plans)::text as plans,
         (select count(*) from actual_pickups)::text as orders,
         (select sum(on_hand_qty_ton)::text from inventories) as inventory`,
    )
    expect(after.rows).toEqual(before.rows)
  })
})

describe('getSkuTrend', () => {
  it('excludes orders whose customer-product binding is no longer active', async () => {
    const pool = await createTestPool()
    await pool.query("delete from product_customer_bindings where id = 'PCB-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17',
      today: '2026-06-17', planModel: 'daily_linear',
    })

    expect(trend.points[0]).toMatchObject({ customerOrderQtyTon: '0.000', customerOrders: [] })
  })

  it('uses the parent matrix D+1 plan clipping in weekly drilldown details', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
         planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton,
         status, source, feishu_record_id)
       values ('PLAN-DETAIL-D-CLIP', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-21', 70, 7000,
         100, 100, 70, 0, 'active', '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-DETAIL-D-CLIP')`,
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
         buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('PLAN-DETAIL-D-CLIP-SPLIT', 'PLAN-DETAIL-D-CLIP', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000,
         70, 7000, 0)`,
    )

    const query = {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-15', to: '2026-06-21',
      today: '2026-06-17', planModel: 'iso_week_linear', grain: 'week',
    }
    const matrix = await getFullMatrix(pool, query)
    const detail = await getFullMatrixDetail(pool, query)
    const parentQty = Number(matrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')!.cells['2026-06-15'].uncoveredPlannedQtyTon)
    const detailQty = detail.plans.reduce((sum, plan) => sum + Number(plan.periodPlannedQtyTon), 0)

    expect(parentQty).toBe(40)
    expect(detailQty).toBe(parentQty)
    expect(detail.plans.map((plan) => plan.periodStart)).toEqual(['2026-06-18'])
  })

  it('replays plans from each warehouse SKU baseline when aggregating a multi-warehouse trend', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)
    await pool.query("update inventories set on_hand_qty_ton = 100, available_qty_ton = 100, balance_date = '2026-09-01' where id in ('INV-1', 'INV-2')")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
          planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
       values
         ('PLAN-SH-REPLAY', 'CUST-1', 'PROD-1', '2026-09-02', '2026-09-06', 50, 5000,
          100, 50, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-SH-REPLAY'),
         ('PLAN-NB-REPLAY', 'CUST-1', 'PROD-1', '2026-09-02', '2026-09-06', 50, 5000,
          100, 50, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-NB-REPLAY')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
          buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values
         ('SPLIT-SH-REPLAY', 'PLAN-SH-REPLAY', 'CUST-1', 'WH-SH', 'PROD-1', 50, 5000, 50, 5000, 0),
         ('SPLIT-NB-REPLAY', 'PLAN-NB-REPLAY', 'CUST-1', 'WH-NB', 'PROD-1', 50, 5000, 50, 5000, 0)`,
    )

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-09-07', to: '2026-09-07', today: '2026-09-07', planModel: 'daily_linear',
    })

    expect(trend.openingInventoryQtyTon).toBe('100.000')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: '100.000', plannedQtyTon: '0.000', inventoryBalanceQtyTon: '100.000',
    })
  })

  it('uses a same-day current inventory balance as a day-end baseline without deducting that dates order', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-18', today: '2026-06-17',
      planModel: 'daily_linear',
    })

    expect(trend.inventoryBalanceDate).toBe('2026-06-17')
    expect(trend.projectionStartDate).toBe('2026-06-18')
    expect(trend.openingInventoryWarning).toBeNull()
    expect(trend.points).toEqual([
      expect.objectContaining({
        date: '2026-06-17', isInventoryBaseline: true, openingBalanceQtyTon: null,
        customerOrderQtyTon: '0.000', inboundQtyTon: '0.000', inventoryBalanceQtyTon: '50.000',
      }),
      expect.objectContaining({
        date: '2026-06-18', isInventoryBaseline: false, openingBalanceQtyTon: '50.000',
        customerOrderQtyTon: '0.000', inventoryBalanceQtyTon: '50.000',
      }),
    ])
  })

  it('rolls a stale current inventory balance from D+1 before the requested SKU trend date', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })

    expect(trend.openingInventoryWarning).toContain('中间为估算，不是历史事实')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: '-10.000', customerOrderQtyTon: '30.000', inventoryBalanceQtyTon: '-40.000',
    })
  })

  it('returns per-day shipment and customer order contributors while preserving aggregate fields', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-16' where id = 'INV-1'")
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-21',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBe('50.000')
    const orderDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(orderDay).toMatchObject({
      customerOrderQtyTon: '100.000',
      inboundQtyTon: '0.000',
    })
    expect(orderDay?.customerOrders).toEqual([
      expect.objectContaining({
        id: 'ORDER-2',
        customerId: 'CUST-1',
        customerName: '塔斯汀',
        qtyTon: '30.000',
      }),
      expect.objectContaining({
        id: 'ORDER-CUST-2',
        customerId: 'CUST-2',
        customerName: '正新鸡排',
        qtyTon: '70.000',
      }),
    ])

    const inboundDay = trend.points.find((point) => point.date === '2026-06-21')
    expect(inboundDay).toMatchObject({ inboundQtyTon: '100.000' })
    expect(inboundDay?.inboundShipments).toEqual([
      expect.objectContaining({ id: 'SCHEDULE-LINE-1', shipmentCode: '2026-W25', qtyTon: '100.000' }),
    ])
  })

  it('keeps scoped historical order contributors when the current inventory has no effective date', async () => {
    const pool = await createTestPool()
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-10',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const scopedDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(scopedDay).toMatchObject({ customerOrderQtyTon: '30.000' })
    expect(scopedDay?.customerOrders).toEqual([
      expect.objectContaining({
        id: 'ORDER-2',
        customerId: 'CUST-1',
        customerName: '塔斯汀',
        qtyTon: '30.000',
      }),
    ])
    expect(scopedDay?.customerOrders.some((order) => order.customerId === 'CUST-2')).toBe(false)
  })

  it('does not back-calculate a balance from orders when the current inventory has no effective date', async () => {
    const pool = await createTestPool()
    await pool.query('delete from inventory_snapshots')
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-18',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const scopedDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(scopedDay).toMatchObject({
      customerOrderQtyTon: '30.000',
      openingBalanceQtyTon: null,
      inventoryBalanceQtyTon: null,
    })
    expect(scopedDay?.customerOrders).toEqual([
      expect.objectContaining({ customerId: 'CUST-1', customerName: '塔斯汀', qtyTon: '30.000' }),
    ])
  })

  it('rejects scoped SKU trend requests for products outside explicit customer bindings', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
       values
         ('PROD-SUB', 'P-SUB', '可见替代品', '油脂', '10kg/箱', 0.01, 'active'),
         ('PROD-OUT', 'P-OUT', '越权产品', '油脂', '10kg/箱', 0.01, 'active')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
         (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('PCS-TREND-SUB', 'CUST-1', 'PROD-1', 'PROD-SUB', 1)`,
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, balance_date, update_source, source_snapshot_id, status)
       values
         ('INV-SUB', 'WH-SH', 'PROD-SUB', 20, 20, 0, 0, 0, '2026-06-16',
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal'),
         ('INV-OUT', 'WH-SH', 'PROD-OUT', 999, 999, 0, 0, 0, '2026-06-16',
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
    )

    await expect(getSkuTrend(pool, {
      productId: 'PROD-OUT',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })).rejects.toThrow('该客户未供应该产品')

    await expect(getSkuTrend(pool, {
      productId: 'PROD-SUB',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })).rejects.toThrow('该客户未供应该产品')
  })

  it('limits omitted-product scoped trends to the scoped customers accepted products', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
       values
         ('PROD-SUB', 'P-SUB', '可见替代品', '油脂', '10kg/箱', 0.01, 'active'),
         ('PROD-OUT', 'P-OUT', '越权产品', '油脂', '10kg/箱', 0.01, 'active')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-OUT-CUST-2', 'PROD-OUT', 'CUST-2')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
         (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('PCS-TREND-SUB-ALL', 'CUST-1', 'PROD-1', 'PROD-SUB', 1)`,
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, update_source, source_snapshot_id, status)
       values
         ('INV-SUB-ALL', 'WH-SH', 'PROD-SUB', 20, 20, 0, 0, 0,
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal'),
         ('INV-OUT-ALL', 'WH-SH', 'PROD-OUT', 999, 999, 0, 0, 0,
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
    )
    await pool.query(
      `insert into shipment_schedule_lines
         (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
          available_date, sheet_name, row_number, column_name)
       values
         ('SCHEDULE-LINE-SUB-ALL', 'SCHEDULE-SNAPSHOT-1', 'PROD-SUB', 'WH-SH', 7, 2026, 25,
          '2026-06-21', '紫维艺', 3, 'D'),
         ('SCHEDULE-LINE-OUT-ALL', 'SCHEDULE-SNAPSHOT-1', 'PROD-OUT', 'WH-SH', 300, 2026, 25,
          '2026-06-21', '紫维艺', 4, 'D')`,
    )

    const trend = await getSkuTrend(pool, {
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-21',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.productId).toBeNull()
    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const inboundDay = trend.points.find((point) => point.date === '2026-06-21')
    expect(inboundDay).toMatchObject({ inboundQtyTon: '80.000' })
    expect(inboundDay?.inboundShipments.map((shipment) => shipment.id).sort()).toEqual([
      'SCHEDULE-LINE-1',
    ])
    expect(inboundDay?.inboundShipments.some((shipment) => shipment.id === 'SCHEDULE-LINE-OUT-ALL')).toBe(false)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-21', today: '2026-06-17',
      customerIds: 'CUST-1', warehouseIds: 'WH-SH',
    })
    expect(matrix.rows.some((row) => row.productId === 'PROD-SUB')).toBe(false)
    await expect(getFullMatrixDetail(pool, {
      productId: 'PROD-SUB', warehouseId: 'WH-SH', customerIds: 'CUST-1',
      from: '2026-06-17', to: '2026-06-21', today: '2026-06-17',
    })).rejects.toThrow('该客户未供应该产品')
  })

  it('aggregates each warehouse SKU from its own D and fails closed when any bucket lacks D', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query("update inventories set on_hand_qty_ton = 100, available_qty_ton = 100, balance_date = '2026-06-16' where id = 'INV-2'")

    const dated = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(dated.openingInventoryQtyTon).toBe('90.000')
    expect(dated.points[0]).toMatchObject({
      openingBalanceQtyTon: '90.000', customerOrderQtyTon: '30.000', inventoryBalanceQtyTon: '60.000',
    })

    await pool.query("update inventories set balance_date = null where id = 'INV-2'")
    await pool.query(
      `insert into actual_pickups
         (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-NB-WITHOUT-D', 'CUST-1', 'WH-NB', 'PROD-1', '2026-06-17', 7, 700,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-NB-WITHOUT-D')`,
    )
    const missing = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(missing.openingInventoryQtyTon).toBeNull()
    expect(missing.openingInventoryWarning).toContain('日期缺失')
    expect(missing.points[0]).toMatchObject({
      openingBalanceQtyTon: null, customerOrderQtyTon: '37.000', inventoryBalanceQtyTon: null,
    })
    expect(missing.points[0]?.customerOrders).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ORDER-2', qtyTon: '30.000' }),
      expect.objectContaining({ id: 'ORDER-NB-WITHOUT-D', qtyTon: '7.000' }),
    ]))
  })

  it('accepts a 366-day D replay but fails closed beyond that limit', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2025-06-16' where id = 'INV-1'")

    const atLimit = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })
    expect(atLimit.openingInventoryQtyTon).not.toBeNull()
    expect(atLimit.openingInventoryWarning).toContain('中间为估算')

    await pool.query("update inventories set balance_date = '2025-06-15' where id = 'INV-1'")
    const beyondLimit = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })
    expect(beyondLimit.openingInventoryQtyTon).toBeNull()
    expect(beyondLimit.openingInventoryWarning).toContain('366')
    expect(beyondLimit.points[0]).toMatchObject({ openingBalanceQtyTon: null, inventoryBalanceQtyTon: null })
  })

  it('falls back with warning when historical snapshot coverage is partial for an all-warehouse view', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      from: '2026-06-10',
      to: '2026-06-10',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

  it('falls back with warning when the latest snapshot is stale before the requested start date', async () => {
    const pool = await createTestPool()

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-18',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

  it('does not turn a historical snapshot into a current forecast baseline', async () => {
    const pool = await createTestPool()
    await pool.query(
      `update inventory_snapshots
       set snapshot_at = '2026-06-12T08:00:00Z'
       where id = 'SNAP-PAST'`,
    )

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-10',
      to: '2026-06-10',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

})
