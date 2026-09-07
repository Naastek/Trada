// @vitest-environment node
import express from 'express'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { HttpError } from '../../shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../../shared/types.js'
import { createSupplyDemandTableRoutes } from './supplyDemandTableRoutes.js'
import type { SupplyDemandDataset, SupplyDemandPeriod, SupplyDemandQuery, SupplyDemandRow } from './supplyDemandTypes.js'

type TestUser = { id: string; username: string; displayName: string; role: 'admin' | 'key_account' | 'upstream_china' }
type Loader = (pool: Queryable, query: SupplyDemandQuery, periods: SupplyDemandPeriod[], businessDate: string) => Promise<SupplyDemandDataset>

const businessNow = new Date('2026-09-07T04:00:00.000Z')
const users: Record<string, TestUser> = {
  ADMIN: { id: 'USER-ADMIN', username: 'admin', displayName: '管理员', role: 'admin' },
  KA: { id: 'USER-KA', username: 'ka', displayName: '客户经理', role: 'key_account' },
  UPSTREAM: { id: 'USER-UPSTREAM', username: 'upstream', displayName: '库存员', role: 'upstream_china' },
}

function cell(projectedBalanceQtyTon = 0) {
  return {
    openingBalanceQtyTon: 0,
    customerOrderQtyTon: 0,
    uncoveredPlannedQtyTon: 0,
    projectedDemandQtyTon: 0,
    inboundQtyTon: 0,
    projectedBalanceQtyTon,
    intraPeriodLowestBalanceQtyTon: projectedBalanceQtyTon,
    intraPeriodStockoutDate: null,
    intraPeriodStockoutGapQtyTon: null,
    status: 'covered' as const,
    openAlertCount: 0,
    alertTypes: [],
    alertRiskLevel: null,
    alertIds: [],
  }
}

function row(rowKey: string, productName: string, onHandQtyTon: number, allocatedQtyTon: number | null = null): SupplyDemandRow {
  return {
    rowKey,
    warehouseId: 'WH-1', warehouseCode: 'W001', warehouseName: '上海仓',
    productId: `PROD-${rowKey}`, productCode: rowKey, productName, productFamily: '油脂', specification: null, unit: '吨',
    onHandQtyTon, allocatedQtyTon, frozenQtyTon: null, currentInventoryQtyTon: onHandQtyTon, balanceDate: '2026-09-07', balanceDateTo: '2026-09-07',
    updateSource: ['manual'], inventoryUpdatedAt: '2026-09-07T00:00:00.000Z',
    dailyConsumptionQtyTon: null, consumptionSource: 'none', consumptionLookbackDays: 28, consumptionBaseDate: '2026-09-06', currentRunwayDays: null,
    projectedCurrentInventoryQtyTon: onHandQtyTon, inventoryEffectiveDate: '2026-09-07', projectionStartDate: '2026-09-08',
    replayedUntil: '2026-09-07', currentProjectedRunwayDays: null, forecastUnavailableReason: null,
    dataStatus: 'complete', earliestRiskDate: null, earliestStockoutDate: null, lowestProjectedBalanceQtyTon: allocatedQtyTon,
    openAlertCount: 0, alertTypes: [], alertStatuses: [], nearestRiskLevel: null, hasRisk: false, hasDemand: false, hasInbound: false,
    undatedAlertCount: 0, alertIds: [], cells: {},
  }
}

function dataset(periods: SupplyDemandPeriod[]): SupplyDemandDataset {
  const first = row('ROW-1', '=formula text', 0, -12.5)
  const second = row('ROW-2', '+second formula', -3, null)
  for (const current of [first, second]) {
    current.cells = Object.fromEntries(periods.map((period, index) => [period.key, cell(index === 0 ? -1 : 2)]))
  }
  return {
    businessDate: '2026-09-07', readAt: '2026-09-07T04:00:00.000Z', planModel: 'daily_linear',
    calculationFreshness: { status: 'current', message: null }, calculationRunId: 'CALC-1', calculatedAt: '2026-09-07T03:00:00.000Z',
    periods, rows: [first, second], alerts: [],
    sources: [
      { id: 'INV-1', kind: 'inventory', rowKey: 'ROW-1', date: null, label: '库存快照', qtyTon: 0, facts: [] },
      { id: 'PLAN-1', kind: 'plan', rowKey: 'ROW-1', date: null, label: '计划', qtyTon: 99, facts: [], contributions: [
        { date: '2026-09-06', qtyTon: 8 }, { date: '2026-09-07', qtyTon: 0 }, { date: '2026-09-08', qtyTon: -2 },
      ] },
    ],
  }
}

