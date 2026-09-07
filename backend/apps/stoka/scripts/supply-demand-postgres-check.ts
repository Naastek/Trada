// Real PostgreSQL verification for the TABLE-DEMO supply-demand fixture. It owns exactly one labelled disposable container.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { schemaSql } from '../server/db/schemaSql.js'
import { addDays, getIsoWeek, today } from '../server/shared/dates.js'
import { getEffectivePermissionKeys, resolveCustomerIdFilter } from '../server/modules/auth/permissions.js'
import { loadSupplyDemandDataset } from '../server/modules/inspection/supplyDemandDataset.js'
import { buildSupplyDemandPeriods } from '../server/modules/inspection/supplyDemandQuery.js'
import { SupplyDemandSessions, supplyDemandResponse } from '../server/modules/inspection/supplyDemandSession.js'
import type { SupplyDemandQuery } from '../server/modules/inspection/supplyDemandTypes.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('供需表 PostgreSQL fixture 只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('供需表 PostgreSQL fixture 使用自有临时容器；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const run = randomBytes(8).toString('hex')
const owner = 'trada-supply-table-01a079d5'
const containerName = `${owner}-${run}`
const labelOwner = 'com.openai.trada.fixture-owner'
const labelRun = 'com.openai.trada.fixture-run'
const password = randomBytes(24).toString('base64url')
const exec = promisify(execFile)
let created = false
let cleaned = false

async function docker(args: string[]) {
  const result = await exec('docker', args, { maxBuffer: 1_000_000 })
  return result.stdout.trim()
}

async function assertOwnedContainer() {
  const result = await docker(['inspect', containerName])
  const record = JSON.parse(result) as Array<{ Config?: { Labels?: Record<string, string> } }>
  const labels = record[0]?.Config?.Labels
  if (labels?.[labelOwner] !== owner || labels[labelRun] !== run) {
    throw new Error(`refusing cleanup: ${containerName} ownership labels do not match this run`)
  }
}

async function cleanup() {
  if (cleaned || !created) return
  cleaned = true
  await assertOwnedContainer()
  await docker(['rm', '-f', containerName])
  const leftovers = await docker(['ps', '-a', '--filter', `label=${labelRun}=${run}`, '--format', '{{.Names}}'])
  if (leftovers) throw new Error(`cleanup left owned Docker resources: ${leftovers}`)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void cleanup().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
  })
}

function query(overrides: Partial<SupplyDemandQuery> = {}): SupplyDemandQuery {
  const businessDate = today()
  return {
    planModel: 'daily_linear', from: businessDate, to: addDays(businessDate, 89), mode: 'day',
    horizonEnds: [7, 30, 90], customEnds: [], layout: 'long', customerIds: [], productIds: [], warehouseIds: [],
    includeEmpty: false, filter: null, periodFilter: null, sort: [{ field: 'currentInventoryQtyTon', direction: 'desc' }],
    groupBy: ['warehouseName'], groupSort: [], pageSize: 50, ...overrides,
  }
}

function valuesSql(rows: unknown[][], start = 1) {
  let parameter = start
  const sql = rows.map((row) => `(${row.map(() => `$${parameter++}`).join(', ')})`).join(', ')
  const values = rows.flat()
  return { sql, values }
}

async function insertBatches(pool: Pool, prefix: string, columns: string, rows: unknown[][], batchSize = 250) {
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize)
    const statement = valuesSql(batch)
    await pool.query(`insert into ${prefix} (${columns}) values ${statement.sql}`, statement.values)
  }
}

