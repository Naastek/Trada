import { describe, expect, it } from 'vitest'
import type { ActualPickupRow } from './types'
import {
  filterAndSortOrderRows,
  numericOrderTotals,
  orderRowCoverage,
  orderCoverageSummary,
  readOrderTableState,
} from './orderTableControls'

function row(overrides: Partial<ActualPickupRow> = {}) {
  const base: ActualPickupRow = {
    id: 'ORDER-001',
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    outboundDate: '2026-05-05',
    qtyTon: '12.000',
    boxQty: 120,
    status: 'posted',
    source: 'feishu',
    createdBy: null,
    createdAt: '2026-05-01T00:00:00.000Z',
    cancelledBy: null,
    cancelledAt: null,
    remark: null,
  }
  const value = { ...base, ...overrides }
  return {
    ...value,
    customerName: value.customerId === 'CUST-001' ? '塔斯汀' : '正新鸡排',
    warehouseName: value.warehouseId === 'WH-001' ? '上海仓' : '天津仓',
    productName: value.productId === 'SKU-001' ? '起酥油' : '人造奶油',
    statusLabel: value.isExpired ? '已过期' : value.status === 'posted' ? '有效' : '已取消',
    coverageLabel: value.hasCoverageRisk ? '覆盖风险' : '覆盖正常',
  }
}

describe('order table controls', () => {
  it('keeps the workspace supplied customer/date order until the user picks a sort', () => {
    const first = row({ id: 'ORDER-PRIORITY', customerId: 'CUST-002', outboundDate: '2026-05-06' })
    const second = row({ id: 'ORDER-SECOND', customerId: 'CUST-001', outboundDate: '2026-05-05' })

    expect(filterAndSortOrderRows([first, second], {
      filters: { query: '', customerIds: [], warehouseIds: [], productIds: [], statuses: [], coverage: [], outboundDate: null, qtyTon: null, boxQty: null },
      sort: [],
    }).map((order) => order.id)).toEqual(['ORDER-PRIORITY', 'ORDER-SECOND'])
  })

  it('filters an order row and applies the complete selected sort stack', () => {
    const orders = [
      row({ id: 'ORDER-SH', qtyTon: '8.000' }),
      row({ id: 'ORDER-TJ', warehouseId: 'WH-002', productId: 'SKU-002', qtyTon: '20.000' }),
    ]

    expect(filterAndSortOrderRows(orders, {
      filters: { query: '天津', customerIds: [], warehouseIds: [], productIds: [], statuses: [], coverage: [], outboundDate: null, qtyTon: null, boxQty: null },
      sort: [{ field: 'qty', direction: 'desc' }],
    }).map((order) => order.id)).toEqual(['ORDER-TJ'])
  })

  it('counts each coverage group shortage once in the visible-result footer', () => {
    const orders = [
      row({ id: 'ORDER-1', coverageKnown: true, hasCoverageRisk: true, coverageShortageQtyTon: '30.000' }),
      row({ id: 'ORDER-2', coverageKnown: true, hasCoverageRisk: true, coverageShortageQtyTon: '30.000' }),
      row({ id: 'ORDER-3', warehouseId: 'WH-002', coverageKnown: true, hasCoverageRisk: true, coverageShortageQtyTon: '8.000' }),
    ]

    expect(orderCoverageSummary(orders)).toEqual({ riskGroupCount: 2, shortageQtyTon: 38, unknownOrderCount: 0 })
  })

  it('keeps effective orders without known coverage and missing numeric values as unknown', () => {
    const unknown = row({ id: 'ORDER-UNKNOWN', coverageKnown: false, hasCoverageRisk: false, qtyTon: null as unknown as string, boxQty: null as unknown as number })
    const known = row({ id: 'ORDER-KNOWN', coverageKnown: true, qtyTon: '10.000', boxQty: 100 })

    expect(orderRowCoverage(unknown)).toBe('unknown')
    expect(filterAndSortOrderRows([unknown, known], {
      filters: { query: '', customerIds: [], warehouseIds: [], productIds: [], statuses: [], coverage: [], outboundDate: null, qtyTon: null, boxQty: null },
      sort: [{ field: 'qty', direction: 'desc' }],
    }).map((order) => order.id)).toEqual(['ORDER-KNOWN', 'ORDER-UNKNOWN'])
    expect(numericOrderTotals([unknown, known])).toEqual({ qtyTon: 10, qtyMissingCount: 1, boxQty: 100, boxMissingCount: 1 })
    expect(orderCoverageSummary([unknown, known])).toEqual({ riskGroupCount: 0, shortageQtyTon: 0, unknownOrderCount: 1 })
  })

  it('restores only valid order-table query state from the URL', () => {
    expect(readOrderTableState('?orderCu=CUST-001&orderWh=WH-001&orderSt=posted,bad&orderCov=unknown,invalid&orderQty=gte:10&orderSort=qty.desc,qty.asc,date.asc')).toEqual({
      filters: {
        query: '', customerIds: ['CUST-001'], warehouseIds: ['WH-001'], productIds: [], statuses: ['posted'], coverage: ['unknown'], outboundDate: null,
        qtyTon: { op: 'gte', value: '10' }, boxQty: null,
      },
      sort: [{ field: 'qty', direction: 'desc' }, { field: 'date', direction: 'asc' }],
    })
  })

  it('drops malformed date and number query filters', () => {
    expect(readOrderTableState('?orderDate=2026-13-40:&orderQty=gte:not-a-number&orderBoxes=between:1:nope').filters).toMatchObject({
      outboundDate: null,
      qtyTon: null,
      boxQty: null,
    })
  })
})
