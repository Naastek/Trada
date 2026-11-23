import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import { PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness.js'
import type { Queryable } from '../../shared/types.js'
import { listActualPickups, listOrderCoverageInputs } from './actualPickupService.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract.js'

const currentOrderSource = feishuBitableSourceKey('app-token', 'order-table', parseFieldMapping(null).orders)!
const settingsRow = { bitable_app_token: 'app-token', order_table_id: 'order-table' }
const currentSourceFingerprint = createHash('sha256').update(JSON.stringify({
  keys: { plans: null, orders: currentOrderSource },
  stock: [],
  demand: [settingsRow],
  publication: [],
})).digest('hex')

function result<T extends QueryResultRow>(rows: T[]): QueryResult<T> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] }
}

function pickupRow(shortage: string | null, arrivalDate = '2099-01-10', status = 'posted') {
  return {
    id: 'ORDER-001',
    customer_id: 'CUSTOMER-001',
    warehouse_id: 'WAREHOUSE-001',
    product_id: 'PRODUCT-001',
    arrival_date: arrivalDate,
    qty_ton: '8.000',
    box_qty: 500,
    status,
    source: currentOrderSource,
    feishu_record_id: 'RECORD-001',
    created_by: null,
    created_at: '2099-01-01T00:00:00.000Z',
    cancelled_by: null,
    cancelled_at: null,
    remark: null,
    coverage_shortage_qty_ton: shortage,
  }
}

function poolFor(options: {
  run?: { id: string; summary_json: Record<string, unknown> | null; created_at?: string }
  auditedRunDate?: string | null
  shortage: string | null
  leadDays?: number
  arrivalDate?: string
  status?: string
}): Queryable {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>(text: string) => {
      if (text.includes('from calculation_runs')) {
        return result(options.run ? [{
          ...options.run,
          created_at: options.run.created_at ?? '2099-01-01T00:00:00.000Z',
          summary_json: options.run.summary_json?.planCalculationSemantics === PLAN_CALCULATION_SEMANTICS
            ? { ...options.run.summary_json, sourceFingerprint: currentSourceFingerprint }
            : options.run.summary_json,
        }] : []) as QueryResult<T>
      }
      if (text.includes('from feishu_inventory_settings')) {
        return result([]) as QueryResult<T>
      }
      if (text.includes('select line.id, line.delay_days from shipment_schedule_lines')) {
        return { rows: [], rowCount: 0 }
      }
      if (text.includes('from plan_amplification_publications')) {
        return result([]) as QueryResult<T>
      }
      if (text.includes('from feishu_bitable_settings')) {
        return result([settingsRow]) as QueryResult<T>
      }
      if (text.includes('from operation_logs')) {
        return result(options.auditedRunDate
          ? [{ new_value: { runDate: options.auditedRunDate } }]
          : []) as QueryResult<T>
      }
      if (text.includes('from actual_pickups ap')) {
        return result([pickupRow(options.shortage, options.arrivalDate, options.status)]) as QueryResult<T>
      }
      if (text.includes('from parameters where key = $1')) {
        return result([{ value_json: options.leadDays ?? 14 }]) as QueryResult<T>
      }
      if (text.includes('from folio_business_snapshots')) {
        return result([]) as QueryResult<T>
      }
      throw new Error(`Unexpected query: ${text}`)
    },
  }
}