function parseBinary(response: request.Response, callback: (error: Error | null, body: Buffer) => void) {
  response.setEncoding('binary')
  let data = ''
  response.on('data', (chunk: string) => { data += chunk })
  response.on('end', () => callback(null, Buffer.from(data, 'binary')))
}

async function createTestApp(options: { clock?: () => Date; loader?: Loader; pool?: Queryable & Partial<TransactionCapable> } = {}) {
  const pool = options.pool ?? await createTestPool(false)
  await Promise.all(Object.values(users).map((user) => pool.query(
    `insert into users (id, username, display_name, role, password_hash, status) values ($1, $2, $3, $4, 'hash', 'active')`,
    [user.id, user.username, user.displayName, user.role],
  )))
  await pool.query(`insert into customers (id, customer_code, customer_name) values ('CUST-1', 'C001', '客户一'), ('CUST-2', 'C002', '客户二')`)
  await pool.query(`insert into user_customer_scopes (id, user_id, customer_id) values ('SCOPE-KA', 'USER-KA', 'CUST-1')`)

  const app = express()
  app.use(express.json())
  app.use((req, _response, next) => {
    req.pool = pool
    const user = req.header('x-test-user')
    if (user && users[user]) req.currentUser = users[user]
    next()
  })
  app.use('/api/inspection/supply-demand-table', createSupplyDemandTableRoutes({
    clock: options.clock ?? (() => businessNow),
    loader: options.loader ?? (async (_pool, _query, periods) => dataset(periods)),
  }))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    const http = error instanceof HttpError ? error : new HttpError(500, '服务器错误')
    response.status(http.status).json({ message: http.message, ...http.details })
  })
  return { pool, server: await createListeningTestServer(app) }
}

function validQuery(overrides: Record<string, unknown> = {}) {
  return {
    planModel: 'daily_linear', from: '2026-09-07', to: '2026-09-09', mode: 'day', layout: 'wide',
    customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null,
    sort: [], groupBy: [], groupSort: [], pageSize: 1, ...overrides,
  }
}

