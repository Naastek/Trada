// Disposable local acceptance fixture for the supply-demand table. It never opens a real database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createMockFeishuBitableClient } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { addDays, dateOnly, getIsoWeek, today } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { loadSupplyDemandDataset } from '../server/modules/inspection/supplyDemandDataset.js'
import { buildSupplyDemandPeriods } from '../server/modules/inspection/supplyDemandQuery.js'
import type { SupplyDemandQuery } from '../server/modules/inspection/supplyDemandTypes.js'

const allowedEnvironments = new Set(['development', 'test'])
if (!allowedEnvironments.has(process.env.NODE_ENV ?? '')) {
  throw new Error('供需表验收 fixture 只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('供需表验收 fixture 只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const apiPort = 3294
const webPort = 5294
const demoPrefix = 'TABLE-DEMO'
const args = new Set(process.argv.slice(2))
const verifyOnly = args.has('--verify-fixture')
const scaleArgument = process.argv.find((argument) => argument.startsWith('--scale-combinations='))
const scaleCombinations = scaleArgument ? Number(scaleArgument.slice('--scale-combinations='.length)) : 0
if (!Number.isInteger(scaleCombinations) || scaleCombinations < 0 || scaleCombinations > 10_000) {
  throw new Error('--scale-combinations 必须是 0 到 10000 的整数')
}

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult() {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

function isReadOnlySql(text: string) {
  return /^(?:select|with|show|explain)\b/i.test(text.trim())
}

/**
 * pg-mem cannot provide PostgreSQL snapshot evidence. This adapter does retain
 * the production read-only transaction protocol so the table query's wrapper
 * can run locally without weakening it. PostgreSQL validation remains required.
 */
function createDisposablePool() {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error(`fixture only supports to_char(..., 'YYYY-MM-DD'), received ${format}`)
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()

  const pool: DisposablePool = {
    query: (text, values) => adapterPool.query(text, values),
    connect: async (): Promise<TransactionClient> => {
      const client = await adapterPool.connect()
      let readOnly = false
      let finished = false
      return {
        query: async (text, values) => {
          const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase()
          if (normalized === 'begin isolation level repeatable read read only') {
            readOnly = true
            return emptyResult() as never
          }
          if (normalized === 'commit' || normalized === 'rollback') {
            finished = true
            return emptyResult() as never
          }
          if (readOnly && !isReadOnlySql(text)) {
            throw new Error('TABLE-DEMO read-only snapshot rejected a write')
          }
          return client.query(text, values)
        },
        release: () => {
          if (!finished) finished = true
          client.release()
        },
      }
    },
    end: () => adapterPool.end(),
  }
  return { pool, db }
}

function parseScalar(value: unknown) {
  return Number(String(value ?? '').replaceAll(/[()]/g, ''))
}

async function insertFixture(pool: DisposablePool) {
  const businessDay = today()
  const d = (days: number) => addDays(businessDay, days)
  // Weekly schedule rows must land on Sunday, even when acceptance runs midweek.
  const firstCandidate = d(6)
  const weekArrival = addDays(firstCandidate, (7 - new Date(`${firstCandidate}T00:00:00Z`).getUTCDay()) % 7)
  const futureArrival = addDays(weekArrival, 21)
  const weekly = getIsoWeek(weekArrival)
  const nextWeekly = getIsoWeek(futureArrival)

  await pool.query(`insert into parameters (key, value_json, label, category) values
    ('demand_consumption_lookback_days', '30'::jsonb, '消耗速率回看天数', 'inventory'),
    ('safety_stock_ratio', '10'::jsonb, '默认安全库存比例', 'inventory')`)
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO-AUTH-ADMIN', 'table-demo-admin', 'TABLE-DEMO 管理员', 'admin', $1),
    ('TABLE-DEMO-USER-READONLY', 'TABLE-DEMO-AUTH-READONLY', 'table-demo-readonly', 'TABLE-DEMO 受限只读用户', 'dashboard_viewer', $1)`,
  [randomBytes(32).toString('hex')])
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-A', 'TABLE-DEMO 客户甲'),
    ('TABLE-DEMO-CUSTOMER-B', 'TABLE-DEMO-B', 'TABLE-DEMO 客户乙')`)
  await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values
    ('TABLE-DEMO-SCOPE-A', 'TABLE-DEMO-USER-READONLY', 'TABLE-DEMO-CUSTOMER-A')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('TABLE-DEMO-SKU-A', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO 产品甲：跨期断货恢复', 'TABLE-DEMO 系列', '16kg/箱', '箱', 16, 'kg', 16, 62.5, 'active'),
    ('TABLE-DEMO-SKU-B', 'TABLE-DEMO-SKU-B', 'TABLE-DEMO 产品乙：零库存', 'TABLE-DEMO 系列', '12kg/箱', '箱', 12, 'kg', 12, 83.333, 'active'),
    ('TABLE-DEMO-SKU-C', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO 产品丙：资料缺失', 'TABLE-DEMO 独立系列', '20kg/箱', '箱', 20, 'kg', 20, 50, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('TABLE-DEMO-WH-EAST', 'TABLE-DEMO-EAST', 'TABLE-DEMO 华东港口大仓', '上海港', '华东', '港口大仓', 'active'),
    ('TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SOUTH', 'TABLE-DEMO 华南港口大仓', '深圳港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('TABLE-DEMO-BIND-A1', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-CUSTOMER-A'),
    ('TABLE-DEMO-BIND-B1', 'TABLE-DEMO-SKU-B', 'TABLE-DEMO-CUSTOMER-A'),
    ('TABLE-DEMO-BIND-A2', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-CUSTOMER-B'),
    ('TABLE-DEMO-BIND-C2', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO-CUSTOMER-B')`)

  // A has allocated and frozen stock. B is a true zero (not missing). C intentionally has no inventory fact.
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, update_time, status) values
    ('TABLE-DEMO-INV-A-EAST', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 42, 24, 10, 8, 4, $1, 'TABLE-DEMO 盘点', $2, 'normal'),
    ('TABLE-DEMO-INV-B-SOUTH', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 0, 0, 0, 0, 0, $1, 'TABLE-DEMO 盘点', $2, 'normal')`,
  [businessDay, `${businessDay}T02:00:00Z`])
  await pool.query(`insert into inventory_snapshots
    (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, snapshot_at, source, operator_id, reason) values
    ('TABLE-DEMO-SNAPSHOT-A-EAST', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 42, 10, 8, 4, $1, $2, 'TABLE-DEMO 盘点', 'TABLE-DEMO-USER-ADMIN', '演示分配与冻结库存')`,
  [businessDay, `${businessDay}T02:00:00Z`])

  // These plans are deliberately future-facing; product A runs out before the real weekly arrival and recovers after it.
  const plans = [
    ['TABLE-DEMO-PLAN-A-EAST', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-WH-EAST', d(1), d(30), 90, 5_625],
    ['TABLE-DEMO-PLAN-B-SOUTH', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-SKU-B', 'TABLE-DEMO-WH-SOUTH', d(1), d(30), 36, 3_000],
    ['TABLE-DEMO-PLAN-C-SOUTH', 'TABLE-DEMO-CUSTOMER-B', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO-WH-SOUTH', d(8), d(37), 30, 1_500],
  ] as const
  for (const [id, customerId, productId, warehouseId, start, end, qty, boxes] of plans) {
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status, feishu_record_id, created_by)
      values ($1, $2, $3, $4, $5, $6, $7, 100, 100, $6, 0, 'TABLE-DEMO fixture', 'active', $8, 'TABLE-DEMO-USER-ADMIN')`,
    [id, customerId, productId, start, end, qty, boxes, `${id}-FEISHU-PLAN`])
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
      values ($1, $2, $3, $4, $5, $6, $7, $6, $7, 0)`,
    [`${id}-SPLIT`, id, customerId, warehouseId, productId, qty, boxes])
  }
  // Distinct Feishu record IDs prove separate dated orders are neither collapsed nor contact external Feishu.
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, created_by, remark) values
    ('TABLE-DEMO-ORDER-A-D2', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', $1, 12, 750, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-A-D2', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书订单：加速断货'),
    ('TABLE-DEMO-ORDER-A-D2-EXTRA', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', $1, 18, 1125, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-A-D2-EXTRA', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书订单：同日独立订单，确保到货前断货'),
    ('TABLE-DEMO-ORDER-A-D9', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', $2, 8, 500, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-A-D9', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书订单：到货后需求'),
    ('TABLE-DEMO-ORDER-B-D4', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', $3, 4.8, 400, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-B-D4', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书订单：零库存风险')`,
  [d(2), d(9), d(4)])

  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings, ignored_sheet_names, created_by)
    values ('TABLE-DEMO-SHIPMENT-TEMPLATE', 'TABLE-DEMO 周到货模板', true, 'ignore', '{}'::jsonb, '仓库', '数量', 2, 'ton', '{}'::jsonb, '[]'::jsonb, 'TABLE-DEMO-USER-ADMIN')`)
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by, confirmed_at)
    values ('TABLE-DEMO-WEEKLY-SNAPSHOT', $1, $2, 'TABLE-DEMO-SHIPMENT-TEMPLATE', 'TABLE-DEMO 周到货模板', $3::jsonb, 'table-demo-weekly-arrival', true, 'TABLE-DEMO-USER-ADMIN', $4)`,
  [businessDay, weekly.isoYear, JSON.stringify({ source: 'TABLE-DEMO', kind: 'weekly-arrival' }), `${businessDay}T03:00:00Z`])
  await pool.query(`insert into shipment_schedule_lines
    (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name) values
    ('TABLE-DEMO-WEEKLY-A-EAST', 'TABLE-DEMO-WEEKLY-SNAPSHOT', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-WH-EAST', 80, $1, $2, $3, 'TABLE-DEMO 周到货', 4, 'D'),
    ('TABLE-DEMO-WEEKLY-C-SOUTH', 'TABLE-DEMO-WEEKLY-SNAPSHOT', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO-WH-SOUTH', 20, $4, $5, $6, 'TABLE-DEMO 周到货', 5, 'E')`,
  [weekly.isoYear, weekly.isoWeek, weekArrival, nextWeekly.isoYear, nextWeekly.isoWeek, futureArrival])

  await pool.query(`insert into calculation_runs (id, triggered_by, created_at, summary_json) values
    ('TABLE-DEMO-CALC-STALE', 'TABLE-DEMO-USER-ADMIN', $1, $2::jsonb)`,
  [`${d(-3)}T00:00:00Z`, JSON.stringify({ fixture: demoPrefix, freshness: 'stale' })])
  await pool.query(`insert into alerts
    (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status, created_at) values
    ('TABLE-DEMO-ALERT-DATE-UNKNOWN-DAILY', 'TABLE-DEMO-CALC-STALE', 'daily_linear', 'shipment_delay', 'P1', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 20, null, 'TABLE-DEMO 日期待确认：仅有已登记的船期延误，不推定到港日', '请在原预警流程确认日期', 'open', $1),
    ('TABLE-DEMO-ALERT-OPEN-DAILY', 'TABLE-DEMO-CALC-STALE', 'daily_linear', 'inventory_runway', 'P0', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 4.8, $2, 'TABLE-DEMO 零库存且存在未来订单', '请在补货队列确认处置', 'open', $1),
    ('TABLE-DEMO-ALERT-COMPLETED-DAILY', 'TABLE-DEMO-CALC-STALE', 'daily_linear', 'inventory_runway', 'P2', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 3, $3, 'TABLE-DEMO 已处理历史预警', '保留审计记录', 'completed', $1),
    ('TABLE-DEMO-ALERT-DATE-UNKNOWN-ISO', 'TABLE-DEMO-CALC-STALE', 'iso_week_linear', 'shipment_delay', 'P1', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 20, null, 'TABLE-DEMO 日期待确认：仅有已登记的船期延误，不推定到港日', '请在原预警流程确认日期', 'open', $1),
    ('TABLE-DEMO-ALERT-OPEN-ISO', 'TABLE-DEMO-CALC-STALE', 'iso_week_linear', 'inventory_runway', 'P0', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 4.8, $2, 'TABLE-DEMO 零库存且存在未来订单', '请在补货队列确认处置', 'open', $1),
    ('TABLE-DEMO-ALERT-COMPLETED-ISO', 'TABLE-DEMO-CALC-STALE', 'iso_week_linear', 'inventory_runway', 'P2', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 3, $3, 'TABLE-DEMO 已处理历史预警', '保留审计记录', 'completed', $1)`,
  [`${d(-2)}T02:00:00Z`, d(4), d(1)])

  if (scaleCombinations) {
    const warehouseCount = 10
    const productCount = Math.ceil(scaleCombinations / warehouseCount)
    await pool.query(`insert into customers (id, customer_code, customer_name) values ('TABLE-DEMO-CUSTOMER-SCALE', 'TABLE-DEMO-SCALE', 'TABLE-DEMO 容量客户')`)
    for (let warehouseIndex = 1; warehouseIndex <= warehouseCount; warehouseIndex += 1) {
      const id = `TABLE-DEMO-SCALE-WH-${String(warehouseIndex).padStart(2, '0')}`
      await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
        values ($1, $2, $3, '容量港', '容量区域', '港口大仓', 'active')`, [id, id, `TABLE-DEMO 容量仓 ${warehouseIndex}`])
    }
    for (let productIndex = 1; productIndex <= productCount; productIndex += 1) {
      const productId = `TABLE-DEMO-SCALE-SKU-${String(productIndex).padStart(4, '0')}`
      await pool.query(`insert into products
        (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status)
        values ($1, $1, $2, 'TABLE-DEMO 容量系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active')`, [productId, `TABLE-DEMO 容量产品 ${productIndex}`])
      await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values ($1, $2, 'TABLE-DEMO-CUSTOMER-SCALE')`, [`TABLE-DEMO-SCALE-BIND-${productIndex}`, productId])
    }
    for (let combination = 0; combination < scaleCombinations; combination += 1) {
      const warehouseId = `TABLE-DEMO-SCALE-WH-${String((combination % warehouseCount) + 1).padStart(2, '0')}`
      const productId = `TABLE-DEMO-SCALE-SKU-${String(Math.floor(combination / warehouseCount) + 1).padStart(4, '0')}`
      const id = `TABLE-DEMO-SCALE-${String(combination + 1).padStart(5, '0')}`
      await pool.query(`insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status)
        values ($1, $2, $3, 100, 100, 0, 0, 0, $4, 'TABLE-DEMO scale', 'normal')`, [id, warehouseId, productId, businessDay])
      await pool.query(`insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status, created_by)
        values ($1, 'TABLE-DEMO-CUSTOMER-SCALE', $2, $3, $4, 90, 9000, 100, 100, 90, 0, 'TABLE-DEMO scale', 'active', 'TABLE-DEMO-USER-ADMIN')`, [id, productId, d(1), d(90)])
      await pool.query(`insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
        values ($1, $2, 'TABLE-DEMO-CUSTOMER-SCALE', $3, $4, 90, 9000, 90, 9000, 0)`, [`${id}-SPLIT`, id, warehouseId, productId])
    }
  }

  return { businessDay, weekArrival, futureArrival }
}

