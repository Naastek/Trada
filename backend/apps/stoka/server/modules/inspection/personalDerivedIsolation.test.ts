import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable } from '../../shared/types.js'

const { calculateReadOnlyProjection } = vi.hoisted(() => ({
  calculateReadOnlyProjection: vi.fn(),
}))

vi.mock('../calculation/calculationFreshness.js', () => ({
  getCalculationFreshness: vi.fn(async () => ({
    status: 'current' as const,
    calculationRunId: 'FORMAL-RUN',
    asOf: '2026-06-15T09:00:00.000Z',
    runDate: '2026-06-15',
    message: null,
  })),
}))

vi.mock('../calculation/readOnlyCalculation.js', () => ({
  calculateReadOnlyProjection,
}))

vi.mock('../customerPlan/customerPlanService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../customerPlan/customerPlanService.js')>(),
  listPlanSupplyInputs: vi.fn(async () => []),
}))

vi.mock('../actualPickup/actualPickupService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../actualPickup/actualPickupService.js')>(),
  listOrderCoverageInputs: vi.fn(async () => ({ orders: [] })),
  listOrderCoverageOrders: vi.fn(async () => []),
}))

vi.mock('../feishuBitable/feishuBitableSettings.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../feishuBitable/feishuBitableSettings.js')>(),
  loadCurrentFeishuSourceKeys: vi.fn(async () => ({ plans: 'plans-current', orders: 'orders-current' })),
}))

vi.mock('../inventory/inventoryService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../inventory/inventoryService.js')>(),
  getConsumptionRate: vi.fn(async () => 0),
  getConsumptionRateDetails: vi.fn(async () => new Map()),
}))

vi.mock('../parameters/parameterService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../parameters/parameterService.js')>(),
  getParameterNumber: vi.fn(async (_pool: Queryable, key: string, fallback: number) => fallback),
}))

import { runWithPersonalPlanViewForTest } from '../customerPlan/personalPlanView.js'
import { getFullMatrix } from './inspectionService.js'
import { loadSupplyDemandDataset } from './supplyDemandDataset.js'
import { SupplyDemandSessions, supplyDemandResponse } from './supplyDemandSession.js'
import type { SupplyDemandPeriod, SupplyDemandQuery } from './supplyDemandTypes.js'

const product = {
  id: 'PROD-1',
  product_code: 'P001',
  product_name: '测试产品',
  product_family: '测试分类',
  specification: '10kg/箱',
  base_unit: '吨',
}

const warehouse = {
  id: 'WH-1',
  warehouse_code: 'W001',
  warehouse_name: '测试仓',
}

function result<T extends QueryResultRow>(rows: T[]): QueryResult<T> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] }
}

function isolatedPool() {
  const sql: string[] = []
  const pool: Queryable = {
    query: async <T extends QueryResultRow = QueryResultRow>(text: string) => {
      sql.push(text)
      if (/\bfrom\s+(alerts|shortages)\b/i.test(text)) {
        throw new Error('personal view queried persisted formal derived state')
      }
      if (text.includes('select distinct product_id') && text.includes('from product_customer_bindings')) {
        return result([{ product_id: 'PROD-1' }] as unknown as T[])
      }
      if (text.includes('select id, product_code, product_name') || text.includes('select p.id, p.product_code')) {
        return result([product] as unknown as T[])
      }
      if (text.includes('select id, warehouse_code, warehouse_name') || text.includes('select w.id, w.warehouse_code')) {
        return result([warehouse] as unknown as T[])
      }
      return result<T>([])
    },
  }
  return { pool, sql }
}

function personalView<T>(work: () => T) {
  return runWithPersonalPlanViewForTest({
    identity: 'personal-view',
    ownerId: 'USER-1',
    sessionFingerprint: 'SESSION-1',
    planSource: 'plans-current',
    expectedRevisions: new Map(),
    amplificationOverrides: new Map([['PLAN-1', '175.00']]),
  }, work)
}

