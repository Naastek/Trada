// Disposable plan-analysis acceptance API: pg-mem plus synthetic Feishu identities only.
import { randomBytes } from 'node:crypto'
import express from 'express'
import type { QueryResult, QueryResultRow } from 'pg'
import { newDb } from 'pg-mem'

import { createApp } from '../server/createApp.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { planAnalysisBusinessDate } from '../server/modules/planAnalysis/planAnalysisBaselineService.js'
import { getPlanAnalysis } from '../server/modules/planAnalysis/planAnalysisService.js'
import { withPlanAnalysisReadSnapshot } from '../server/modules/planAnalysis/planAnalysisReadSnapshot.js'
import { loadCurrentFeishuSourceKeys } from '../server/modules/feishuBitable/feishuBitableSettings.js'
import { HttpError } from '../server/shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../server/shared/types.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../server/modules/feishuBitable/feishuBitableContract.js'
import {
  createMockFeishuBitableClient,
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
} from '../server/modules/feishuBitable/feishuBitableMockFixture.js'

if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.DATABASE_URL) {
  throw new Error('计划分析预览仅允许 development/test 且不设置 DATABASE_URL；只使用 pg-mem 与 Mock 飞书')
}

function addMonths(month: string, count: number) {
  const value = new Date(`${month}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + count)
  return value.toISOString().slice(0, 7)
}

function monthEnd(month: string) {
  const value = new Date(`${addMonths(month, 1)}-01T00:00:00.000Z`)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
db.public.registerFunction({
  name: 'to_char',
  args: ['date', 'text'] as never,
  returns: 'text' as never,
  implementation: (date: Date) => date.toISOString().slice(0, 10),
})
db.public.none(schemaSql)
// pg-mem mis-plans joins through these PostgreSQL partial indexes. The preview
// still enforces the same source identity in every query.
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
function emptyResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
}
const pool: Queryable & TransactionCapable & { end: () => Promise<void> } = {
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
          if (snapshot) throw new Error('Demo transaction already active')
          unlock = await acquire()
          try { snapshot = db.backup() } catch (error) { finish(false); throw error }
          return emptyResult<T>()
        }
        if (sql === 'commit' || sql === 'rollback') {
          finish(sql === 'rollback')
          return emptyResult<T>()
        }
        if (snapshot) return adapterPool.query<T>(text, values)
        return pool.query<T>(text, values)
      },
      release: () => { finish(true) },
    }
  },
  end: async () => { await queue; await adapterPool.end() },
}

const asOfDate = planAnalysisBusinessDate()
const currentMonth = asOfDate.slice(0, 7)
const fallbackMonth = addMonths(currentMonth, -2)
const frozenMonth = addMonths(currentMonth, -1)
const futureMonth = addMonths(currentMonth, 1)
const mapping = parseFieldMapping(structuredClone(MOCK_FIELD_MAPPING))
const planSource = feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, mapping.plans)!
const orderSource = feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, mapping.orders)!

const demoPasswordHash = randomBytes(32).toString('hex')
await pool.query(
  `insert into users (id, auth_user_id, username, display_name, role, password_hash) values
     ('PLAN-ANALYSIS-DEMO-READER', 'PLAN-ANALYSIS-DEMO-READER-AUTH', 'plan-analysis-reader',
      '计划分析只读示例', 'dashboard_viewer', $1),
     ('PLAN-ANALYSIS-DEMO-PLAN-ONLY', 'PLAN-ANALYSIS-DEMO-PLAN-ONLY-AUTH', 'plan-analysis-plan-only',
      '仅计划权限示例', 'dashboard_viewer', $1),
     ('PLAN-ANALYSIS-DEMO-SCOPED', 'PLAN-ANALYSIS-DEMO-SCOPED-AUTH', 'plan-analysis-scoped',
      '客户范围示例', 'dashboard_viewer', $1)`,
  [demoPasswordHash],
)
await pool.query(
  `insert into customers (id, customer_code, customer_name) values
     ('PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'DEMO-C-A', '示例客户甲'),
     ('PLAN-ANALYSIS-DEMO-CUSTOMER-B', 'DEMO-C-B', '示例客户乙')`,
)
await pool.query(
  `insert into user_permission_overrides (id, user_id, permission_key, effect) values
     ('PLAN-ANALYSIS-READER-PLAN', 'PLAN-ANALYSIS-DEMO-READER', 'entry.demands.read', 'allow'),
     ('PLAN-ANALYSIS-READER-ORDER', 'PLAN-ANALYSIS-DEMO-READER', 'entry.outbound_registration.read', 'allow'),
     ('PLAN-ANALYSIS-PLAN-ONLY-PLAN', 'PLAN-ANALYSIS-DEMO-PLAN-ONLY', 'entry.demands.read', 'allow'),
     ('PLAN-ANALYSIS-SCOPED-PLAN', 'PLAN-ANALYSIS-DEMO-SCOPED', 'entry.demands.read', 'allow'),
     ('PLAN-ANALYSIS-SCOPED-ORDER', 'PLAN-ANALYSIS-DEMO-SCOPED', 'entry.outbound_registration.read', 'allow')`,
)
await pool.query(
  `insert into user_customer_scopes (id, user_id, customer_id)
   values ('PLAN-ANALYSIS-SCOPED-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-SCOPED', 'PLAN-ANALYSIS-DEMO-CUSTOMER-A')`,
)
await pool.query(
  `insert into products
     (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status) values
     ('PLAN-ANALYSIS-DEMO-PRODUCT-A', 'DEMO-P-A', '示例起酥油', '示例油脂', '10kg/箱', 10, 0.01, 'active'),
     ('PLAN-ANALYSIS-DEMO-PRODUCT-B', 'DEMO-P-B', '示例奶油', '示例油脂', '10kg/箱', 10, 0.01, 'active')`,
)
await pool.query(
  `insert into warehouses
     (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status) values
     ('PLAN-ANALYSIS-DEMO-WH-EAST', 'DEMO-W-EAST', '示例华东仓', '上海', '华东', '港口大仓', 'active'),
     ('PLAN-ANALYSIS-DEMO-WH-SOUTH', 'DEMO-W-SOUTH', '示例华南仓', '黄埔', '华南', '港口大仓', 'active')`,
)
await pool.query(
  `insert into feishu_bitable_settings
     (id, bitable_app_token, plan_table_id, order_table_id, field_mapping_json)
   values ('default', $1, $2, $3, $4::jsonb)`,
  [MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID, JSON.stringify(mapping)],
)

const loadedSources = await loadCurrentFeishuSourceKeys(pool)
if (loadedSources.plans !== planSource || loadedSources.orders !== orderSource) {
  throw new Error(`Mock 飞书来源指纹不一致: ${JSON.stringify({ loadedSources, planSource, orderSource })}`)
}

async function insertPlan(id: string, month: string, customerId: string, productId: string, warehouseId: string, ton: number) {
  const boxes = Math.round(ton * 100)
  await pool.query(
    `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
        total_box_qty, source, status, feishu_record_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $1)`,
    [id, customerId, productId, `${month}-01`, monthEnd(month), ton, boxes, planSource],
  )
  await pool.query(
    `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [`${id}-SPLIT`, id, customerId, warehouseId, productId, ton, boxes],
  )
}