async function seedBase(pool: Pool) {
  const businessDate = today()
  const d = (days: number) => addDays(businessDate, days)
  const weeklyDate = d(6)
  const weekly = getIsoWeek(weeklyDate)
  await pool.query(schemaSql)
  await pool.query(`insert into parameters (key, value_json, label, category) values
    ('demand_consumption_lookback_days', '30'::jsonb, '消耗速率回看天数', 'inventory'),
    ('safety_stock_ratio', '10'::jsonb, '默认安全库存比例', 'inventory')`)
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO-AUTH-ADMIN', 'table-demo-admin', 'TABLE-DEMO 管理员', 'admin', 'fixture'),
    ('TABLE-DEMO-USER-READONLY', 'TABLE-DEMO-AUTH-READONLY', 'table-demo-readonly', 'TABLE-DEMO 受限只读用户', 'dashboard_viewer', 'fixture')`)
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-A', 'TABLE-DEMO 客户甲'),
    ('TABLE-DEMO-CUSTOMER-B', 'TABLE-DEMO-B', 'TABLE-DEMO 客户乙')`)
  await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values
    ('TABLE-DEMO-SCOPE-A', 'TABLE-DEMO-USER-READONLY', 'TABLE-DEMO-CUSTOMER-A')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status) values
    ('TABLE-DEMO-SKU-A', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO 产品甲', 'TABLE-DEMO 系列', '16kg/箱', 16, 62.5, 'active'),
    ('TABLE-DEMO-SKU-B', 'TABLE-DEMO-SKU-B', 'TABLE-DEMO 产品乙', 'TABLE-DEMO 系列', '12kg/箱', 12, 83.333, 'active'),
    ('TABLE-DEMO-SKU-C', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO 产品丙', 'TABLE-DEMO 独立系列', '20kg/箱', 20, 50, 'active')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('TABLE-DEMO-WH-EAST', 'TABLE-DEMO-EAST', 'TABLE-DEMO 华东港口大仓', '上海港', '华东', '港口大仓', 'active'),
    ('TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SOUTH', 'TABLE-DEMO 华南港口大仓', '深圳港', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('TABLE-DEMO-BIND-A1', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-CUSTOMER-A'),
    ('TABLE-DEMO-BIND-B1', 'TABLE-DEMO-SKU-B', 'TABLE-DEMO-CUSTOMER-A'),
    ('TABLE-DEMO-BIND-A2', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-CUSTOMER-B'),
    ('TABLE-DEMO-BIND-C2', 'TABLE-DEMO-SKU-C', 'TABLE-DEMO-CUSTOMER-B')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status) values
    ('TABLE-DEMO-INV-A-EAST', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 42, 24, 10, 8, 4, $1, 'TABLE-DEMO fixture', 'normal'),
    ('TABLE-DEMO-INV-B-SOUTH', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 0, 0, 0, 0, 0, $1, 'TABLE-DEMO fixture', 'normal')`, [businessDate])
  await pool.query(`insert into customer_plans
    (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status, created_by) values
    ('TABLE-DEMO-PLAN-A', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-SKU-A', $1, $2, 90, 5625, 100, 100, 90, 0, 'TABLE-DEMO fixture', 'active', 'TABLE-DEMO-USER-ADMIN'),
    ('TABLE-DEMO-PLAN-B', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-SKU-B', $1, $2, 36, 3000, 100, 100, 36, 0, 'TABLE-DEMO fixture', 'active', 'TABLE-DEMO-USER-ADMIN'),
    ('TABLE-DEMO-PLAN-C', 'TABLE-DEMO-CUSTOMER-B', 'TABLE-DEMO-SKU-C', $1, $2, 30, 1500, 100, 100, 30, 0, 'TABLE-DEMO fixture', 'active', 'TABLE-DEMO-USER-ADMIN')`, [d(1), d(90)])
  await pool.query(`insert into customer_plan_splits
    (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton) values
    ('TABLE-DEMO-PLAN-A-SPLIT', 'TABLE-DEMO-PLAN-A', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 90, 5625, 90, 5625, 0),
    ('TABLE-DEMO-PLAN-B-SPLIT', 'TABLE-DEMO-PLAN-B', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 36, 3000, 36, 3000, 0),
    ('TABLE-DEMO-PLAN-C-SPLIT', 'TABLE-DEMO-PLAN-C', 'TABLE-DEMO-CUSTOMER-B', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-C', 30, 1500, 30, 1500, 0)`)
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id, created_by, remark) values
    ('TABLE-DEMO-ORDER-A-D2', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', $1, 12, 750, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-A-D2', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书来源订单'),
    ('TABLE-DEMO-ORDER-A-D9', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', $2, 8, 500, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-A-D9', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书来源订单'),
    ('TABLE-DEMO-ORDER-B-D4', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', $3, 4.8, 400, 'posted', 'feishu_bitable', 'TABLE-DEMO-FEISHU-ORDER-B-D4', 'TABLE-DEMO-USER-ADMIN', 'TABLE-DEMO 飞书来源订单')`, [d(2), d(9), d(4)])
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings, ignored_sheet_names, created_by)
    values ('TABLE-DEMO-SHIPMENT-TEMPLATE', 'TABLE-DEMO 周到货模板', true, 'ignore', '{}'::jsonb, '仓库', '数量', 2, 'ton', '{}'::jsonb, '[]'::jsonb, 'TABLE-DEMO-USER-ADMIN')`)
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ('TABLE-DEMO-WEEKLY-SNAPSHOT', $1, $2, 'TABLE-DEMO-SHIPMENT-TEMPLATE', 'TABLE-DEMO 周到货模板', '{}'::jsonb, 'table-demo-weekly', true, 'TABLE-DEMO-USER-ADMIN')`, [businessDate, weekly.isoYear])
  await pool.query(`insert into shipment_schedule_lines
    (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
    values ('TABLE-DEMO-WEEKLY-A-EAST', 'TABLE-DEMO-WEEKLY-SNAPSHOT', 'TABLE-DEMO-SKU-A', 'TABLE-DEMO-WH-EAST', 80, $1, $2, $3, 'TABLE-DEMO 周到货', 4, 'D')`, [weekly.isoYear, weekly.isoWeek, weeklyDate])
  await pool.query(`insert into calculation_runs (id, triggered_by, summary_json) values ('TABLE-DEMO-CALC', 'TABLE-DEMO-USER-ADMIN', '{}'::jsonb)`)
  await pool.query(`insert into alerts
    (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status) values
    ('TABLE-DEMO-ALERT-DATE-UNKNOWN', 'TABLE-DEMO-CALC', 'daily_linear', 'shipment_delay', 'P1', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 20, null, 'TABLE-DEMO 日期待确认', '确认日期', 'open'),
    ('TABLE-DEMO-ALERT-OPEN', 'TABLE-DEMO-CALC', 'daily_linear', 'inventory_runway', 'P0', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-SOUTH', 'TABLE-DEMO-SKU-B', 4.8, $1, 'TABLE-DEMO 未处理', '处理预警', 'open'),
    ('TABLE-DEMO-ALERT-COMPLETED', 'TABLE-DEMO-CALC', 'daily_linear', 'inventory_runway', 'P2', 'TABLE-DEMO-CUSTOMER-A', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SKU-A', 3, $2, 'TABLE-DEMO 已处理', '保留审计', 'completed')`, [d(4), d(1)])
  return { businessDate, weeklyDate }
}

async function seedCapacity(pool: Pool, combinations: number, days: number, businessDate: string) {
  const warehouseCount = 10
  const productCount = Math.ceil(combinations / warehouseCount)
  await pool.query(`insert into customers (id, customer_code, customer_name) values ('TABLE-DEMO-CAPACITY-CUSTOMER', 'TABLE-DEMO-CAPACITY', 'TABLE-DEMO 容量客户')`)
  await insertBatches(pool, 'warehouses', 'id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status', Array.from({ length: warehouseCount }, (_, index) => {
    const id = `TABLE-DEMO-CAPACITY-WH-${String(index + 1).padStart(2, '0')}`
    return [id, id, `TABLE-DEMO 容量仓 ${index + 1}`, '容量港', '容量', '港口大仓', 'active']
  }))
  await insertBatches(pool, 'products', 'id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status', Array.from({ length: productCount }, (_, index) => {
    const id = `TABLE-DEMO-CAPACITY-SKU-${String(index + 1).padStart(5, '0')}`
    return [id, id, `TABLE-DEMO 容量产品 ${index + 1}`, 'TABLE-DEMO 容量系列', '10kg/箱', 10, 100, 'active']
  }))
  await insertBatches(pool, 'product_customer_bindings', 'id, product_id, customer_id', Array.from({ length: productCount }, (_, index) => [
    `TABLE-DEMO-CAPACITY-BIND-${index + 1}`, `TABLE-DEMO-CAPACITY-SKU-${String(index + 1).padStart(5, '0')}`, 'TABLE-DEMO-CAPACITY-CUSTOMER',
  ]))
  const inventories: unknown[][] = [], plans: unknown[][] = [], splits: unknown[][] = []
  for (let index = 0; index < combinations; index += 1) {
    const suffix = String(index + 1).padStart(5, '0')
    const productId = `TABLE-DEMO-CAPACITY-SKU-${String(Math.floor(index / warehouseCount) + 1).padStart(5, '0')}`
    const warehouseId = `TABLE-DEMO-CAPACITY-WH-${String((index % warehouseCount) + 1).padStart(2, '0')}`
    const id = `TABLE-DEMO-CAPACITY-${suffix}`
    inventories.push([id, warehouseId, productId, 100, 100, 0, 0, 0, businessDate, 'TABLE-DEMO capacity', 'normal'])
    plans.push([id, 'TABLE-DEMO-CAPACITY-CUSTOMER', productId, addDays(businessDate, 1), addDays(businessDate, days), 90, 9000, 100, 100, 90, 0, 'TABLE-DEMO capacity', 'active', 'TABLE-DEMO-USER-ADMIN'])
    splits.push([`${id}-SPLIT`, id, 'TABLE-DEMO-CAPACITY-CUSTOMER', warehouseId, productId, 90, 9000, 90, 9000, 0])
  }
  await insertBatches(pool, 'inventories', 'id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status', inventories)
  await insertBatches(pool, 'customer_plans', 'id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status, created_by', plans)
  await insertBatches(pool, 'customer_plan_splits', 'id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton', splits)
}

async function verifyDefault(pool: Pool, businessDate: string) {
  const readonly = { id: 'TABLE-DEMO-USER-READONLY', username: 'table-demo-readonly', displayName: 'TABLE-DEMO 受限只读用户', role: 'dashboard_viewer' as const }
  const permissions = await getEffectivePermissionKeys(pool, readonly)
  assert.equal(permissions.includes('workbench.full_matrix.read'), true)
  assert.deepEqual(await resolveCustomerIdFilter(pool, readonly, undefined), ['TABLE-DEMO-CUSTOMER-A'])
  const scoped = query({ customerIds: ['TABLE-DEMO-CUSTOMER-A'] })
  const periods = buildSupplyDemandPeriods(scoped)
  const dataset = await loadSupplyDemandDataset(pool, scoped, periods, businessDate)
  assert.equal(dataset.rows.some((row) => row.rowKey === 'TABLE-DEMO-SKU-A::TABLE-DEMO-WH-EAST'), true)
  assert.equal(dataset.sources.some((source) => source.kind === 'order'), true)
  assert.equal(dataset.sources.some((source) => source.kind === 'plan'), true)
  assert.equal(dataset.sources.some((source) => source.kind === 'inbound'), true)
  assert.equal(dataset.alerts.some((alert) => alert.id === 'TABLE-DEMO-ALERT-DATE-UNKNOWN' && alert.affectedDate === null), true)
  assert.equal(dataset.alerts.some((alert) => alert.id === 'TABLE-DEMO-ALERT-COMPLETED' && alert.status === 'completed'), true)
  assert.equal(dataset.sources.some((source) => source.customerId === 'TABLE-DEMO-CUSTOMER-B'), false)
}

async function verifySnapshot(pool: Pool, businessDate: string) {
  const read = await pool.connect()
  try {
    const snapshotQuery = query({ includeEmpty: false })
    const periods = buildSupplyDemandPeriods(snapshotQuery)
    await read.query('begin isolation level repeatable read read only')
    const first = await loadSupplyDemandDataset(read, snapshotQuery, periods, businessDate)
    const firstCount = first.rows.length
    await pool.query(`insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
      values ('TABLE-DEMO-SNAPSHOT-SKU', 'TABLE-DEMO-SNAPSHOT-SKU', 'TABLE-DEMO 快照后写入产品', 'TABLE-DEMO', '10kg/箱', 10, 100, 'active')`)
    await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_source, status)
      values ('TABLE-DEMO-SNAPSHOT-INV', 'TABLE-DEMO-WH-EAST', 'TABLE-DEMO-SNAPSHOT-SKU', 1, 1, 0, 0, 0, $1, 'TABLE-DEMO snapshot', 'normal')`, [businessDate])
    const inside = await loadSupplyDemandDataset(read, snapshotQuery, periods, businessDate)
    assert.equal(inside.rows.length, firstCount)
    await read.query('commit')
    const after = await loadSupplyDemandDataset(pool, snapshotQuery, periods, businessDate)
    assert.equal(after.rows.length, firstCount + 1)
  } catch (error) {
    try { await read.query('rollback') } catch { /* transaction may have committed */ }
    throw error
  } finally { read.release() }
}

async function measureCapacity(pool: Pool, combinations: number, days: number, businessDate: string) {
  const started = performance.now()
  await seedCapacity(pool, combinations, days, businessDate)
  const seededMs = performance.now() - started
  const input = query({ to: addDays(businessDate, days - 1), mode: 'day', pageSize: 100,
    filter: { kind: 'rule', field: 'currentInventoryQtyTon', op: 'gte', value: 0 }, groupBy: ['warehouseName'] })
  const periods = buildSupplyDemandPeriods(input)
  const loadedAt = performance.now()
  const dataset = await loadSupplyDemandDataset(pool, input, periods, businessDate)
  const loadedMs = performance.now() - loadedAt
  const sessions = new SupplyDemandSessions(() => Date.now(), 2_000_000)
  const materializedAt = performance.now()
  const session = sessions.create(dataset, input, `performance-${combinations}-${days}`)
  const first = supplyDemandResponse(session)
  const second = supplyDemandResponse(session, first.nextCursor ?? undefined)
  const materializedMs = performance.now() - materializedAt
  assert.equal(dataset.rows.length, combinations + 3) // Three base TABLE-DEMO records plus the exact capacity combinations.
  // Long layout materializes one item per date. The explicit numeric filter excludes the one missing-inventory base row.
  assert.equal(first.totalRecords, (combinations + 2) * days)
  assert.equal(first.items.length, 100)
  assert.equal(second.page, 2)
  return { combinations, days, rows: dataset.rows.length, periods: periods.length, seededMs: Math.round(seededMs), loadMs: Math.round(loadedMs), filterPaginationMs: Math.round(materializedMs) }
}

async function main() {
  // Cleanup is registered before resource creation; all Docker writes use this run's unique name and labels.
  const image = process.env.STOKA_SUPPLY_DEMAND_POSTGRES_IMAGE ?? 'postgres:17-alpine'
  await docker(['run', '-d', '--name', containerName, '--label', `${labelOwner}=${owner}`, '--label', `${labelRun}=${run}`,
    '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=512m', '-e', 'POSTGRES_USER=table_demo', '-e', `POSTGRES_PASSWORD=${password}`,
    '-e', 'POSTGRES_DB=table_demo', '-p', '127.0.0.1::5432', image])
  created = true
  await assertOwnedContainer()
  const portText = await docker(['port', containerName, '5432/tcp'])
  const match = /127\.0\.0\.1:(\d+)/.exec(portText)
  if (!match) throw new Error(`could not resolve ${containerName} loopback port`)
  const pool = new Pool({ host: '127.0.0.1', port: Number(match[1]), user: 'table_demo', password, database: 'table_demo', max: 6 })
  try {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try { await pool.query('select 1'); break } catch (error) {
        if (attempt === 39) throw error
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
    const { businessDate } = await seedBase(pool)
    await verifyDefault(pool, businessDate)
    await verifySnapshot(pool, businessDate)
    const results = []
    for (const [combinations, days] of [[1000, 90], [1000, 365], [10_000, 90]] as const) {
      // Each case receives a new schema to keep its capacity input exact and avoid accidental accumulation.
      await pool.query('drop schema public cascade; create schema public; grant all on schema public to table_demo')
      const seed = await seedBase(pool)
      results.push(await measureCapacity(pool, combinations, days, seed.businessDate))
    }
    console.log(JSON.stringify({ owner, run, engine: 'postgres', snapshot: 'repeatable read read only', results }, null, 2))
  } finally {
    await pool.end()
  }
}

try {
  await main()
} finally {
  await cleanup()
}