const projection = {
  inputs: {},
  demands: [],
  result: {
    allocations: [],
    replenishmentRequirements: [],
    shortages: [{
      demandId: 'PLAN-1::2026-06-18',
      customerId: 'CUST-1',
      warehouseId: 'WH-1',
      productId: 'PROD-1',
      demandDate: '2026-06-18',
      requiredQtyTon: 25,
      allocatedQtyTon: 0,
      shortageQtyTon: 25,
      affectedWarehouseId: 'WH-1',
      reason: '个人计划即时推演缺货',
      riskLevel: 'P0' as const,
      suggestedAction: '补充船期',
    }],
    alerts: [
      {
        alertType: 'plan_supply_shortage',
        riskLevel: 'P0' as const,
        customerId: 'CUST-1',
        warehouseId: 'WH-1',
        productId: 'PROD-1',
        affectedQtyTon: 25,
        affectedDate: '2026-06-18',
        reason: '个人计划即时推演缺货',
        suggestedAction: '补充船期',
      },
      {
        alertType: 'inventory_runway',
        riskLevel: 'P1' as const,
        customerId: null,
        warehouseId: 'WH-1',
        productId: 'PROD-1',
        affectedQtyTon: 3,
        affectedDate: null,
        reason: '个人视图库存可撑天数待确认',
        suggestedAction: '确认船期',
      },
    ],
  },
}

const periods: SupplyDemandPeriod[] = [
  { key: 'period', label: '本期', start: '2026-06-17', end: '2026-06-21' },
]

const supplyQuery: SupplyDemandQuery = {
  planModel: 'daily_linear',
  from: '2026-06-17',
  to: '2026-06-21',
  mode: 'custom',
  horizonEnds: [],
  customEnds: [],
  layout: 'wide',
  customerIds: [],
  productIds: [],
  warehouseIds: [],
  includeEmpty: true,
  filter: null,
  periodFilter: null,
  sort: [],
  groupBy: [],
  groupSort: [],
  pageSize: 100,
}

describe('personal plan derived-state isolation', () => {
  beforeEach(() => {
    calculateReadOnlyProjection.mockReset()
    calculateReadOnlyProjection.mockResolvedValue(projection)
  })

  it('uses the canonical personal projection for matrix shortages and alerts without exposing a formal run', async () => {
    const { pool, sql } = isolatedPool()
    const matrix = await personalView(() => getFullMatrix(pool, {
      from: '2026-06-17',
      to: '2026-06-21',
      grain: 'day',
      today: '2026-06-15',
      planModel: 'daily_linear',
      customerIds: 'CUST-1',
      productIds: 'PROD-1',
      warehouseIds: 'WH-1',
    }))

    expect(calculateReadOnlyProjection).toHaveBeenCalledWith(pool, {
      today: '2026-06-15', planModel: 'daily_linear',
    })
    expect(sql.some((text) => /\bfrom\s+(alerts|shortages)\b/i.test(text))).toBe(false)
    expect(sql.every((text) => /^\s*(select|with)\b/i.test(text))).toBe(true)
    expect(matrix.calculationRunId).toBeNull()
    expect(matrix.asOf).toBeNull()
    expect(matrix).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(matrix.calculationFreshness).toMatchObject({ status: 'current', calculationRunId: null })
    expect(matrix.summary.openAlertCount).toBe(2)
    expect(matrix.rows[0]?.cells['2026-06-18']).toMatchObject({
      shortageQtyTon: '25.000', openAlertCount: 1, alertRiskLevel: 'P0',
    })
    expect(matrix.rows[0]?.cells['2026-06-17']).toMatchObject({
      openAlertCount: 1, alertRiskLevel: 'P1',
    })
  })

  it('keeps dated and unknown-date personal alerts while hiding formal batch identity in supply-demand data', async () => {
    const { pool, sql } = isolatedPool()
    const dataset = await personalView(() => loadSupplyDemandDataset(
      pool, supplyQuery, periods, '2026-06-15',
    ))

    expect(sql.some((text) => /\bfrom\s+(alerts|shortages)\b/i.test(text))).toBe(false)
    expect(sql.every((text) => /^\s*(select|with)\b/i.test(text))).toBe(true)
    expect(dataset.calculationRunId).toBeNull()
    expect(dataset.calculatedAt).toBeNull()
    expect(dataset).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(dataset.calculationFreshness.status).toBe('current')
    expect(dataset.alerts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'plan_supply_shortage', affectedDate: '2026-06-18', calculationRunId: null }),
      expect.objectContaining({ type: 'inventory_runway', affectedDate: null, calculationRunId: null }),
    ]))
    expect(dataset.rows[0]).toMatchObject({ openAlertCount: 2, undatedAlertCount: 1 })
    expect(dataset.rows[0]?.cells.period).toMatchObject({ openAlertCount: 1, alertRiskLevel: 'P0' })

    const sessions = new SupplyDemandSessions(() => Date.parse('2026-06-15T04:00:00.000Z'))
    const response = supplyDemandResponse(sessions.create(dataset, supplyQuery, 'owner'))
    expect(response).toMatchObject({ isPersonalView: true, readOnly: true })
  })
})
