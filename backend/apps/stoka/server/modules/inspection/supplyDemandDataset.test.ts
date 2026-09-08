import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'

import { schemaSql } from '../../db/schemaSql.js'
import { insertCurrentWeeklyShipmentFixture } from '../../../tests/fixtures/weeklyShipments.js'
import { currentSourceFingerprint, PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract.js'
import { loadSupplyDemandDataset } from './supplyDemandDataset.js'
import type { SupplyDemandPeriod, SupplyDemandQuery } from './supplyDemandTypes.js'
import type { Queryable } from '../../shared/types.js'

const FEISHU_INVENTORY_SOURCE_URL = 'https://fixture.feishu.cn/sheets/supply-demand'
const FEISHU_INVENTORY_SNAPSHOT_ID = 'SCHEDULE-1'
const FEISHU_BITABLE_APP_TOKEN = 'fixture-supply-demand-app'
const FEISHU_PLAN_TABLE_ID = 'fixture-supply-demand-plans'
const FEISHU_ORDER_TABLE_ID = 'fixture-supply-demand-orders'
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
  // pg-mem does not refresh these partial indexes after fixture inserts.
  db.public.none('drop index idx_customer_plans_feishu_record_id; drop index idx_actual_pickups_feishu_record_id;')
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query(`insert into users (id, username, display_name, role, password_hash)
    values ('USER-ADMIN', 'admin', '管理员', 'admin', 'fixture')`)
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings,
     warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings)
    values ('INV-IMPORT-TPL-AASTAR', 'fixture inventory template', true, 'ignore', '{}'::jsonb,
      'B', 'C', 3, 'ton', '{}'::jsonb)`)
  await pool.query(`insert into customers (id, customer_code, customer_name)
    values ('CUST-1', 'C001', '测试客户一'), ('CUST-2', 'C002', '测试客户二')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
    values
      ('PROD-1', 'P001', '主产品', '油脂', '10kg/箱', 0.01, 'active'),
      ('PROD-UNBOUND', 'P002', '未授权产品', '油脂', '10kg/箱', 0.01, 'active'),
      ('PROD-INACTIVE', 'P003', '停用产品', '油脂', '10kg/箱', 0.01, 'inactive')`)
  await pool.query(`insert into warehouses
    (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
    values
      ('WH-1', 'W001', '上海仓', '上海', '华东', '星双耀港口大仓', 'active'),
      ('WH-2', 'W002', '宁波仓', '宁波', '华东', '星双耀港口大仓', 'active'),
      ('WH-EMPTY', 'W003', '空记录仓', '青岛', '华北', '星双耀港口大仓', 'active'),
      ('WH-INACTIVE', 'W004', '停用仓', '天津', '华北', '星双耀港口大仓', 'inactive')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
    values
      ('BIND-1', 'PROD-1', 'CUST-1'),
      ('BIND-2', 'PROD-1', 'CUST-2'),
      ('BIND-INACTIVE', 'PROD-INACTIVE', 'CUST-1')`)
  await pool.query(`insert into feishu_bitable_settings
    (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
    values ('default', $1, $2, $3, '{}'::jsonb)`, [
    FEISHU_BITABLE_APP_TOKEN, FEISHU_PLAN_TABLE_ID, FEISHU_ORDER_TABLE_ID,
  ])
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
     frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, source_snapshot_id, update_time, status)
    values ('INV-1', 'WH-1', 'PROD-1', 100, 70, 20, 10, 0, '2026-06-15',
      'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', '2026-06-15T08:00:00Z', 'normal')`)
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
    values
      ('ORDER-PRE', 'CUST-1', 'WH-1', 'PROD-1', '2026-06-15', 10, 1000, 'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-PRE'),
      ('ORDER-IN', 'CUST-1', 'WH-1', 'PROD-1', '2026-06-17', 20, 2000, 'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-IN'),
      ('ORDER-OTHER', 'CUST-2', 'WH-1', 'PROD-1', '2026-06-18', 200, 20000, 'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-OTHER')`)
  await pool.query(`insert into customer_plans
    (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
     planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, feishu_record_id)
    values ('PLAN-1', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-21', 70, 7000,
      100, 150, 70, 0, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-1')`)
  await pool.query(`insert into customer_plan_splits
    (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
     buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
    values ('SPLIT-1', 'PLAN-1', 'CUST-1', 'WH-1', 'PROD-1', 70, 7000, 70, 7000, 0)`)
  await pool.query(`insert into plan_amplification_publications
    (id, version, revision, published_by, publisher_name, source_key, settings_json)
    values (1, 1, 'fixture-publication', 'USER-ADMIN', '管理员', $1, $2::jsonb)`, [
    FEISHU_PLAN_SOURCE, JSON.stringify({ 'PLAN-1': '150.00' }),
  ])
  await insertCurrentWeeklyShipmentFixture(pool, {
    snapshotId: FEISHU_INVENTORY_SNAPSHOT_ID,
    lineId: 'INBOUND-1',
    productId: 'PROD-1',
    warehouseId: 'WH-1',
    quantityTon: 30,
    scheduleYear: 2026,
    scheduleWeek: 25,
    availableDate: '2026-06-21',
    snapshotDate: '2026-06-15',
  })
  await pool.query(`update shipment_schedule_snapshots
    set source_document = $2::jsonb where id = $1`, [
    FEISHU_INVENTORY_SNAPSHOT_ID,
    JSON.stringify({ kind: 'feishu_sheets', sourceUrl: FEISHU_INVENTORY_SOURCE_URL, revision: 1 }),
  ])
  await pool.query(`insert into feishu_inventory_settings (id, source_url, revision, last_snapshot_id)
    values ('default', $1, 'fixture-revision', $2)`, [
    FEISHU_INVENTORY_SOURCE_URL, FEISHU_INVENTORY_SNAPSHOT_ID,
  ])
  await pool.query(`insert into calculation_runs (id, created_at, summary_json)
    values ('RUN-1', '2026-06-15T09:00:00Z', $1)`, [JSON.stringify({
    planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
    sourceFingerprint: await currentSourceFingerprint(pool),
    runDate: '2026-06-15',
  })])
  await pool.query(`insert into alerts
    (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
     affected_qty_ton, affected_date, reason, suggested_action, status)
    values
      ('ALERT-UNDATED', 'RUN-1', 'daily_linear', 'inventory_data_missing', 'P0', 'CUST-1', 'WH-2', 'PROD-1',
       null, null, '缺少库存资料', '维护库存资料', 'open'),
      ('ALERT-CLOSED', 'RUN-1', 'daily_linear', 'order_coverage_shortage', 'P1', 'CUST-1', 'WH-1', 'PROD-1',
       5, '2026-06-18', '历史预警已处理', '无需操作', 'closed'),
      ('ALERT-OTHER-CUSTOMER', 'RUN-1', 'daily_linear', 'order_coverage_shortage', 'P0', 'CUST-2', 'WH-1', 'PROD-1',
       50, '2026-06-18', '其他客户预警', '处理', 'open')`)
  return pool
}

const periods: SupplyDemandPeriod[] = [
  { key: 'near', label: '近期', start: '2026-06-17', end: '2026-06-18' },
  { key: 'far', label: '远期', start: '2026-06-19', end: '2026-06-21' },
]

function query(overrides: Partial<SupplyDemandQuery> = {}): SupplyDemandQuery {
  return {
    planModel: 'daily_linear',
    from: '2026-06-17',
    to: '2026-06-21',
    mode: 'custom',
    horizonEnds: [],
    customEnds: [],
    layout: 'wide',
    customerIds: ['CUST-1'],
    productIds: [],
    warehouseIds: [],
    includeEmpty: false,
    filter: null,
    periodFilter: null,
    sort: [],
    groupBy: [],
    groupSort: [],
    pageSize: 100,
    ...overrides,
  }
}

describe('loadSupplyDemandDataset', () => {
  it('keeps PostgreSQL DATE columns textual across Asia/Shanghai driver boundaries', async () => {
    const basePool = await createTestPool()
    const sql: string[] = []
    const reader: Queryable = {
      query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
        sql.push(text)
        return basePool.query(text, values) as Promise<QueryResult<T>>
      },
    }

    const dataset = await loadSupplyDemandDataset(reader, query(), periods, '2026-06-15')

    expect(dataset.rows.find((row) => row.warehouseId === 'WH-1')?.inventoryEffectiveDate).toBe('2026-06-15')
    expect(sql.find((text) => text.includes("to_char(i.balance_date, 'YYYY-MM-DD') as balance_date")))
      .toContain("to_char(i.balance_date, 'YYYY-MM-DD') as balance_date")
    expect(sql.find((text) => text.includes('from actual_pickups ap')))
      .toContain("to_char(ap.outbound_date, 'YYYY-MM-DD') as outbound_date")
    expect(sql.find((text) => text.includes('from customer_plan_splits s')))
      .toContain("to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date")
    expect(sql.find((text) => text.includes('from customer_plan_splits s')))
      .toContain("to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date")
    expect(sql.find((text) => text.includes(`from (select line.id`)))
      .toContain("to_char(s.expected_warehouse_date, 'YYYY-MM-DD') as inbound_date")
    expect(sql.find((text) => text.includes('from alerts a')))
      .toContain("to_char(a.affected_date, 'YYYY-MM-DD') as affected_date")
  })

  it('builds one full daily trajectory before period aggregation and keeps real sources', async () => {
    const pool = await createTestPool()

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')

    expect(dataset.rows).toHaveLength(2)
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!
    expect(row).toMatchObject({
      onHandQtyTon: 100,
      allocatedQtyTon: 20,
      frozenQtyTon: 10,
      currentInventoryQtyTon: 70,
      projectedCurrentInventoryQtyTon: null,
      balanceDate: '2026-06-15',
      balanceDateTo: '2026-06-15',
      inventoryEffectiveDate: '2026-06-15',
      projectionStartDate: '2026-06-16',
      replayedUntil: '2026-06-15',
      forecastUnavailableReason: null,
      consumptionSource: 'actual_pickups',
      consumptionBaseDate: '2026-06-15',
      currentRunwayDays: 270,
      currentProjectedRunwayDays: null,
      dataStatus: 'complete',
      earliestStockoutDate: null,
      lowestProjectedBalanceQtyTon: 5,
      hasDemand: true,
      hasInbound: true,
    })
    expect(row.cells.near).toMatchObject({
      openingBalanceQtyTon: 70,
      customerOrderQtyTon: 20,
      uncoveredPlannedQtyTon: 15,
      projectedDemandQtyTon: 35,
      inboundQtyTon: 0,
      projectedBalanceQtyTon: 35,
      intraPeriodLowestBalanceQtyTon: 35,
      intraPeriodStockoutDate: null,
    })
    expect(row.cells.far).toMatchObject({
      openingBalanceQtyTon: 35,
      customerOrderQtyTon: 0,
      uncoveredPlannedQtyTon: 45,
      inboundQtyTon: 30,
      projectedBalanceQtyTon: 20,
      intraPeriodLowestBalanceQtyTon: 5,
      intraPeriodStockoutDate: null,
      intraPeriodStockoutGapQtyTon: null,
      status: 'covered',
    })

    expect(dataset.sources.filter((source) => source.rowKey === row.rowKey).map((source) => source.kind))
      .toEqual(['inventory', 'order', 'plan', 'inbound'])
    const planSource = dataset.sources.find((source) => source.kind === 'plan')!
    expect(planSource.qtyTon).toBe(60)
    expect(planSource.contributions).toEqual([
      { date: '2026-06-18', qtyTon: 15 },
      { date: '2026-06-19', qtyTon: 15 },
      { date: '2026-06-20', qtyTon: 15 },
      { date: '2026-06-21', qtyTon: 15 },
    ])
    expect(dataset.sources.some((source) => source.id === 'ORDER-OTHER')).toBe(false)
    expect(dataset.alerts.some((alert) => alert.id === 'ALERT-OTHER-CUSTOMER')).toBe(false)
  })

  it('replays trusted events after an older end-of-day inventory cutoff before forecasting', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-13' where id = 'INV-1'")
    await pool.query(`insert into shipment_schedule_lines
      (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
       available_date, sheet_name, row_number, column_name)
      values ('INBOUND-REPLAY', 'SCHEDULE-1', 'PROD-1', 'WH-1', 5, 2026, 24,
        '2026-06-14', 'fixture', 4, 'D')`)

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!
    const inventorySource = dataset.sources.find((source) => source.id === 'INV-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: 70,
      projectedCurrentInventoryQtyTon: 75,
      balanceDate: '2026-06-13',
      inventoryEffectiveDate: '2026-06-13',
      projectionStartDate: '2026-06-15',
      replayedUntil: '2026-06-14',
      forecastUnavailableReason: null,
      dataStatus: 'dated',
      currentRunwayDays: 270,
      currentProjectedRunwayDays: 225,
      hasRisk: false,
    })
    // The 2026-06-15 order is applied once from D; events are not replayed from the older report date.
    expect(row.cells.near).toMatchObject({
      openingBalanceQtyTon: 65,
      projectedBalanceQtyTon: 30,
      status: 'covered',
    })
    expect(inventorySource.facts).toEqual(expect.arrayContaining([
      { label: '库存截止日', value: '2026-06-13' },
      { label: '历史推演', value: '2026-06-14 至 2026-06-14 已按订单、未接管计划与可用入仓事件推演' },
      { label: '预测起算日', value: '2026-06-15' },
      { label: '实盘可撑天数口径', value: '按原始日终实盘可用量估算' },
    ]))
  })

  it('treats a business-date inventory as an end-of-day baseline and starts projection the next day', async () => {
    const pool = await createTestPool()
    const baselinePeriods: SupplyDemandPeriod[] = [
      { key: 'baseline', label: '盘点日', start: '2026-06-15', end: '2026-06-15' },
      { key: 'next', label: '次日', start: '2026-06-16', end: '2026-06-16' },
    ]

    const dataset = await loadSupplyDemandDataset(pool, query({
      from: '2026-06-15',
      to: '2026-06-16',
    }), baselinePeriods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: 70,
      projectedCurrentInventoryQtyTon: null,
      inventoryEffectiveDate: '2026-06-15',
      projectionStartDate: '2026-06-16',
      replayedUntil: '2026-06-15',
      currentProjectedRunwayDays: null,
    })
    expect(row.cells.baseline).toMatchObject({
      isInventoryBaseline: true,
      openingBalanceQtyTon: null,
      customerOrderQtyTon: 0,
      uncoveredPlannedQtyTon: 0,
      inboundQtyTon: 0,
      projectedBalanceQtyTon: 70,
      status: 'covered',
    })
    expect(row.cells.next).toMatchObject({
      isInventoryBaseline: undefined,
      openingBalanceQtyTon: 70,
      projectedBalanceQtyTon: 70,
    })
    expect(dataset.sources.some((source) => source.id === 'ORDER-PRE')).toBe(false)
  })

  it('does not expose a stock baseline when its Feishu source batch is no longer current', async () => {
    const pool = await createTestPool()
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    const baselinePeriods: SupplyDemandPeriod[] = [
      { key: 'baseline', label: '盘点日', start: '2026-06-15', end: '2026-06-15' },
      { key: 'next', label: '次日', start: '2026-06-16', end: '2026-06-16' },
    ]

    const dataset = await loadSupplyDemandDataset(pool, query({ from: '2026-06-15', to: '2026-06-16' }), baselinePeriods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: null,
      forecastUnavailableReason: '缺少库存实盘，预测余额不可用',
      projectionStartDate: null,
      replayedUntil: null,
    })
    expect(row.cells.baseline).toMatchObject({ projectedBalanceQtyTon: null, status: 'missing' })
    expect(row.cells.next).toMatchObject({ projectedBalanceQtyTon: null, status: 'missing' })
  })

  it('grades each period by the observed distance to the first future negative daily balance', async () => {
    const pool = await createTestPool()
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
      values ('ORDER-FUTURE-STOCKOUT', 'CUST-1', 'WH-1', 'PROD-1', '2026-07-17', 200, 20000,
        'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-FUTURE-STOCKOUT')`)
    const forecastPeriods: SupplyDemandPeriod[] = [
      { key: 'warning', label: '提前 30 天', start: '2026-06-17', end: '2026-07-02' },
      { key: 'risk', label: '提前 14 天', start: '2026-07-03', end: '2026-07-09' },
      { key: 'critical', label: '提前 7 天', start: '2026-07-10', end: '2026-07-16' },
      { key: 'stockout', label: '断货日', start: '2026-07-17', end: '2026-07-17' },
    ]

    const dataset = await loadSupplyDemandDataset(pool, query({ to: '2026-07-17' }), forecastPeriods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row.cells.warning.status).toBe('warning')
    expect(row.cells.risk.status).toBe('risk')
    expect(row.cells.critical.status).toBe('critical')
    expect(row.cells.stockout).toMatchObject({ status: 'critical', intraPeriodStockoutDate: '2026-07-17' })
    expect(row).toMatchObject({
      earliestRiskDate: '2026-06-17',
      earliestStockoutDate: '2026-07-17',
      nearestRiskLevel: 'P1',
      hasRisk: true,
    })
  })

  it.each([
    ['missing', null],
    ['future', '2026-06-16'],
  ])('keeps reported quantities but returns unknown forecasts for a %s inventory date', async (_case, balanceDate) => {
    const pool = await createTestPool()
    await pool.query('update inventories set balance_date = $1 where id = $2', [balanceDate, 'INV-1'])

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: 70,
      dataStatus: 'missing',
      currentRunwayDays: null,
      lowestProjectedBalanceQtyTon: null,
      hasRisk: false,
    })
    expect(row.cells.near).toMatchObject({
      openingBalanceQtyTon: null,
      projectedBalanceQtyTon: null,
      intraPeriodLowestBalanceQtyTon: null,
      status: 'missing',
    })
    expect(row.cells.far.projectedBalanceQtyTon).toBeNull()
  })

  it('fails closed when the current Feishu stock and inbound batch is missing', async () => {
    const pool = await createTestPool()
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: null,
      projectedCurrentInventoryQtyTon: null,
      projectionStartDate: null,
      replayedUntil: null,
      forecastUnavailableReason: '缺少库存实盘，预测余额不可用',
      currentProjectedRunwayDays: null,
      hasRisk: false,
    })
    expect(row.cells.near).toMatchObject({
      openingBalanceQtyTon: null,
      projectedBalanceQtyTon: null,
      intraPeriodLowestBalanceQtyTon: null,
      status: 'missing',
    })
  })

  it('does not silently truncate an inventory replay older than the 366-day guard', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2025-06-13' where id = 'INV-1'")

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: 70,
      projectedCurrentInventoryQtyTon: null,
      inventoryEffectiveDate: '2025-06-13',
      projectionStartDate: null,
      replayedUntil: null,
      forecastUnavailableReason: '库存截止日距业务日超过 366 天，超出历史推演上限',
      dataStatus: 'dated',
      hasRisk: false,
    })
    expect(row.cells.near.status).toBe('missing')
  })

  it('returns unknown forecasts when multiple inventory cutoff dates cannot form one base', async () => {
    const basePool = await createTestPool()
    const pool: Queryable = {
      query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
        const result = await basePool.query(text, values)
        if (!text.includes("to_char(i.balance_date, 'YYYY-MM-DD') as balance_date") || !result.rows[0]) return result as QueryResult<T>
        return {
          ...result,
          rows: [
            ...result.rows,
            { ...result.rows[0], id: 'INV-2', balance_date: '2026-06-14', on_hand_qty_ton: '5', available_qty_ton: '5', allocated_qty_ton: '0', frozen_qty_ton: '0' },
          ],
          rowCount: result.rows.length + 1,
        } as QueryResult<T>
      },
    }

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row).toMatchObject({
      currentInventoryQtyTon: 75,
      dataStatus: 'mixed_dates',
      currentRunwayDays: null,
      lowestProjectedBalanceQtyTon: null,
      hasRisk: false,
    })
    expect(row.cells.near).toMatchObject({
      openingBalanceQtyTon: null,
      projectedBalanceQtyTon: null,
      status: 'missing',
    })
  })

  it('keeps undated alerts at row scope, distinguishes missing and no-record combinations, and excludes inactive or unbound dimensions', async () => {
    const pool = await createTestPool()
    await pool.query(`insert into warehouses
      (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
      values ('WH-ZERO', 'W005', '零库存仓', '厦门', '华南', '星双耀港口大仓', 'active')`)
    await pool.query(`insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
       frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, source_snapshot_id, status)
      values ('INV-ZERO', 'WH-ZERO', 'PROD-1', 0, 0, 0, 0, 0, '2026-06-15',
        'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`)

    const dataset = await loadSupplyDemandDataset(pool, query({ includeEmpty: true }), periods, '2026-06-15')

    expect(dataset.rows.map((row) => row.rowKey)).toEqual([
      'PROD-1::WH-1',
      'PROD-1::WH-2',
      'PROD-1::WH-EMPTY',
      'PROD-1::WH-ZERO',
    ])
    const missing = dataset.rows.find((row) => row.warehouseId === 'WH-2')!
    expect(missing).toMatchObject({
      currentInventoryQtyTon: null,
      dataStatus: 'missing',
      openAlertCount: 1,
      undatedAlertCount: 1,
      hasRisk: false,
    })
    expect(missing.cells.near).toMatchObject({ status: 'missing', openAlertCount: 0, alertIds: [] })
    const noRecords = dataset.rows.find((row) => row.warehouseId === 'WH-EMPTY')!
    expect(noRecords).toMatchObject({
      currentInventoryQtyTon: null,
      dataStatus: 'no_records',
      dailyConsumptionQtyTon: 0,
      consumptionSource: 'none',
      currentRunwayDays: null,
      hasRisk: false,
    })
    expect(noRecords.cells.near.status).toBe('none')
    const zeroInventory = dataset.rows.find((row) => row.warehouseId === 'WH-ZERO')!
    expect(zeroInventory).toMatchObject({
      onHandQtyTon: 0,
      currentInventoryQtyTon: 0,
      dataStatus: 'complete',
    })
    expect(zeroInventory.cells.near.openingBalanceQtyTon).toBe(0)
  })

  it('keeps an open overstock alert as trace data without turning a covered daily projection into supply risk', async () => {
    const pool = await createTestPool()
    await pool.query(`insert into alerts
      (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id,
       affected_qty_ton, affected_date, reason, suggested_action, status)
      values ('ALERT-OVERSTOCK', 'RUN-1', 'daily_linear', 'overstock', 'P0', 'CUST-1', 'WH-1', 'PROD-1',
       100, '2026-06-17', '库存周转偏慢', '暂不处理', 'open')`)

    const dataset = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!

    expect(row.cells.near).toMatchObject({
      status: 'covered',
      openAlertCount: 1,
      alertTypes: ['overstock'],
      alertRiskLevel: 'P0',
    })
    expect(row).toMatchObject({
      openAlertCount: 1,
      earliestRiskDate: null,
      earliestStockoutDate: null,
      nearestRiskLevel: null,
      hasRisk: false,
    })
  })

  it('clears alerts and alert counts when the configured Feishu source fingerprint changes', async () => {
    const pool = await createTestPool()

    const current = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')
    expect(current.calculationFreshness.status).toBe('current')
    expect(current.alerts.map((alert) => alert.id)).toEqual(['ALERT-CLOSED', 'ALERT-UNDATED'])
    expect(current.rows.find((row) => row.warehouseId === 'WH-2')).toMatchObject({
      openAlertCount: 1,
      undatedAlertCount: 1,
    })

    await pool.query(
      "update feishu_bitable_settings set order_table_id = 'replacement-orders' where id = 'default'",
    )
    const stale = await loadSupplyDemandDataset(pool, query(), periods, '2026-06-15')

    expect(stale.calculationFreshness.status).toBe('stale')
    expect(stale.calculationRunId).toBe('RUN-1')
    expect(stale.alerts).toEqual([])
    expect(stale.rows.every((row) => row.openAlertCount === 0 && row.undatedAlertCount === 0)).toBe(true)
    expect(Object.values(stale.rows.flatMap((row) => Object.values(row.cells))).every(
      (cell) => cell.openAlertCount === 0 && cell.alertIds.length === 0,
    )).toBe(true)
  })

  it('uses the shared weekly plan point once and does not multiply the saved amplification twice', async () => {
    const pool = await createTestPool()

    const dataset = await loadSupplyDemandDataset(pool, query({ planModel: 'iso_week_linear' }), periods, '2026-06-15')
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!
    const planSource = dataset.sources.find((source) => source.kind === 'plan')!

    expect(row.cells.near.uncoveredPlannedQtyTon).toBe(60)
    expect(row.cells.far.uncoveredPlannedQtyTon).toBe(0)
    expect(planSource.qtyTon).toBe(60)
    expect(planSource.contributions).toEqual([{ date: '2026-06-18', qtyTon: 60 }])
  })

  it('keeps a weekly plan point stable when the query ends midweek', async () => {
    const pool = await createTestPool()

    const dataset = await loadSupplyDemandDataset(
      pool,
      query({ planModel: 'iso_week_linear', to: '2026-06-19' }),
      periods,
      '2026-06-15',
    )
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'PROD-1::WH-1')!
    const planSource = dataset.sources.find((source) => source.kind === 'plan')!

    expect(row.cells.near.uncoveredPlannedQtyTon).toBe(60)
    expect(row.cells.far.uncoveredPlannedQtyTon).toBe(0)
    expect(planSource.qtyTon).toBe(60)
    expect(planSource.endDate).toBe('2026-06-18')
    expect(planSource.contributions).toEqual([{ date: '2026-06-18', qtyTon: 60 }])
  })

  it('keeps the same ISO-week balance for a date in one-day and longer queries', async () => {
    const oneDayPeriod: SupplyDemandPeriod[] = [
      { key: 'day', label: '当日', start: '2026-06-18', end: '2026-06-18' },
    ]
    const shortPool = await createTestPool()
    const shortDataset = await loadSupplyDemandDataset(shortPool, query({
      planModel: 'iso_week_linear', from: '2026-06-18', to: '2026-06-18',
    }), oneDayPeriod, '2026-06-15')
    const longPool = await createTestPool()
    const longDataset = await loadSupplyDemandDataset(longPool, query({
      planModel: 'iso_week_linear', from: '2026-06-18', to: '2026-06-21',
    }), oneDayPeriod, '2026-06-15')
    const shortCell = shortDataset.rows.find((row) => row.rowKey === 'PROD-1::WH-1')!.cells.day
    const longCell = longDataset.rows.find((row) => row.rowKey === 'PROD-1::WH-1')!.cells.day

    expect(shortCell).toMatchObject({
      openingBalanceQtyTon: 50,
      uncoveredPlannedQtyTon: 60,
      projectedBalanceQtyTon: -10,
    })
    expect(shortCell).toEqual(longCell)
  })

  it('does not apply the legacy 300-row truncation', async () => {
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
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await pool.query(`insert into warehouses
      (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
      values ('WH-1', 'W001', '测试仓', '测试港', '华东', '星双耀港口大仓', 'active')`)
    const products = Array.from({ length: 301 }, (_, index) => {
      const suffix = String(index).padStart(3, '0')
      return `('PROD-${suffix}', 'P${suffix}', '产品${suffix}', '测试', '10kg/箱', 0.01, 'active')`
    }).join(',')
    await pool.query(`insert into products
      (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
      values ${products}`)
    const oneDay = [{ key: 'day', label: '当日', start: '2026-06-15', end: '2026-06-15' }]

    const dataset = await loadSupplyDemandDataset(pool, query({
      from: '2026-06-15',
      to: '2026-06-15',
      customerIds: [],
      includeEmpty: true,
    }), oneDay, '2026-06-15')

    expect(dataset.rows).toHaveLength(301)
    expect(dataset.rows.every((row) => row.dataStatus === 'no_records')).toBe(true)
  })
})