function fixtureQuery(input: {
  businessDay: string
  end: string
  layout: SupplyDemandQuery['layout']
  planModel: SupplyDemandQuery['planModel']
}): SupplyDemandQuery {
  return {
    planModel: input.planModel,
    from: input.businessDay,
    to: input.end,
    mode: 'custom',
    horizonEnds: [7, 30, 90],
    customEnds: [input.end],
    layout: input.layout,
    customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false,
    filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [], pageSize: 100,
  }
}

async function verifyTableLayouts(pool: DisposablePool, fixture: { businessDay: string; weekArrival: string }) {
  for (const [planModel, layout] of [
    ['iso_week_linear', 'wide'],
    ['daily_linear', 'long'],
  ] as const) {
    const query = fixtureQuery({ businessDay: fixture.businessDay, end: fixture.weekArrival, planModel, layout })
    const dataset = await loadSupplyDemandDataset(pool, query, buildSupplyDemandPeriods(query), fixture.businessDay)
    const row = dataset.rows.find((candidate) => candidate.rowKey === 'TABLE-DEMO-SKU-A::TABLE-DEMO-WH-EAST')
    assert.ok(row, `${planModel}/${layout} must expose product A`)
    const cell = row.cells[fixture.businessDay]
    assert.ok(cell, `${planModel}/${layout} must retain its date period`)
    assert.equal(cell.intraPeriodStockoutDate, addDays(fixture.businessDay, 2))
    assert.equal((cell.projectedBalanceQtyTon ?? 0) > 0, true)
    assert.equal(row.undatedAlertCount, 1)
    assert.equal(row.alertStatuses.includes('completed'), true)
    assert.equal(dataset.alerts.filter((alert) => alert.status === 'open').length, 2)
    assert.equal(dataset.alerts.filter((alert) => alert.status === 'completed').length, 1)
  }
}

