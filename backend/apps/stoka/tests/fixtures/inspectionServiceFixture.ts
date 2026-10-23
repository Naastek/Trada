import { newDb } from 'pg-mem'
import { expect } from 'vitest'
import { schemaSql } from '../../server/db/schemaSql'
import { insertCurrentWeeklyShipmentFixture } from './weeklyShipments'
import { currentSourceFingerprint, PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'
import { feishuBitableSourceKey, parseFieldMapping } from '../../server/modules/feishuBitable/feishuBitableContract'
import { loadCurrentFeishuSourceKeys } from '../../server/modules/feishuBitable/feishuBitableSettings'

export function createInspectionServiceFixture() {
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
       (id, warehouse_id, product_id, on_hand_qty_ton, update_source, source_snapshot_id, status)
     values ('INV-1', 'WH-SH', 'PROD-1', 50,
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
       (id, warehouse_id, product_id, on_hand_qty_ton,
        balance_date, snapshot_at, source, source_snapshot_id)
     values ('SNAP-PAST', 'WH-SH', 'PROD-1', 120,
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
       (id, warehouse_id, product_id, on_hand_qty_ton, update_source, source_snapshot_id, status)
     values ('INV-2', 'WH-NB', 'PROD-1', 40,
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
    `INV-${product.id}`, product.warehouseId, product.id, product.qty, product.balanceDate,
  ])
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, source_snapshot_id, status)
     values ${products.map((_, index) => {
       const start = index * 5
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, 'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`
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
    `INV-${product.id}`, product.warehouseId, product.id, 50, product.balanceDate,
  ])
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, source_snapshot_id, status)
     values ${products.map((_, index) => {
       const start = index * 5
       return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, 'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`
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

  return { FEISHU_INVENTORY_SOURCE_URL, FEISHU_INVENTORY_SNAPSHOT_ID, FEISHU_BITABLE_APP_TOKEN, FEISHU_PLAN_TABLE_ID, FEISHU_ORDER_TABLE_ID, FEISHU_PLAN_SOURCE, FEISHU_ORDER_SOURCE, createTestPool, addSkuTrendContributorRows, addSecondWarehouseInventory, publishFixturePlanAmplification, insertEmptyCurrentTransitSnapshot, addUrgencySortRows, addUrgencyVectorRows }
}