async function insertOrder(id: string, date: string, customerId: string, productId: string, warehouseId: string, ton: number) {
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty,
        status, source, feishu_record_id, remark)
     values ($1, $2, $3, $4, $5, $6, $7, 'posted', $8, $1, '计划分析 Mock 订单')`,
    [id, customerId, warehouseId, productId, date, ton, Math.round(ton * 100), orderSource],
  )
}

await insertPlan('PLAN-ANALYSIS-DEMO-FALLBACK', fallbackMonth, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-EAST', 100)
await insertPlan('PLAN-ANALYSIS-DEMO-CURRENT', currentMonth, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-EAST', 120)
await insertPlan('PLAN-ANALYSIS-DEMO-FUTURE', futureMonth, 'PLAN-ANALYSIS-DEMO-CUSTOMER-B', 'PLAN-ANALYSIS-DEMO-PRODUCT-B', 'PLAN-ANALYSIS-DEMO-WH-SOUTH', 80)

const frozenRows = [
  {
    month: frozenMonth,
    customerId: 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', customerCode: 'DEMO-C-A', customerName: '示例客户甲',
    productId: 'PLAN-ANALYSIS-DEMO-PRODUCT-A', productCode: 'DEMO-P-A', productName: '示例起酥油',
    warehouseId: 'PLAN-ANALYSIS-DEMO-WH-EAST', warehouseCode: 'DEMO-W-EAST', warehouseName: '示例华东仓',
    planQtyTon: 100,
    planDetails: [{ planId: 'PLAN-ANALYSIS-DEMO-FROZEN-EAST', splitId: 'PLAN-ANALYSIS-DEMO-FROZEN-EAST-SPLIT',
      sourceKey: planSource, sourceRecordId: 'PLAN-ANALYSIS-DEMO-FROZEN-EAST',
      planStartDate: `${frozenMonth}-01`, planEndDate: monthEnd(frozenMonth), qtyTon: 100 }],
  },
  {
    month: frozenMonth,
    customerId: 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', customerCode: 'DEMO-C-A', customerName: '示例客户甲',
    productId: 'PLAN-ANALYSIS-DEMO-PRODUCT-A', productCode: 'DEMO-P-A', productName: '示例起酥油',
    warehouseId: 'PLAN-ANALYSIS-DEMO-WH-SOUTH', warehouseCode: 'DEMO-W-SOUTH', warehouseName: '示例华南仓',
    planQtyTon: 100,
    planDetails: [{ planId: 'PLAN-ANALYSIS-DEMO-FROZEN-SOUTH', splitId: 'PLAN-ANALYSIS-DEMO-FROZEN-SOUTH-SPLIT',
      sourceKey: planSource, sourceRecordId: 'PLAN-ANALYSIS-DEMO-FROZEN-SOUTH',
      planStartDate: `${frozenMonth}-01`, planEndDate: monthEnd(frozenMonth), qtyTon: 100 }],
  },
]
await pool.query(
  `insert into plan_analysis_month_baselines
     (month, state, source_key, captured_business_date, captured_at, frozen_at, row_count, rows_json)
   values ($1, 'frozen', $2, $3, $4, $5, $6, $7::jsonb)`,
  [`${frozenMonth}-01`, planSource, monthEnd(addMonths(frozenMonth, -1)),
    `${frozenMonth}-01T00:00:00Z`, `${frozenMonth}-01T09:00:00Z`, frozenRows.length, JSON.stringify(frozenRows)],
)
await insertOrder('PLAN-ANALYSIS-DEMO-ORDER-FALLBACK', `${fallbackMonth}-15`, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-EAST', 90)
await insertOrder('PLAN-ANALYSIS-DEMO-ORDER-EAST', `${frozenMonth}-10`, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-EAST', 150)
await insertOrder('PLAN-ANALYSIS-DEMO-ORDER-SOUTH', `${frozenMonth}-20`, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-SOUTH', 50)
await insertOrder('PLAN-ANALYSIS-DEMO-ORDER-UNPLANNED', `${frozenMonth}-22`, 'PLAN-ANALYSIS-DEMO-CUSTOMER-B', 'PLAN-ANALYSIS-DEMO-PRODUCT-B', 'PLAN-ANALYSIS-DEMO-WH-SOUTH', 20)
await insertOrder('PLAN-ANALYSIS-DEMO-ORDER-CURRENT', asOfDate, 'PLAN-ANALYSIS-DEMO-CUSTOMER-A', 'PLAN-ANALYSIS-DEMO-PRODUCT-A', 'PLAN-ANALYSIS-DEMO-WH-EAST', 40)
const fixtureOrders = await pool.query<{ id: string }>(
  `select ap.id from actual_pickups ap
   where ap.status = 'posted'
     and ap.outbound_date >= $1
     and ap.outbound_date <= $2
     and ap.source = $3
     and ap.feishu_record_id is not null`,
  [`${fallbackMonth}-01`, monthEnd(futureMonth), orderSource],
)
if (fixtureOrders.rows.length !== 5) {
  throw new Error(`计划分析 Mock 订单初始化失败：预期 5 条，实际 ${fixtureOrders.rows.length} 条`)
}
const fixtureAnalysis = await withPlanAnalysisReadSnapshot(pool, (client) => getPlanAnalysis(
  client,
  { fromMonth: fallbackMonth, toMonth: futureMonth },
  {
    id: 'PLAN-ANALYSIS-DEMO-READER', username: 'plan-analysis-reader',
    displayName: '计划分析只读示例', role: 'dashboard_viewer',
  },
  asOfDate,
))
const fixtureOrderTotal = fixtureAnalysis.rows.reduce((total, row) => total + Number(row.orderQtyTon), 0)
if (fixtureOrderTotal !== 350) {
  const joinedOrders = await pool.query<{ id: string }>(
    `select ap.id from actual_pickups ap
     join customers customer on customer.id = ap.customer_id
     join products product on product.id = ap.product_id
     join warehouses warehouse on warehouse.id = ap.warehouse_id
     where ap.status = 'posted'
       and ap.outbound_date >= $1 and ap.outbound_date <= $2
       and ap.source = $3 and ap.feishu_record_id is not null`,
    [`${fallbackMonth}-01`, monthEnd(futureMonth), orderSource],
  )
  const snapshotOrders = await withPlanAnalysisReadSnapshot(pool, (client) => client.query<{ id: string }>(
    `select ap.id from actual_pickups ap
     join customers customer on customer.id = ap.customer_id
     join products product on product.id = ap.product_id
     join warehouses warehouse on warehouse.id = ap.warehouse_id
     where ap.status = 'posted'
       and ap.outbound_date >= $1 and ap.outbound_date <= $2
       and ap.source = $3 and ap.feishu_record_id is not null`,
    [`${fallbackMonth}-01`, monthEnd(futureMonth), orderSource],
  ))
  throw new Error(`计划分析 Mock 汇总失败：预期订单 350 吨，实际 ${fixtureOrderTotal} 吨；join=${joinedOrders.rows.length} snapshot=${snapshotOrders.rows.length}`)
}

const cookieName = 'stoka_plan_analysis_demo'
const demoSessions = new Map([
  ['reader', {
    token: randomBytes(32).toString('hex'),
    accountId: 'PLAN-ANALYSIS-DEMO-READER-AUTH',
    username: 'plan-analysis-reader',
    roleLabel: '只读验收',
  }],
  ['plan-only', {
    token: randomBytes(32).toString('hex'),
    accountId: 'PLAN-ANALYSIS-DEMO-PLAN-ONLY-AUTH',
    username: 'plan-analysis-plan-only',
    roleLabel: '仅计划权限',
  }],
  ['scoped', {
    token: randomBytes(32).toString('hex'),
    accountId: 'PLAN-ANALYSIS-DEMO-SCOPED-AUTH',
    username: 'plan-analysis-scoped',
    roleLabel: '仅客户甲',
  }],
] as const)
const sessionByToken = new Map([...demoSessions.values()].map((session) => [session.token, session]))
const analysisState = JSON.stringify({ fromMonth: fallbackMonth, toMonth: futureMonth })
const server = express()
server.get('/api/plan-analysis-demo/login', (request, response) => {
  const role = typeof request.query.role === 'string' ? request.query.role : 'reader'
  const session = demoSessions.get(role as 'reader' | 'plan-only' | 'scoped')
  if (!session) {
    response.status(400).json({ message: 'role 仅支持 reader、plan-only 或 scoped' })
    return
  }
  response.cookie(cookieName, session.token, { httpOnly: true, sameSite: 'lax', path: '/' })
  const params = new URLSearchParams({ view: 'plan_analysis', pa: analysisState })
  response.redirect(`/?${params.toString()}`)
})
server.use(createApp({
  pool,
  useMemorySession: true,
  runtimeEnvironment: 'development',
  platformAuthMode: 'required',
  platformSessionCookieName: cookieName,
  feishuBitableRuntime: { mode: 'mock', client: createMockFeishuBitableClient() },
  backupScheduler: { schedule: () => ({ stop() {} }) },
  feishuDailySyncScheduler: { schedule: () => ({ stop() {} }) },
  verifyPlatformAccess: async ({ sessionToken }) => {
    const session = sessionByToken.get(sessionToken)
    if (!session) throw new HttpError(401, '请从计划分析验收入口进入')
    return {
      accountId: session.accountId,
      moduleKey: 'stoka',
      username: session.username,
      isPlatformAdmin: false,
      roleLabel: session.roleLabel,
    }
  },
}))

const listener = server.listen(3193, '127.0.0.1', () => {
  console.log('Stoka 计划分析 Mock API: http://127.0.0.1:3193/api/health')
  console.log('前端入口（只读）: http://127.0.0.1:5193/api/plan-analysis-demo/login?role=reader')
  console.log('权限拒绝: role=plan-only；客户范围: role=scoped')
  console.log(`月份: ${fallbackMonth} 最新计划回看；${frozenMonth} 月初冻结；${currentMonth} 进行中；${futureMonth} 未来`)
  console.log('数据标识: PLAN-ANALYSIS-DEMO-*；停止进程即清空，无需清理。')
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  listener.close(() => { void pool.end().finally(() => process.exit(0)) })
})
