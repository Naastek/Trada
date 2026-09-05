import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import { PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness.js'
import type { Queryable } from '../../shared/types.js'
import { listActualPickups } from './actualPickupService.js'

function result<T extends QueryResultRow>(rows: T[]): QueryResult<T> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] }
}

function pickupRow(shortage: string | null, outboundDate = '2099-01-10', status = 'posted') {
  return {
    id: 'ORDER-001',
    customer_id: 'CUSTOMER-001',
    warehouse_id: 'WAREHOUSE-001',
    product_id: 'PRODUCT-001',
    outbound_date: outboundDate,
    qty_ton: '8.000',
    box_qty: 500,
    status,
    source: 'feishu_bitable',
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
  outboundDate?: string
  status?: string
}): Queryable {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>(text: string) => {
      if (text.includes('from calculation_runs')) {
        return result(options.run ? [{
          ...options.run,
          created_at: options.run.created_at ?? '2099-01-01T00:00:00.000Z',
        }] : []) as QueryResult<T>
      }
      if (text.includes('from operation_logs')) {
        return result(options.auditedRunDate
          ? [{ new_value: { runDate: options.auditedRunDate } }]
          : []) as QueryResult<T>
      }
      if (text.includes('from actual_pickups ap')) {
        return result([pickupRow(options.shortage, options.outboundDate, options.status)]) as QueryResult<T>
      }
      if (text.includes('from parameters where key = $1')) {
        return result([{ value_json: options.leadDays ?? 14 }]) as QueryResult<T>
      }
      throw new Error(`Unexpected query: ${text}`)
    },
  }
}

describe('listActualPickups coverage contract', () => {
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
      outboundDate: '2099-01-08',
    }), {})
    expect(boundaryRows[0]).toMatchObject({
      coverageKnown: true,
      coverageShortageQtyTon: '0.000',
      hasCoverageRisk: false,
    })

    for (const outboundDate of ['2099-01-09', '2099-01-15']) {
      const rows = await listActualPickups(poolFor({
        run: { id: 'RUN-CURRENT', summary_json: { planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, runDate: '2099-01-01' } },
        shortage: '3.500',
        leadDays: 7,
        outboundDate,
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
      outboundDate: '2026-06-05',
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
      outboundDate: '2026-06-05',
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
      outboundDate: '2099-01-05',
    }), {})

    expect(rows[0]).toMatchObject({
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
    })
  })
})
