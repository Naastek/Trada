import { describe, expect, it } from 'vitest'
import { planDto, type CustomerPlanRow, type CustomerPlanSplitRow } from './customerPlanDto.js'

const row: CustomerPlanRow = {
  id: 'P1', customer_id: 'C1', product_id: 'SKU1', plan_start_date: '2026-01-01', plan_end_date: '2026-01-31',
  total_qty_ton: '1.250', total_box_qty: 125, amplification_pct: '110', amplification_revision: 2,
  source: 'manual', status: 'active', feishu_record_id: null, created_by: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
}
const split = (id: string, warehouseId: string): CustomerPlanSplitRow => ({
  id, plan_id: 'P1', customer_id: 'C1', warehouse_id: warehouseId, product_id: 'SKU1',
  split_qty_ton: '0.625', split_box_qty: 63,
})

describe('customer plan DTO boundary', () => {
  it('preserves zero quantities, duplicate rows, and the original input objects', () => {
    const input = { ...row, total_qty_ton: '0', total_box_qty: 0, amplification_pct: '0', amplification_revision: 0 }
    const duplicated = { ...split('S0', 'W0'), split_qty_ton: '0', split_box_qty: 0 }
    const splits = [duplicated, duplicated]
    const before = JSON.stringify([input, splits])
    const dto = planDto(input, splits)
    expect(dto).toMatchObject({ totalQtyTon: '0.000', totalBoxQty: 0, amplificationPct: '0.00', amplificationRevision: 0 })
    expect(dto.splits.map(entry => [entry.id, entry.splitQtyTon, entry.splitBoxQty])).toEqual([['S0', '0.000', 0], ['S0', '0.000', 0]])
    expect(JSON.stringify([input, splits])).toBe(before)
  })

  it('preserves nullable source identity and an empty split list', () => {
    const dto = planDto(row, [])
    expect(dto.feishuRecordId).toBeNull()
    expect(dto.createdBy).toBeNull()
    expect(dto.splits).toEqual([])
    expect(dto.totalQtyTon).toBe('1.250')
  })

  it('preserves the supplied split order and warehouse aliases', () => {
    const dto = planDto(row, [split('S2', 'W2'), split('S1', 'W1')])
    expect(dto.splits.map((entry) => entry.id)).toEqual(['S2', 'S1'])
    expect(dto.splits.map((entry) => [entry.mappedWarehouseId, entry.warehouseId])).toEqual([['W2', 'W2'], ['W1', 'W1']])
  })
})