async function verifyFixture(pool: DisposablePool, fixture: Awaited<ReturnType<typeof insertFixture>>) {
  const counts = (await pool.query(`select
    (select count(*) from products where product_code like 'TABLE-DEMO%')::text as products,
    (select count(*) from warehouses where warehouse_code like 'TABLE-DEMO%')::text as warehouses,
    (select count(*) from inventories where id like 'TABLE-DEMO%')::text as inventories,
    (select count(*) from actual_pickups where id like 'TABLE-DEMO%')::text as orders,
    (select count(*) from customer_plans where id like 'TABLE-DEMO%')::text as plans,
    (select count(*) from shipment_schedule_lines where id like 'TABLE-DEMO%')::text as weekly_arrivals,
    (select count(*) from alerts where id like 'TABLE-DEMO%')::text as alerts,
    (select count(*) from alerts where id like 'TABLE-DEMO-ALERT-DATE-UNKNOWN-%' and affected_date is null)::text as undated_alerts,
    (select count(*) from alerts where id like 'TABLE-DEMO-ALERT-COMPLETED-%' and status = 'completed')::text as completed_alerts`)).rows[0] as Record<string, unknown>
  assert.equal(parseScalar(counts.products) >= 3, true)
  assert.equal(parseScalar(counts.warehouses) >= 2, true)
  assert.equal(parseScalar(counts.inventories) >= 2, true)
  assert.equal(parseScalar(counts.orders), 4)
  assert.equal(parseScalar(counts.plans) >= 3, true)
  assert.equal(parseScalar(counts.weekly_arrivals), 2)
  assert.equal(parseScalar(counts.alerts), 6)
  assert.equal(parseScalar(counts.undated_alerts), 2)
  assert.equal(parseScalar(counts.completed_alerts), 2)
  const allocatedFrozen = await pool.query(`select on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, available_qty_ton
    from inventories where id = 'TABLE-DEMO-INV-A-EAST'`)
  assert.deepEqual(allocatedFrozen.rows[0], {
    on_hand_qty_ton: 42, allocated_qty_ton: 10, frozen_qty_ton: 8, available_qty_ton: 24,
  })
  const weekly = await pool.query(`select available_date from shipment_schedule_lines where id = 'TABLE-DEMO-WEEKLY-A-EAST'`)
  assert.equal(dateOnly(weekly.rows[0]?.available_date), fixture.weekArrival)

  const snapshot = await pool.connect()
  try {
    await snapshot.query('begin isolation level repeatable read read only')
    const inside = await snapshot.query(`select count(*)::text as count from alerts where id like 'TABLE-DEMO%'`)
    assert.equal(parseScalar(inside.rows[0]?.count), 6)
    await assert.rejects(snapshot.query("update alerts set status = 'completed' where id = 'TABLE-DEMO-ALERT-OPEN-ISO'"), /read-only snapshot rejected a write/)
    await snapshot.query('commit')
  } finally {
    snapshot.release()
  }
  await verifyTableLayouts(pool, fixture)
  const plannedDays = scaleCombinations ? 90 * scaleCombinations : 90 * 3
  console.log(`TABLE-DEMO fixture verified: ${parseScalar(counts.products)} products, ${parseScalar(counts.warehouses)} warehouses, ${parseScalar(counts.orders)} future orders, ${parseScalar(counts.weekly_arrivals)} current weekly arrivals, ${parseScalar(counts.alerts)} alerts; ${plannedDays} plan-day inputs. No listener started. pg-mem preserves the read-only transaction protocol only; it is not PostgreSQL snapshot evidence.`)
}

