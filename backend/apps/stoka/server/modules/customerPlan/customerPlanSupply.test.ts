// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import {
  DEFAULT_PLAN_MODEL,
  PLAN_MODELS,
  parsePlanModel,
  derivePlanLifecycleStatus,
  derivePlanRemainingWindow,
  expandPlanSupplyDemands,
  expandPlanSupplyWeeklyDemands,
  listPlanSupplyInputs,
  allocateCycleOrders,
  type PlanSupplyInputRow,
} from './customerPlanService'
import type { Queryable } from '../../shared/types'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract'

function supplyRow(overrides: Partial<PlanSupplyInputRow> = {}): PlanSupplyInputRow {
  return {
    splitId: 'SPLIT-001',
    planId: 'PLAN-001',
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-01',
    planEndDate: '2026-06-30',
    splitQtyTon: 1000,
    splitBoxQty: (overrides.splitQtyTon ?? 1000) * 100,
    packageWeightKg: 10,
    bufferedQtyTon: 1200,
    orderedBoxQty: 0,
    scheduleStartDate: '2026-06-01',
    lifecycleStatus: 'not_started',
    remainingStartDate: '2026-06-01',
    remainingEndDate: '2026-06-30',
    ...overrides,
  }
}

describe('derivePlanLifecycleStatus', () => {
  it('marks plans ended before today as expired even when fully ordered', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-05-01',
        planEndDate: '2026-05-31',
        today: '2026-06-11',
      }),
    ).toBe('expired')
  })

  it('marks plans as superseded only when orders cover the effective plan quantity', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        today: '2026-05-20',
        orderedBoxQty: 100,
        effectiveBoxQty: 100,
      }),
    ).toBe('superseded')
    expect(derivePlanLifecycleStatus({
      planStartDate: '2026-06-01', planEndDate: '2026-06-30', today: '2026-06-11',
      orderedBoxQty: 300, effectiveBoxQty: 200,
      allSplitsFulfilled: false,
    })).toBe('in_progress')
  })

  it('marks started plans as in_progress and future plans as not_started', () => {
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        today: '2026-06-11',
      }),
    ).toBe('in_progress')
    expect(
      derivePlanLifecycleStatus({
        planStartDate: '2026-07-01',
        planEndDate: '2026-07-31',
        today: '2026-06-11',
      }),
    ).toBe('not_started')
  })
})

describe('derivePlanRemainingWindow', () => {
  it('keeps the full window for future plans', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-07-01',
        planEndDate: '2026-07-31',
        today: '2026-06-11',
      }),
    ).toEqual({ start: '2026-07-01', end: '2026-07-31' })
  })

  it('starts at today for in-progress plans', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-30',
        today: '2026-06-11',
      }),
    ).toEqual({ start: '2026-06-11', end: '2026-06-30' })
  })

  it('expires after the cycle end', () => {
    expect(
      derivePlanRemainingWindow({
        planStartDate: '2026-05-01',
        planEndDate: '2026-05-31',
        today: '2026-06-11',
      }),
    ).toBeNull()
  })
})

