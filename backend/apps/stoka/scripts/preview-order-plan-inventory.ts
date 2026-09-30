import { createCurrentFeishuOrderFixture, createCurrentFeishuPlanFixture, installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../tests/fixtures/feishuSource.js'
import { installCurrentFeishuInventorySource } from '../tests/fixtures/feishuInventorySource.js'
// Disposable local acceptance fixture for the shared order / plan / inventory views.
// It creates only an in-memory pg-mem database and never opens a configured database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import express from 'express'
import { newDb } from 'pg-mem'
import request from 'supertest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { createCustomerOrder, listOrderCoverageOrders } from '../server/modules/actualPickup/actualPickupService.js'
import { createCustomerPlan, expandPlanSupplyDemands, listPlanSupplyInputs } from '../server/modules/customerPlan/customerPlanService.js'
import { loadCurrentFeishuSourceKeys } from '../server/modules/feishuBitable/feishuBitableSettings.js'
import { getDynamicInventory } from '../server/modules/inspection/dynamicInventoryService.js'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from '../server/modules/inspection/inspectionService.js'
import { monthlyPlanProgress } from '../server/modules/inspection/monthlyPlanProgress.js'
import { getMatrixRiskBadges } from '../server/modules/inspection/matrixRiskBadges.js'
import { addDays, stokaBusinessDate } from '../server/shared/dates.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
  throw new Error('订单/计划/库存演示只允许显式 NODE_ENV=development/test')
}
if (process.env.DATABASE_URL) {
  throw new Error('订单/计划/库存演示只使用临时内存数据库；请移除 DATABASE_URL，禁止连接已有业务数据库')
}

const args = new Set(process.argv.slice(2))
const apiPort = Number(process.env.STOKA_ORDER_PLAN_DEMO_API_PORT ?? 3231)
const webPort = Number(process.env.STOKA_ORDER_PLAN_DEMO_WEB_PORT ?? 5231)
if (![apiPort, webPort].every((port) => Number.isInteger(port) && port > 1023 && port <= 65535)) {
  throw new Error('ORDER-PLAN-DEMO ports must be integers between 1024 and 65535')
}

type DisposablePool = Queryable & TransactionCapable & { end: () => Promise<void> }

function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}

/** pg-mem does not implement transactional rollback.  The adapter serializes
 * access and restores a snapshot, keeping this fixture's transaction contract
 * close to the application pool without ever persisting data. */
function createDisposablePool() {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date) => value.toISOString().slice(0, 10),
  })
  db.public.none(schemaSql)
  // pg-mem does not maintain these partial indexes after source tagging. Match
  // the integration fixture adapter so detail reads see the same synthetic rows.
  db.public.none('drop index if exists idx_customer_plans_feishu_record_id')
  db.public.none('drop index if exists idx_actual_pickups_feishu_record_id')
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  let queue: Promise<void> = Promise.resolve()
  async function acquire() {
    const previous = queue
    let unlock!: () => void
    queue = new Promise<void>((resolve) => { unlock = resolve })
    await previous
    return unlock
  }
  const pool: DisposablePool = {
    query: async (text, values) => {
      const unlock = await acquire()
      try { return await adapterPool.query(text, values) } finally { unlock() }
    },
    connect: async (): Promise<TransactionClient> => {
      let snapshot: ReturnType<typeof db.backup> | undefined
      let unlock: (() => void) | undefined
      const finish = (rollback: boolean) => {
        try { if (rollback) snapshot?.restore() } finally {
          snapshot = undefined
          unlock?.()
          unlock = undefined
        }
      }
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const sql = text.trim().toLowerCase()
          if (/^begin\b/.test(sql)) {
            if (snapshot) throw new Error('ORDER-PLAN-DEMO transaction already active')
            unlock = await acquire()
            try { snapshot = db.backup() } catch (error) { finish(false); throw error }
            return emptyResult<T>()
          }
          if (sql === 'commit' || sql === 'rollback') {
            finish(sql === 'rollback')
            return emptyResult<T>()
          }
          return snapshot ? adapterPool.query(text, values) : pool.query<T>(text, values)
        },
        release: () => { finish(true) },
      }
    },
    end: async () => { await queue; await adapterPool.end() },
  }
  return { pool }
}

function monthEnd(monthStart: string) {
  const next = new Date(`${monthStart}T00:00:00.000Z`)
  next.setUTCMonth(next.getUTCMonth() + 1)
  return addDays(next.toISOString().slice(0, 10), -1)
}

