import { describe, expect, it } from 'vitest'
import {
  applyClipboardPaste,
  buildConsecutiveWeeks,
  computeMatrixTotals,
  formatTotalMillis,
  nextIsoWeek,
  reorderRows,
  type ProductMatrixDraft,
} from './inventoryMatrixModel'

function sampleDraft(): ProductMatrixDraft {
  return {
    productId: 'SKU-002',
    inventoryDate: '2026-11-17',
    transitDate: '2026-11-17',
    weeks: buildConsecutiveWeeks(2026, 51, 3), // 2026 W51, W52, W53
    rows: [
      { warehouseId: 'WH-CQ', warehouseCode: '03-CQ', warehouseName: '重庆仓', portName: '重庆', onHandQty: '0', transitByWeek: {}, delayByWeek: {} },
      { warehouseId: 'WH-DL', warehouseCode: '09-DL', warehouseName: '辽宁大连仓', portName: '大连', onHandQty: '0', transitByWeek: {}, delayByWeek: {} },
      { warehouseId: 'WH-SH', warehouseCode: '02-SH', warehouseName: '上海仓', portName: '上海', onHandQty: '0', transitByWeek: {}, delayByWeek: {} },
    ],
  }
}

describe('inventoryMatrixModel', () => {
  it('rolls ISO weeks cleanly across year boundaries (53-week year 2026 -> 2027 W01)', () => {
    expect(nextIsoWeek(2026, 52)).toEqual({ year: 2026, week: 53 })
    expect(nextIsoWeek(2026, 53)).toEqual({ year: 2027, week: 1 })
    const weeks = buildConsecutiveWeeks(2026, 52, 3)
    expect(weeks.map((w) => w.key)).toEqual(['2026-W52', '2026-W53', '2027-W01'])
    expect(weeks[2].availableDate).toBe('2027-01-10')
  })

  it('pastes an Excel rectangular range with commas, auto-expands cross-year week columns, and computes totals', () => {
    const draft = sampleDraft()
    // 3 rows x 5 cols: Inventory + W51, W52, W53, and auto-expanded 2027-W01!
    const tsv = [
      '1,448\t\t367\t363\t121',
      '1\t\t\t\t246',
      '730\t121\t\t\t',
      '',
    ].join('\r\n')

    const result = applyClipboardPaste({
      draft,
      clipboardText: tsv,
      startRowIndex: 0,
      startColumn: { kind: 'inventory' },
      canWriteInventory: true,
      canWriteShipments: true,
    })

    expect(result.appliedRows).toBe(3)
    expect(result.appliedCols).toBe(5)
    expect(result.expandedWeeks).toBe(1)
    expect(result.overflowRows).toBe(0)
    expect(result.invalidCells).toEqual([])
    expect(result.nextDraft.weeks.map((w) => w.key)).toEqual(['2026-W51', '2026-W52', '2026-W53', '2027-W01'])
    expect(result.nextDraft.rows[0].onHandQty).toBe('1448')
    expect(result.nextDraft.rows[0].transitByWeek['2027-W01']).toBe('121')
    expect(result.nextDraft.rows[1].transitByWeek['2027-W01']).toBe('246')

    const totals = computeMatrixTotals(result.nextDraft)
    expect(formatTotalMillis(totals.inventoryMillis)).toBe('2,179')
    expect(formatTotalMillis(totals.weekTotalsMillis['2027-W01'])).toBe('367')
    expect(formatTotalMillis(totals.grandTransitMillis)).toBe('1,218')
  })

  it('reports overflow rows and invalid pasted text without corrupting structure', () => {
    const draft = sampleDraft()
    const tsv = '10\t20\n30\tbad\n40\t50\n60\t70'
    const result = applyClipboardPaste({
      draft,
      clipboardText: tsv,
      startRowIndex: 1,
      startColumn: { kind: 'inventory' },
      canWriteInventory: true,
      canWriteShipments: true,
    })
    expect(result.appliedRows).toBe(2)
    expect(result.overflowRows).toBe(2)
    expect(result.invalidCells).toEqual([{ rowLabel: '上海仓', colLabel: '第 51 周', rawValue: 'bad' }])
  })

  it('reorders whole warehouse rows cleanly', () => {
    const draft = sampleDraft()
    const moved = reorderRows(draft.rows, 2, 0)
    expect(moved.map((r) => r.warehouseId)).toEqual(['WH-SH', 'WH-CQ', 'WH-DL'])
  })
})