const { pool } = createDisposablePool()
const fixture = await insertFixture(pool)
if (verifyOnly) {
  try {
    await verifyFixture(pool, fixture)
  } finally {
    await pool.end()
  }
  process.exit(0)
}

const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_supply_demand_table_demo'
const sessions = new Map([
  [adminToken, { accountId: 'TABLE-DEMO-AUTH-ADMIN', username: 'table-demo-admin', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'TABLE-DEMO-AUTH-READONLY', username: 'table-demo-readonly', isPlatformAdmin: false }],
])
const server = express()
function sessionFromRequest(request: express.Request) {
  const entries = String(request.headers.cookie ?? '').split(';').map((item) => item.trim())
  const cookie = entries.find((item) => item.startsWith(`${cookieName}=`))
  return cookie ? cookie.slice(cookieName.length + 1) : ''
}
function localLanding(title: string, body: string) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:680px;margin:48px auto;padding:0 20px;line-height:1.6"><h1>${title}</h1>${body}</body></html>`
}
// Fixture-only local launcher. It exposes only Stoka and never represents the other six apps.
server.get(['/trada', '/trada/'], (_request, response) => {
  response.type('html').send(localLanding('TABLE-DEMO 本地应用切换', '<p>此隔离验收环境只提供 Stoka 供需表，不连接真实 PassAuth 或其它应用。</p><p><a href="/api/supply-demand-demo/login">以管理员进入 Stoka</a><br><a href="/api/supply-demand-demo/login?role=readonly">以受限只读用户进入 Stoka</a></p><p><a href="/trada/login">本地登录入口</a></p>'))
})
server.get('/trada/login', (_request, response) => {
  response.type('html').send(localLanding('TABLE-DEMO 本地登录', '<p>选择一个隔离账号后将返回 Stoka 供需表。</p><p><a href="/api/supply-demand-demo/login">管理员</a><br><a href="/api/supply-demand-demo/login?role=readonly">受限只读用户</a></p><p><a href="/trada/">返回本地应用切换</a></p>'))
})
server.get('/trada/logout', (_request, response) => {
  response.type('html').send(localLanding('TABLE-DEMO 退出', '<p>此操作只清除本地内存演示会话。</p><form method="post" action="/trada/passauth/api/auth/logout"><button type="submit">退出本地会话</button></form><p><a href="/trada/stoka/">返回 Stoka</a></p>'))
})
server.get(['/trada/stoka', '/trada/stoka/'], (_request, response) => {
  response.redirect('/api/supply-demand-demo/login')
})
server.get('/api/supply-demand-demo/login', (request, response) => {
  const readonly = request.query.role === 'readonly'
  response.cookie(cookieName, readonly ? readonlyToken : adminToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=supply_demand_table')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(sessionFromRequest(request))
  if (!access) {
    response.status(401).json({ message: '请从 TABLE-DEMO 本地登录入口进入' })
    return
  }
  response.json({ account: { id: access.accountId, username: access.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.use(createApp({
  pool,
  useMemorySession: true,
  runtimeEnvironment: 'development',
  platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  feishuBitableRuntime: {
    mode: 'mock', appId: '', appSecret: '', openApiBaseUrl: 'http://127.0.0.1',
    client: createMockFeishuBitableClient(),
  },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从 TABLE-DEMO 本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))
const listener = server.listen(apiPort, '127.0.0.1', () => {
  console.log(`TABLE-DEMO 供需表 API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --config vite.supply-demand-preview.config.ts --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/supply-demand-demo/login`)
  console.log(`受限只读入口：http://127.0.0.1:${webPort}/api/supply-demand-demo/login?role=readonly`)
  console.log(`数据：${demoPrefix}- 前缀；A=分配/冻结、断货后在 ${fixture.weekArrival} 周到货恢复；B=真实零库存；C=库存资料缺失；含日期待确认、未处理和已处理预警。停止此 API 进程即精确清理全部内存数据。`)
  if (scaleCombinations) console.log(`容量模式：${scaleCombinations} 组合 × 90 天计划，供父级供需表性能验收使用。`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => listener.close(() => { void pool.end().finally(() => process.exit(0)) }))
}