function rounded(value: number) {
  return Number(value.toFixed(3))
}

const observationDate = stokaBusinessDate()
const monthStart = `${observationDate.slice(0, 7)}-01`
const monthLastDay = monthEnd(monthStart)
const balanceDate = addDays(monthStart, 5)
const orderADate = addDays(monthStart, 6)
const orderBDate = addDays(monthStart, 9)

async function seed(pool: DisposablePool) {
  await pool.query(`insert into users (id, auth_user_id, username, display_name, role, password_hash) values
    ('ORDER-PLAN-DEMO-ADMIN', 'ORDER-PLAN-DEMO-AUTH-ADMIN', 'order-plan-demo', '订单计划库存示例管理员', 'admin', $1),
    ('ORDER-PLAN-DEMO-READER', 'ORDER-PLAN-DEMO-AUTH-READER', 'order-plan-reader', '订单计划库存示例只读用户', 'dashboard_viewer', $2)`,
  [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')])

  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status) values
    ('ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO 10kg/箱 SKU', 'ORDER-PLAN-DEMO 系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active'),
    ('ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO 20kg/桶 SKU', 'ORDER-PLAN-DEMO 桶装系列', '20kg/桶', '桶', 20, 'kg', 20, 50, 'active')`)
  await pool.query(`insert into customers (id, customer_code, customer_name) values
    ('ORDER-PLAN-DEMO-CUSTOMER-A', 'ORDER-PLAN-DEMO-A', 'ORDER-PLAN-DEMO 客户甲'),
    ('ORDER-PLAN-DEMO-CUSTOMER-B', 'ORDER-PLAN-DEMO-B', 'ORDER-PLAN-DEMO 客户乙'),
    ('ORDER-PLAN-DEMO-CUSTOMER-C', 'ORDER-PLAN-DEMO-C', 'ORDER-PLAN-DEMO 桶装客户')`)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
    ('ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO 共用港口仓', 'ORDER-PLAN-DEMO 港', '测试区域', '港口大仓', 'active'),
    ('ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO 桶装仓', 'ORDER-PLAN-DEMO 港', '测试区域', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values
    ('ORDER-PLAN-DEMO-BIND-A', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-CUSTOMER-A'),
    ('ORDER-PLAN-DEMO-BIND-B', 'ORDER-PLAN-DEMO-10KG', 'ORDER-PLAN-DEMO-CUSTOMER-B'),
    ('ORDER-PLAN-DEMO-BIND-C', 'ORDER-PLAN-DEMO-20KG-BUCKET', 'ORDER-PLAN-DEMO-CUSTOMER-C')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, status) values
    ('ORDER-PLAN-DEMO-INV-10KG', 'ORDER-PLAN-DEMO-WH', 'ORDER-PLAN-DEMO-10KG', 5, $1, 'ORDER-PLAN-DEMO 月内盘点基线', 'normal'),
    ('ORDER-PLAN-DEMO-INV-20KG', 'ORDER-PLAN-DEMO-BUCKET-WH', 'ORDER-PLAN-DEMO-20KG-BUCKET', 2, $1, 'ORDER-PLAN-DEMO 月内盘点基线', 'normal')`, [balanceDate])
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by) values
    ('ORDER-PLAN-DEMO-SNAPSHOT', $1, $2, 'ORDER-PLAN-DEMO-TEMPLATE', 'ORDER-PLAN-DEMO 空在途快照', '{}'::jsonb, 'ORDER-PLAN-DEMO', true, 'ORDER-PLAN-DEMO-ADMIN')`,
  [balanceDate, Number(monthStart.slice(0, 4))])

  for (const customerId of ['ORDER-PLAN-DEMO-CUSTOMER-A', 'ORDER-PLAN-DEMO-CUSTOMER-B']) {
    await createCustomerPlan(pool, 'ORDER-PLAN-DEMO-ADMIN', {
      customerId, productId: 'ORDER-PLAN-DEMO-10KG', planStartDate: monthStart, planEndDate: monthLastDay,
      totalBoxQty: 100, source: 'manual',
      splits: [{ warehouseId: 'ORDER-PLAN-DEMO-WH', splitBoxQty: 100 }],
    })
  }
  await createCustomerPlan(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    customerId: 'ORDER-PLAN-DEMO-CUSTOMER-C', productId: 'ORDER-PLAN-DEMO-20KG-BUCKET',
    planStartDate: monthStart, planEndDate: monthLastDay, totalBoxQty: 50, source: 'manual',
    expectedPackageUnit: '桶', expectedPackageWeightKg: 20,
    splits: [{ warehouseId: 'ORDER-PLAN-DEMO-BUCKET-WH', splitBoxQty: 50 }],
  })
  await createCustomerOrder(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    id: 'ORDER-PLAN-DEMO-ORDER-A', customerId: 'ORDER-PLAN-DEMO-CUSTOMER-A', warehouseId: 'ORDER-PLAN-DEMO-WH',
    productId: 'ORDER-PLAN-DEMO-10KG', outboundDate: orderADate, boxQty: 20,
    source: 'feishu_bitable', feishuRecordId: 'ORDER-PLAN-DEMO-FEISHU-A', remark: '订单/计划/库存演示：客户甲 20 箱。',
  })
  await createCustomerOrder(pool, 'ORDER-PLAN-DEMO-ADMIN', {
    id: 'ORDER-PLAN-DEMO-ORDER-B', customerId: 'ORDER-PLAN-DEMO-CUSTOMER-B', warehouseId: 'ORDER-PLAN-DEMO-WH',
    productId: 'ORDER-PLAN-DEMO-10KG', outboundDate: orderBDate, boxQty: 30,
    source: 'feishu_bitable', feishuRecordId: 'ORDER-PLAN-DEMO-FEISHU-B', remark: '订单/计划/库存演示：客户乙 30 箱。',
  })
}

type WeeklyProgressScenario = {
  id: string
  label: string
  inventoryTon: number
  planBoxes?: number
  orderBoxes: number
  orderOffsetDays: number
}

const weeklyProgressScenarios: WeeklyProgressScenario[] = [
  { id: 'PLAN-GAP', label: '订单可覆盖、完整计划缺口', inventoryTon: 10, planBoxes: 2000, orderBoxes: 200, orderOffsetDays: 2 },
  { id: 'ORDER-GAP', label: '订单自身缺口、计划正好', inventoryTon: 2, planBoxes: 500, orderBoxes: 500, orderOffsetDays: 2 },
  { id: 'OVER', label: '计划超出', inventoryTon: 20, planBoxes: 500, orderBoxes: 700, orderOffsetDays: 3 },
  { id: 'HIGH', label: '高风险卡（1–7天）', inventoryTon: 5, orderBoxes: 600, orderOffsetDays: 5 },
  { id: 'RISK', label: '风险卡（8–30天）', inventoryTon: 5, orderBoxes: 600, orderOffsetDays: 10 },
]

/** A separate current-Feishu scenario for weekly plan progress. It does
 * not alter the default preview or the --monthly-progress fixture. */
async function seedWeeklyProgressFixture(pool: DisposablePool) {
  const snapshotId = 'ORDER-PLAN-RISK-FEISHU-SNAPSHOT'
  const balanceDate = addDays(observationDate, -1)
  await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
    values ('ORDER-PLAN-RISK-WH', 'ORDER-PLAN-RISK-WH', 'ORDER-PLAN-RISK 港口仓', 'ORDER-PLAN-RISK 港', '测试区域', '港口大仓', 'active')`)
  await pool.query('update shipment_schedule_snapshots set is_current = false where is_current = true')
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ($1, $2, $3, 'ORDER-PLAN-RISK-TEMPLATE', 'ORDER-PLAN-RISK 空在途快照', '{}'::jsonb, 'ORDER-PLAN-RISK', true, 'ORDER-PLAN-DEMO-ADMIN')`,
  [snapshotId, balanceDate, Number(observationDate.slice(0, 4))])

  for (const scenario of weeklyProgressScenarios) {
    const customerId = `ORDER-PLAN-RISK-CUSTOMER-${scenario.id}`
    const productId = `ORDER-PLAN-RISK-SKU-${scenario.id}`
    await pool.query(`insert into customers (id, customer_code, customer_name) values ($1, $2, $3)`,
      [customerId, customerId, `ORDER-PLAN-RISK ${scenario.label}`])
    await pool.query(`insert into products
      (id, product_code, product_name, product_family, specification, package_unit, package_quantity, measure_unit, box_weight_kg, box_conversion_rate, status)
      values ($1, $2, $3, 'ORDER-PLAN-RISK 系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active')`,
    [productId, productId, `ORDER-PLAN-RISK ${scenario.label} SKU`])
    await pool.query(`insert into product_customer_bindings (id, product_id, customer_id) values ($1, $2, $3)`,
      [`ORDER-PLAN-RISK-BIND-${scenario.id}`, productId, customerId])
    await pool.query(`insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, source_snapshot_id, status)
      values ($1, 'ORDER-PLAN-RISK-WH', $2, $3, $4, 'feishu_sheets', $5, 'normal')`,
    [`ORDER-PLAN-RISK-INV-${scenario.id}`, productId, scenario.inventoryTon, balanceDate, snapshotId])
  }
  await installCurrentFeishuInventorySource(pool, {
    snapshotId,
    snapshotDate: balanceDate,
    inventoryIds: weeklyProgressScenarios.map((scenario) => `ORDER-PLAN-RISK-INV-${scenario.id}`),
  })
  const source = await installCurrentFeishuTestSource(pool)
  for (const scenario of weeklyProgressScenarios) {
    const customerId = `ORDER-PLAN-RISK-CUSTOMER-${scenario.id}`
    const productId = `ORDER-PLAN-RISK-SKU-${scenario.id}`
    if (scenario.planBoxes !== undefined) {
      await createCurrentFeishuPlanFixture(pool, 'ORDER-PLAN-DEMO-ADMIN', source, {
        id: `ORDER-PLAN-RISK-PLAN-${scenario.id}`,
        customerId,
        productId,
        planStartDate: monthStart,
        planEndDate: monthLastDay,
        totalBoxQty: scenario.planBoxes,
        splits: [{ warehouseId: 'ORDER-PLAN-RISK-WH', splitBoxQty: scenario.planBoxes }],
      }, `ORDER-PLAN-RISK-FEISHU-PLAN-${scenario.id}`)
    }
    await createCurrentFeishuOrderFixture(pool, 'ORDER-PLAN-DEMO-ADMIN', source, {
      id: `ORDER-PLAN-RISK-ORDER-${scenario.id}`,
      customerId,
      warehouseId: 'ORDER-PLAN-RISK-WH',
      productId,
      outboundDate: addDays(observationDate, scenario.orderOffsetDays),
      boxQty: scenario.orderBoxes,
      remark: `ORDER-PLAN-RISK 合成数据：${scenario.label}。`,
    }, `ORDER-PLAN-RISK-FEISHU-ORDER-${scenario.id}`)
  }
}

async function verifyWeeklyProgressFixture(pool: DisposablePool) {
  const sources = await loadCurrentFeishuSourceKeys(pool)
  const sourceRows = await pool.query<{ id: string; source: string; feishu_record_id: string | null; status: string; outbound_date: string }>(
    "select id, source, feishu_record_id, status, outbound_date from actual_pickups where id like 'ORDER-PLAN-RISK-%' order by id",
  )
  assert.equal(sourceRows.rows.length, weeklyProgressScenarios.length, `expected current Feishu order fixtures: ${JSON.stringify(sourceRows.rows)}`)
  assert.ok(sourceRows.rows.every((entry) => entry.source === sources.orders && entry.feishu_record_id !== null), `order source mismatch: current=${sources.orders}; rows=${JSON.stringify(sourceRows.rows)}`)
  const to = addDays(observationDate, 29)
  const matrix = await getFullMatrix(pool, {
    from: observationDate, to, grain: 'week', today: observationDate, planModel: 'daily_linear',
  })
  const row = (scenarioId: string) => {
    const value = matrix.rows.find((entry) => entry.rowKey === `ORDER-PLAN-RISK-SKU-${scenarioId}::ORDER-PLAN-RISK-WH`)
    assert.ok(value, `missing ORDER-PLAN-RISK matrix row ${scenarioId}`)
    return value
  }
  const periodForDate = (date: string) => matrix.periods.find(period => date >= period.start && date <= period.end)
  const orderPeriod = periodForDate(addDays(observationDate, 2))
  assert.ok(orderPeriod, 'expected a displayed full week for the synthetic orders')
  const badges = await getMatrixRiskBadges(pool, { planModel: 'daily_linear' }, observationDate)
  assert.equal(badges.counts.missing, 4, 'four warehouse/SKU shortage episodes, not the number of red weekly cards')
  assert.ok(Object.values(row('PLAN-GAP').cells).some((cell) => cell.planRisk === true && cell.status === 'missing'), 'expected yellow plan dependence alongside red stockout')
  assert.equal(badges.counts.plan_risk, 1, 'one continuous plan-dependent shortage, even across weekly cards')
  const planAlerts = await getFullMatrix(pool, { from: observationDate, to, grain: 'week', today: observationDate, planModel: 'daily_linear', alertKind: 'plan_risk' })
  assert.deepEqual(planAlerts.rows.map(row => row.rowKey), [row('PLAN-GAP').rowKey])
  const detail = await getFullMatrixDetail(pool, {
    productId: 'ORDER-PLAN-RISK-SKU-PLAN-GAP', warehouseId: 'ORDER-PLAN-RISK-WH',
    from: observationDate, to, today: observationDate, planModel: 'daily_linear',
  })
  assert.equal(detail.orders.length, 1, 'matrix detail must contain the posted order source')
  const orderGap = row('ORDER-GAP')
  assert.ok(Object.values(orderGap.cells).some((cell) => cell.orderOnlyStockoutDate !== null && cell.planRisk === false), `expected an order-only stockout card: ${JSON.stringify(orderGap.cells)}`)
  assert.ok(Object.values(row('HIGH').cells).some((cell) => cell.status === 'critical'), 'expected a 1–7 day high-risk card')
  assert.ok(Object.values(row('RISK').cells).some((cell) => cell.status === 'risk'), 'expected an 8–30 day risk card')
  const planGapProgress = row('PLAN-GAP').cells[orderPeriod.key].planProgress
  assert.deepEqual(planGapProgress.status, 'ready')
  assert.equal(planGapProgress.orderQtyTon, 2, 'full displayed week includes the posted future order')
  assert.ok(planGapProgress.planQtyTon! > planGapProgress.orderQtyTon!, 'PLAN-GAP should be below its complete-week plan')
  assert.ok(planGapProgress.achievementPct! > 0 && planGapProgress.achievementPct! < 100)
  const overProgress = row('OVER').cells[periodForDate(addDays(observationDate, 3))!.key].planProgress
  assert.equal(overProgress.status, 'ready')
  assert.ok(overProgress.achievementPct! > 100, 'OVER should retain an exceeded plan ratio')
  assert.equal(row('HIGH').cells[orderPeriod.key].planProgress.status, 'no_plan')

  const progress = await monthlyPlanProgress(pool, observationDate, [])
  // At month end, future orders may belong to the next month; they still
  // participate in their displayed week, but not this month's progress.
  for (const scenario of weeklyProgressScenarios.filter(value => value.planBoxes !== undefined)) {
    const planTon = scenario.planBoxes! / 100
    const orderTon = addDays(observationDate, scenario.orderOffsetDays).slice(0, 7) === observationDate.slice(0, 7)
      ? scenario.orderBoxes / 100 : 0
    assert.deepEqual(progress.forRow(`ORDER-PLAN-RISK-SKU-${scenario.id}::ORDER-PLAN-RISK-WH`), {
      month: observationDate.slice(0, 7), planQtyTon: planTon, orderQtyTon: orderTon,
      status: 'ready', achievementPct: orderTon / planTon * 100,
    })
  }
  console.log(`ORDER-PLAN-RISK fixture verified: business date ${observationDate}; PLAN-GAP is a complete-plan stockout while orders remain covered, ORDER-GAP is an order stockout; weekly plan progress includes insufficient, exact and exceeded orders; HIGH and RISK provide 1–7 / 8–30 day card states. All inventory and transit facts are marked as current synthetic Feishu sources. No listener started.`)
}

async function verifyFixture(server: express.Express, pool: DisposablePool, adminCookie: string, readonlyCookie: string) {
  const health = await request(server).get('/api/health')
  assert.equal(health.status, 200)
  const adminDynamic = await request(server)
    .get('/api/inspection/dynamic-inventory?productId=ORDER-PLAN-DEMO-10KG&days=30&planModel=daily_linear')
    .set('Cookie', adminCookie)
  assert.equal(adminDynamic.status, 200)
  const readerMatrix = await request(server)
    .get(`/api/inspection/full-matrix?from=${monthStart}&to=${monthLastDay}&grain=day&productIds=ORDER-PLAN-DEMO-10KG&warehouseIds=ORDER-PLAN-DEMO-WH`)
    .set('Cookie', readonlyCookie)
  assert.equal(readerMatrix.status, 200)
  const readerDynamic = await request(server)
    .get('/api/inspection/dynamic-inventory?productId=ORDER-PLAN-DEMO-10KG&days=30')
    .set('Cookie', readonlyCookie)
  assert.equal(readerDynamic.status, 403)

  const planRows = await listPlanSupplyInputs(pool, {
    today: observationDate, to: monthLastDay, productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', validOnly: true,
  })
  const planPoints = expandPlanSupplyDemands(planRows, 'daily_linear').filter((point) => (
    point.demandDate >= addDays(balanceDate, 1) && point.demandDate <= monthLastDay
  ))
  const orders = await listOrderCoverageOrders(pool, {
    today: addDays(balanceDate, 1), to: monthLastDay, productIds: ['ORDER-PLAN-DEMO-10KG'], warehouseIds: ['ORDER-PLAN-DEMO-WH'],
  })
  assert.deepEqual(orders.map((order) => order.id), ['ORDER-PLAN-DEMO-ORDER-A', 'ORDER-PLAN-DEMO-ORDER-B'])
  assert.equal(planRows.length, 2)
  const expectedPlanTon = planPoints.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
  const expectedOrderTon = orders.reduce((sum, order) => sum + order.quantityTon, 0)
  const expectedEndingBalance = rounded(5 - expectedOrderTon - expectedPlanTon)

  const dynamic = await getDynamicInventory(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', days: 30, planModel: 'daily_linear', today: observationDate,
  })
  const dynamicWarehouse = dynamic.warehouses.find((warehouse) => warehouse.warehouseId === 'ORDER-PLAN-DEMO-WH')
  assert.ok(dynamicWarehouse)
  assert.equal(dynamicWarehouse.inventoryDate, balanceDate)
  assert.equal(dynamicWarehouse.points.at(-1)?.balanceQtyTon, expectedEndingBalance)
  assert.equal(rounded(dynamicWarehouse.points.reduce((sum, point) => sum + point.orderQtyTon, 0)), rounded(expectedOrderTon))
  assert.equal(rounded(dynamicWarehouse.points.reduce((sum, point) => sum + point.planQtyTon, 0)), rounded(expectedPlanTon))

  const trend = await getSkuTrend(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', from: monthStart, to: monthLastDay,
    today: observationDate, planModel: 'daily_linear',
  })
  assert.equal(Number(trend.points.at(-1)?.inventoryBalanceQtyTon), expectedEndingBalance)

  const matrix = await getFullMatrix(pool, {
    from: monthStart, to: monthLastDay, grain: 'day', today: observationDate, planModel: 'daily_linear',
    productIds: 'ORDER-PLAN-DEMO-10KG', warehouseIds: 'ORDER-PLAN-DEMO-WH',
  })
  const matrixRow = matrix.rows.find((row) => row.rowKey === 'ORDER-PLAN-DEMO-10KG::ORDER-PLAN-DEMO-WH')
  assert.ok(matrixRow)
  assert.equal(Number(matrixRow.cells[monthLastDay]?.projectedBalanceQtyTon), expectedEndingBalance)

  const detail = await getFullMatrixDetail(pool, {
    productId: 'ORDER-PLAN-DEMO-10KG', warehouseId: 'ORDER-PLAN-DEMO-WH', from: monthStart, to: monthLastDay,
    today: observationDate, planModel: 'daily_linear',
  })
  assert.deepEqual(detail.orders.map((order) => order.id), ['ORDER-PLAN-DEMO-ORDER-A', 'ORDER-PLAN-DEMO-ORDER-B'])
  assert.equal(detail.plans.length, planPoints.length)
  assert.equal(rounded(detail.plans.reduce((sum, plan) => sum + Number(plan.periodBufferedQtyTon), 0)), rounded(expectedPlanTon))

  const bucketPlans = await listPlanSupplyInputs(pool, {
    today: observationDate, productId: 'ORDER-PLAN-DEMO-20KG-BUCKET', warehouseId: 'ORDER-PLAN-DEMO-BUCKET-WH', validOnly: true,
  })
  assert.equal(bucketPlans[0]?.splitBoxQty, 50)
  assert.equal(bucketPlans[0]?.packageWeightKg, 20)
  console.log(`ORDER-PLAN-DEMO fixture verified: ${monthStart}~${monthLastDay}; same warehouse/SKU has two 100-box plans, independent ${orderADate}/${orderBDate} Feishu-originated orders, and a separate 20kg/桶 50-bucket plan. Dynamic inventory, SKU trend, matrix parent/detail agree with shared plan/order readers. Read-only can view matrix but cannot access inventory timeline. No listener started.`)
}

const { pool } = createDisposablePool()
await seed(pool)
if (args.has('--weekly-progress')) {
  await seedWeeklyProgressFixture(pool)
}
if (args.has('--monthly-progress')) {
  const source = await installCurrentFeishuTestSource(pool)
  const plans = await pool.query<{ id: string }>('select id from customer_plans')
  const orders = await pool.query<{ id: string }>('select id from actual_pickups')
  await markPlanOrderFixturesAsCurrentFeishu(pool, source, {
    planIds: plans.rows.map(row => row.id), orderIds: orders.rows.map(row => row.id),
  })
}
const adminToken = randomBytes(32).toString('hex')
const readonlyToken = randomBytes(32).toString('hex')
const cookieName = 'stoka_order_plan_demo'
const sessions = new Map([
  [adminToken, { accountId: 'ORDER-PLAN-DEMO-AUTH-ADMIN', username: 'order-plan-demo', isPlatformAdmin: true }],
  [readonlyToken, { accountId: 'ORDER-PLAN-DEMO-AUTH-READER', username: 'order-plan-reader', isPlatformAdmin: false }],
])
function tokenFrom(request: express.Request) {
  return String(request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? ''
}
const server = express()
server.get('/api/order-plan-demo/login', (_request, response) => {
  response.cookie(cookieName, adminToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
})
server.get('/api/order-plan-demo/readonly', (_request, response) => {
  response.cookie(cookieName, readonlyToken, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.redirect('/?view=full_matrix&subview=matrix')
})
server.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (request, response) => {
  const access = sessions.get(tokenFrom(request))
  if (!access) { response.status(401).json({ message: '请从 ORDER-PLAN-DEMO 本地登录入口进入' }); return }
  response.json({ account: { id: access.accountId, username: access.username } })
})
server.post(['/api/auth/logout', '/trada/passauth/api/auth/logout'], (_request, response) => {
  response.clearCookie(cookieName, { httpOnly: true, sameSite: 'lax', path: '/' })
  response.json({ ok: true })
})
server.use(createApp({
  pool, useMemorySession: true, runtimeEnvironment: 'development', platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  backupScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const access = sessions.get(sessionToken)
    if (!access) throw new HttpError(401, '请从 ORDER-PLAN-DEMO 本地登录入口进入')
    return { ...access, moduleKey: 'stoka' }
  },
}))

const adminCookie = `${cookieName}=${adminToken}`
const readonlyCookie = `${cookieName}=${readonlyToken}`
if (args.has('--verify')) {
  try {
    if (args.has('--weekly-progress')) await verifyWeeklyProgressFixture(pool)
    else await verifyFixture(server, pool, adminCookie, readonlyCookie)
  } finally { await pool.end() }
  process.exit(0)
}

const listener = server.listen(apiPort, '127.0.0.1', () => {
  console.log(`ORDER-PLAN-DEMO API: http://127.0.0.1:${apiPort}/api/health`)
  console.log(`启动前端：STOKA_DEV_SERVER_URL=http://127.0.0.1:${apiPort} PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:${apiPort} VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port ${webPort} --strictPort`)
  console.log(`管理员入口：http://127.0.0.1:${webPort}/api/order-plan-demo/login`)
  console.log(`只读入口：http://127.0.0.1:${webPort}/api/order-plan-demo/readonly`)
  console.log(args.has('--weekly-progress')
    ? `ORDER-PLAN-RISK 数据：业务日期 ${observationDate}；PLAN-GAP 为订单可覆盖但完整计划断货，ORDER-GAP 为订单自身断货；各完整周显示计划落实不足、正好和超出，另有 1–7 天高风险和 8–30 天风险卡。库存与在途均为当前合成飞书来源。停止进程或重启即清空并重建。`
    : `数据：${monthStart}~${monthLastDay}；同一仓/SKU 两位客户各有 100 箱（10kg/箱）月计划，订单日期 ${orderADate}（20 箱）和 ${orderBDate}（30 箱）；另有独立 20kg/桶 SKU 的 50 桶计划。库存余额截至 ${balanceDate}。停止进程或重启即清空并重建。`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