describe('supply-demand table routes', () => {
  it('requires authentication and the full-matrix permission, then constrains a scoped query before loading', async () => {
    const calls: SupplyDemandQuery[] = []
    const { server } = await createTestApp({ loader: async (_pool, query, periods) => { calls.push(query); return dataset(periods) } })

    await request(server).post('/api/inspection/supply-demand-table/query').send(validQuery()).expect(401)
    await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'UPSTREAM').send(validQuery()).expect(403)
    await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'KA').send(validQuery({ customerIds: ['CUST-2'] })).expect(403)

    const result = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'KA').send(validQuery()).expect(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].customerIds).toEqual(['CUST-1'])
    expect(result.body.totalRecords).toBe(2)

    await request(server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'ADMIN')
      .query({ queryId: result.body.queryId, rowKey: 'ROW-1' }).expect(410)
  })

  it('rechecks effective permission before exposing a cached query result', async () => {
    const { pool, server } = await createTestApp()
    const result = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(200)
    await pool.query(
      `insert into user_permission_overrides (id, user_id, permission_key, effect)
       values ('DENY-ADMIN-MATRIX', 'USER-ADMIN', 'workbench.full_matrix.read', 'deny')`,
    )

    await request(server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'ADMIN')
      .query({ queryId: result.body.queryId, rowKey: 'ROW-1' }).expect(403)
    await request(server).post('/api/inspection/supply-demand-table/export').set('x-test-user', 'ADMIN')
      .send({ queryId: result.body.queryId, format: 'csv' }).expect(403)
  })

  it('invalidates query, detail and export when the same account customer scope changes', async () => {
    const { pool, server } = await createTestApp()
    const result = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'KA').send(validQuery()).expect(200)
    await pool.query("update user_customer_scopes set customer_id = 'CUST-2' where user_id = 'USER-KA'")
    await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'KA')
      .send({ queryId: result.body.queryId }).expect(410)
    await request(server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'KA')
      .query({ queryId: result.body.queryId, rowKey: 'ROW-1' }).expect(410)
    await request(server).post('/api/inspection/supply-demand-table/export').set('x-test-user', 'KA')
      .send({ queryId: result.body.queryId, format: 'csv' }).expect(410)
  })

  it('reuses a snapshot for a new filter without changing the original results or permitting excluded details', async () => {
    let loads = 0
    const { server } = await createTestApp({ loader: async (_pool, _query, periods) => { loads++; return dataset(periods) } })
    const original = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(200)
    const filtered = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN')
      .send({ queryId: original.body.queryId, filter: { kind: 'rule', field: 'onHandQtyTon', op: 'eq', value: 0 } }).expect(200)
    expect(filtered.body.totalRecords).toBe(1)
    expect(filtered.body.queryId).not.toBe(original.body.queryId)
    expect(loads).toBe(1)
    await request(server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'ADMIN')
      .query({ queryId: filtered.body.queryId, rowKey: 'ROW-2' }).expect(404)
    const prior = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN')
      .send({ queryId: original.body.queryId, cursor: original.body.nextCursor }).expect(200)
    expect(prior.body.totalRecords).toBe(2)
    expect(prior.body.items[0].rowKey).toBe('ROW-2')
  })

  it('expires a short-lived result and rolls back its repeatable-read snapshot when loading fails', async () => {
    let current = businessNow.getTime()
    const expiring = await createTestApp({ clock: () => new Date(current) })
    const result = await request(expiring.server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(200)
    current += 5 * 60_000 + 1
    await request(expiring.server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'ADMIN')
      .query({ queryId: result.body.queryId, rowKey: 'ROW-1' }).expect(410)

    const realPool = await createTestPool(false)
    const events: string[] = []
    const trackingPool: Queryable & TransactionCapable = {
      query: realPool.query.bind(realPool),
      connect: async () => {
        const realClient = await (realPool as TransactionCapable).connect()
        const client: TransactionClient = {
          query: async (text, values) => { events.push(text.toLowerCase()); return realClient.query(text, values) },
          release: realClient.release.bind(realClient),
        }
        return client
      },
    }
    const failing = await createTestApp({ pool: trackingPool, loader: async () => { throw new Error('loader failure') } })
    await request(failing.server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(500)
    expect(events).toEqual(expect.arrayContaining(['begin isolation level repeatable read read only', 'rollback']))
    expect(events).not.toContain('commit')
  })

  it('filters detail sources to its selected period while retaining inventory facts', async () => {
    const { server } = await createTestApp()
    const result = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(200)
    const detail = await request(server).get('/api/inspection/supply-demand-table/detail').set('x-test-user', 'ADMIN')
      .query({ queryId: result.body.queryId, rowKey: 'ROW-1', periodKey: '2026-09-07' }).expect(200)

    expect(detail.body.context).toMatchObject({ from: '2026-09-07', to: '2026-09-07' })
    expect(detail.body.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'INV-1', qtyTon: 0 }),
      expect.objectContaining({ id: 'PLAN-1', qtyTon: 0, contributions: [{ date: '2026-09-07', qtyTon: 0 }] }),
    ]))
    expect(detail.body.openingSources).toEqual([
      expect.objectContaining({ id: 'PLAN-1', qtyTon: 8, contributions: [{ date: '2026-09-06', qtyTon: 8 }] }),
    ])
  })

  it('exports actual XLSX values, preserving zero, negatives and null while escaping formula-like text', async () => {
    const { server } = await createTestApp()
    const query = await request(server).post('/api/inspection/supply-demand-table/query').set('x-test-user', 'ADMIN').send(validQuery()).expect(200)
    const body = { queryId: query.body.queryId, format: 'xlsx', scope: 'all', fields: ['productName', 'onHandQtyTon', 'allocatedQtyTon', 'frozenQtyTon'] }
    const all = await request(server).post('/api/inspection/supply-demand-table/export').set('x-test-user', 'ADMIN').send(body).buffer(true).parse(parseBinary).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(all.body)
    const sheet = workbook.getWorksheet('供需明细1')!
    expect(all.headers['x-export-record-count']).toBe('2')
    expect(sheet.getRow(2).values.slice(1)).toEqual(["'=formula text", 0, -12.5])
    expect(sheet.getRow(2).getCell(4).value).toBeNull()
    expect(sheet.getRow(3).values.slice(1)).toEqual(["'+second formula", -3])
    expect(sheet.getRow(3).getCell(3).value).toBeNull()
    expect(sheet.getRow(3).getCell(4).value).toBeNull()

    const page = await request(server).post('/api/inspection/supply-demand-table/export').set('x-test-user', 'ADMIN')
      .send({ ...body, scope: 'page' }).buffer(true).parse(parseBinary).expect(200)
    expect(page.headers['x-export-record-count']).toBe('1')
  })
})