describe('listActualPickups coverage contract', () => {
  it('marks a posted order expired at Shanghai midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const pool = poolFor({ shortage: null, arrivalDate: '2026-09-02' })
      vi.setSystemTime(new Date('2026-09-02T15:59:59Z'))
      expect((await listActualPickups(pool, {}))[0]?.isExpired).toBe(false)
      vi.setSystemTime(new Date('2026-09-02T16:00:00Z'))
      expect((await listActualPickups(pool, {}))[0]?.isExpired).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns a confirmed zero when the current read model has no shortage alert', async () => {
    const rows = await listActualPickups(poolFor({
      run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
      shortage: null,
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '0.000',
      hasCoverageRisk: false,
    })
  })

  it('keeps coverage unknown when no calculation exists', async () => {
    const rows = await listActualPickups(poolFor({ shortage: null }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
    })
  })

  it('does not expose shortage values from a stale calculation', async () => {
    const rows = await listActualPickups(poolFor({
      run: { id: 'RUN-STALE', summary_json: { planCalculationSemantics: 'retired-semantics' } },
      shortage: '3.500',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
    })
  })

  it('returns a positive shortage from the current read model', async () => {
    const rows = await listActualPickups(poolFor({
      run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
      shortage: '3.500',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '3.500',
      hasCoverageRisk: true,
    })
  })

  it('does not claim coverage for a cancelled order outside the calculation input', async () => {
    const rows = await listActualPickups(poolFor({
      run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
      shortage: null,
      status: 'cancelled',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
    })
  })

  it('confirms day seven but keeps days 8–14 unknown when the calculation only covers seven days', async () => {
    const boundaryRows = await listActualPickups(poolFor({
      run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
      shortage: null,
      leadDays: 7,
      arrivalDate: '2099-01-08',
    }), {})
    expect(boundaryRows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '0.000',
      hasCoverageRisk: false,
    })

    for (const arrivalDate of ['2099-01-09', '2099-01-15']) {
      const rows = await listActualPickups(poolFor({
        run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
        shortage: '3.500',
        leadDays: 7,
        arrivalDate,
      }), {})

      expect(rows[0]).toMatchObject({
        coverageKnown: false,
        coverageShortageQtyTon: null,
        hasCoverageRisk: false,
      })
    }
  })

  it('uses the recorded calculation business date instead of the wall-clock creation time', async () => {
    const rows = await listActualPickups(poolFor({
      run: {
        id: 'RUN-BACKDATED',
        created_at: '2099-04-01T08:00:00.000Z',
        summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2026-06-01' },
      },
      shortage: '3.500',
      arrivalDate: '2026-06-05',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '3.500',
      hasCoverageRisk: true,
    })
  })

  it('recovers an old calculation business date from its audit record', async () => {
    const rows = await listActualPickups(poolFor({
      run: {
        id: 'RUN-AUDITED',
        created_at: '2099-04-01T08:00:00.000Z',
        summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS },
      },
      auditedRunDate: '2026-06-01',
      shortage: null,
      arrivalDate: '2026-06-05',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '0.000',
      hasCoverageRisk: false,
    })
  })

  it('keeps old calculations unknown when no reliable business date is recorded', async () => {
    const rows = await listActualPickups(poolFor({
      run: {
        id: 'RUN-UNDATED',
        created_at: '2099-01-01T00:00:00.000Z',
        summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS },
      },
      shortage: '3.500',
      arrivalDate: '2099-01-05',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
    })
  })
})

describe('listOrderCoverageInputs bounded reads', () => {
  it('limits returned orders to the requested window and dimensions', async () => {
    const calls: Array<{ text: string; params: unknown[] | undefined }> = []
    const pool: Queryable = {
      query: async <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => {
        calls.push({ text, params })
        if (text.includes('from feishu_bitable_settings')) {
          return result([{ bitable_app_token: 'app-token', order_table_id: 'order-table' }]) as QueryResult<T>
        }
        if (text.includes('from actual_pickups ap')) {
          return result([{
            id: 'ORDER-001', customer_id: 'CUST-001', warehouse_id: 'WAREHOUSE-001',
            product_id: 'PRODUCT-001', arrival_date: '2099-01-10', qty_ton: '8.000',
          }]) as QueryResult<T>
        }
        throw new Error(`Unexpected query: ${text}`)
      },
    }

    const input = await listOrderCoverageInputs(pool, {
      today: '2099-01-01',
      to: '2099-01-31',
      customerIds: ['CUST-001'],
      warehouseIds: ['WAREHOUSE-001'],
      productIds: ['PRODUCT-001'],
    })

    expect(input.orders).toHaveLength(1)
    expect(input).not.toHaveProperty('horizons')
    expect(calls[1]?.text).toContain("to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date")
    expect(calls[1]?.text).toContain('ap.source = $2')
    expect(calls[1]?.text).toContain('ap.arrival_date <= $3')
    expect(calls[1]?.text).toContain('ap.customer_id in ($4)')
    expect(calls[1]?.text).toContain('ap.warehouse_id in ($5)')
    expect(calls[1]?.text).toContain('ap.product_id in ($6)')
    expect(calls[1]?.params).toEqual([
      '2099-01-01', currentOrderSource, '2099-01-31', 'CUST-001', 'WAREHOUSE-001', 'PRODUCT-001',
    ])
    expect(calls).toHaveLength(2)
    expect(calls.some((call) => call.text.includes("to_char(max(arrival_date), 'YYYY-MM-DD') as horizon"))).toBe(false)
  })
})