describe('expandPlanSupplyWeeklyDemands', () => {
  it('splits a full-month window into ISO week shares without losing packages', () => {
    const points = expandPlanSupplyWeeklyDemands([supplyRow()])
    expect(points.map((point) => point.demandDate)).toEqual([
      '2026-06-01',
      '2026-06-08',
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(points.map((point) => point.bufferedQtyTon)).toEqual(points.map((point) => point.splitQtyTon))
    const bufferedTotal = points.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
    expect(bufferedTotal).toBeCloseTo(1000, 6)
    const splitTotal = points.reduce((sum, point) => sum + point.splitQtyTon, 0)
    expect(splitTotal).toBeCloseTo(1000, 6)
  })

  it('redistributes the full-plan remainder across days left in the cycle', () => {
    const points = expandPlanSupplyWeeklyDemands([
      supplyRow({ orderedBoxQty: 33330, scheduleStartDate: '2026-06-11', remainingStartDate: '2026-06-11' }),
    ])
    expect(points.map((point) => point.demandDate)).toEqual([
      '2026-06-11',
      '2026-06-15',
      '2026-06-22',
      '2026-06-29',
    ])
    expect(points[0].weekStart).toBe('2026-06-08')
    expect(points.map((point) => point.bufferedQtyTon)).toEqual(points.map((point) => point.splitQtyTon))
    const bufferedTotal = points.reduce((sum, point) => sum + point.bufferedQtyTon, 0)
    expect(bufferedTotal).toBeCloseTo(666.7, 6)
  })

  it('emits nothing for fully superseded windows and is deterministic', () => {
    const superseded = supplyRow({ remainingStartDate: null, remainingEndDate: null })
    expect(expandPlanSupplyWeeklyDemands([superseded])).toEqual([])
    expect(expandPlanSupplyDemands([superseded], 'daily_linear', {
      outputFrom: '2026-06-10', outputTo: '2026-06-20',
    })).toEqual([])
    const rows = [supplyRow({ orderedBoxQty: 33330, scheduleStartDate: '2026-06-11', remainingStartDate: '2026-06-11' })]
    expect(expandPlanSupplyWeeklyDemands(rows)).toEqual(expandPlanSupplyWeeklyDemands(rows))
  })
})

describe('expandPlanSupplyDemands', () => {
  it.each(PLAN_MODELS)('amplifies the full plan once before subtracting orders for %s', (model) => {
    const points = expandPlanSupplyDemands([supplyRow({ amplificationPct: 150, bufferedQtyTon: 1200,
      orderedBoxQty: 33330, scheduleStartDate: '2026-06-11', remainingStartDate: '2026-06-11' })], model)
    expect(points.reduce((sum, point) => sum + point.splitQtyTon, 0)).toBeCloseTo(666.7)
    expect(points.reduce((sum, point) => sum + point.bufferedQtyTon, 0)).toBeCloseTo(1166.7)
  })
  it.each(PLAN_MODELS)('ignores legacy reserve values for the %s baseline', (model) => {
    expect(expandPlanSupplyDemands([supplyRow({ bufferedQtyTon: 1200 })], model))
      .toEqual(expandPlanSupplyDemands([supplyRow({ bufferedQtyTon: 1000 })], model))
  })
  it('uses ISO week linear splitting as the default model', () => {
    expect(DEFAULT_PLAN_MODEL).toBe('iso_week_linear')
    const points = expandPlanSupplyDemands([supplyRow({
      splitQtyTon: 300,
      bufferedQtyTon: 300,
    })])

    expect(points.map((point) => [point.demandDate, point.bufferedQtyTon])).toEqual([
      ['2026-06-01', 70],
      ['2026-06-08', 70],
      ['2026-06-15', 70],
      ['2026-06-22', 70],
      ['2026-06-29', 20],
    ])
  })

  it('retires the monthly model and falls back to weekly for legacy preferences', () => {
    expect(PLAN_MODELS).toEqual(['iso_week_linear', 'daily_linear'])
    const model = parsePlanModel('month_start_full')
    expect(model).toBe('iso_week_linear')
    const points = expandPlanSupplyDemands([supplyRow({ splitQtyTon: 300, bufferedQtyTon: 300 })], model)
    expect(points.map((point) => point.splitQtyTon)).toEqual([70, 70, 70, 70, 20])
  })

  it('splits the remaining plan by day for the daily model', () => {
    const points = expandPlanSupplyDemands(
      [supplyRow({ splitQtyTon: 300, bufferedQtyTon: 300 })],
      'daily_linear',
    )

    expect(points).toHaveLength(30)
    expect(points.slice(0, 3).map((point) => [point.demandDate, point.bufferedQtyTon])).toEqual([
      ['2026-06-01', 10],
      ['2026-06-02', 10],
      ['2026-06-03', 10],
    ])
    expect(points.at(-1)).toEqual(expect.objectContaining({
      demandDate: '2026-06-30',
      bufferedQtyTon: 10,
    }))
  })

  it('clips daily output without changing the whole-plan daily rate', () => {
    const points = expandPlanSupplyDemands(
      [supplyRow({ splitQtyTon: 300, bufferedQtyTon: 300 })],
      'daily_linear',
      { outputFrom: '2026-06-10', outputTo: '2026-06-12' },
    )

    expect(points.map((point) => [point.demandDate, point.bufferedQtyTon])).toEqual([
      ['2026-06-10', 10],
      ['2026-06-11', 10],
      ['2026-06-12', 10],
    ])
  })

  it('keeps an ISO-week point whole when its demand date is inside the output bound', () => {
    const points = expandPlanSupplyDemands(
      [supplyRow({ splitQtyTon: 300, bufferedQtyTon: 300 })],
      'iso_week_linear',
      { outputTo: '2026-06-15' },
    )

    expect(points.map((point) => [point.demandDate, point.bufferedQtyTon])).toEqual([
      ['2026-06-01', 70],
      ['2026-06-08', 70],
      ['2026-06-15', 70],
    ])
  })

  it('keeps the remaining days when an explicit output start falls midweek', () => {
    const points = expandPlanSupplyDemands(
      [supplyRow({ splitQtyTon: 300, bufferedQtyTon: 300 })],
      'iso_week_linear',
      { outputFrom: '2026-06-10', outputTo: '2026-06-12' },
    )

    expect(points).toEqual([
      expect.objectContaining({
        demandDate: '2026-06-10',
        weekStart: '2026-06-08',
        weekEnd: '2026-06-14',
        bufferedQtyTon: 50,
      }),
    ])
  })
})

describe('same-cycle order allocation', () => {
  it('counts orders once across plans and leaves no phantom remainder when effective capacities differ', () => {
    const first = { splitId: 'A', customerId: 'C', warehouseId: 'W', productId: 'SKU',
      planStartDate: '2026-06-01', planEndDate: '2026-06-30', splitBoxQty: 100, amplificationPct: 100 }
    const second = { ...first, splitId: 'B', amplificationPct: 150 }
    const nextCycle = { ...first, splitId: 'C', planStartDate: '2026-07-01', planEndDate: '2026-07-31' }
    const orders = new Map([
      [JSON.stringify(['C', 'W', 'SKU', '2026-06-01', '2026-06-30']), 220],
      [JSON.stringify(['C', 'W', 'SKU', '2026-07-01', '2026-07-31']), 10],
    ])
    const allocated = allocateCycleOrders([first, second, nextCycle], orders)
    expect((allocated.get('A') ?? 0) + (allocated.get('B') ?? 0)).toBe(220)
    expect(250 - (allocated.get('A') ?? 0) - (allocated.get('B') ?? 0)).toBe(30)
    expect(allocated.get('C')).toBe(10)
    expect(allocateCycleOrders([first, second], new Map([[JSON.stringify(['C', 'W', 'SKU', '2026-06-01', '2026-06-30']), 999]])))
      .toEqual(new Map([['A', 100], ['B', 150]]))
  })
})

describe('listPlanSupplyInputs bounded reads', () => {
  it('limits plan rows while allocating only exact-cycle orders by quantity', async () => {
    const calls: Array<{ text: string; params: unknown[] | undefined }> = []
    const pool: Queryable = {
      query: async <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => {
        calls.push({ text, params })
        if (text.includes('from feishu_bitable_settings')) {
          return {
            rows: [{ bitable_app_token: 'app-token', plan_table_id: 'plan-table', order_table_id: 'order-table' }],
            rowCount: 1, command: 'SELECT', oid: 0, fields: [],
          } as QueryResult<T>
        }
        if (text.includes('from plan_amplification_publications')) {
          return {
            rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [],
          } as QueryResult<T>
        }
        if (text.includes('with cycles as')) {
          return {
            rows: [{ customer_id: 'CUST-001', warehouse_id: 'WH-001', product_id: 'SKU-001',
              plan_start_date: '2026-06-01', plan_end_date: '2026-06-30', ordered_box_qty: '20000' }],
            rowCount: 1, command: 'SELECT', oid: 0, fields: [],
          } as QueryResult<T>
        }
        if (text.includes('from customer_plan_splits s')) {
          return {
            rows: [{
              split_id: 'SPLIT-001', plan_id: 'PLAN-001', customer_id: 'CUST-001',
              warehouse_id: 'WH-001', product_id: 'SKU-001', plan_start_date: '2026-06-01',
              plan_end_date: '2026-06-30', split_qty_ton: '300',
              split_box_qty: 30000, box_weight_kg: '10', customer_name: '客户', warehouse_name: '仓库', product_name: '产品',
            }],
            rowCount: 1, command: 'SELECT', oid: 0, fields: [],
          } as QueryResult<T>
        }
        throw new Error(`Unexpected query: ${text}`)
      },
    }

    const rows = await listPlanSupplyInputs(pool, {
      today: '2026-06-10',
      to: '2026-06-21',
      customerIds: ['CUST-001'],
      warehouseIds: ['WH-001'],
      productIds: ['SKU-001'],
      validOnly: true,
    })

    expect(rows[0]).toMatchObject({
      remainingStartDate: '2026-06-10',
      scheduleStartDate: '2026-06-10', orderedBoxQty: 20000,
    })
    expect(rows[0]).not.toHaveProperty('horizon')
    expect(calls[2]?.text).toContain("to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date")
    expect(calls[2]?.text).toContain("to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date")
    expect(calls[2]?.text).toContain('p.source = $2')
    expect(calls[2]?.text).toContain('p.plan_start_date <= $3')
    expect(calls[2]?.params).toEqual([
      '2026-06-10', feishuBitableSourceKey('app-token', 'plan-table', parseFieldMapping(null).plans),
      '2026-06-21', 'CUST-001', 'WH-001', 'SKU-001',
    ])
    expect(calls).toHaveLength(4)
    expect(calls.some((call) => call.text.includes("to_char(max(outbound_date), 'YYYY-MM-DD') as horizon"))).toBe(false)
    expect(calls[3]?.text).toContain('ap.outbound_date >= cycles.plan_start_date')
    expect(calls[3]?.text).toContain('ap.outbound_date <= cycles.plan_end_date')
  })
})
