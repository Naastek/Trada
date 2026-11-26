import { describe, expect, it } from 'vitest'
import {
  applyClipboardPaste,
  buildConsecutiveWeeks,
  buildVisibleWeeks,
  clearSelectionCells,
  computeAutoWeekCount,
  computeMatrixTotals,
  createDraftFromProduct,
  DEFAULT_WEEK_COUNT,
  formatTotalMillis,
  groupWeeksByYear,
  nextIsoWeek,
  reorderRows,
  serializeSelectionToTsv,
  type ProductMatrixDraft,
} from './inventoryMatrixModel'

function sampleDraft(): ProductMatrixDraft {
  return {
    productId: 'SKU-002',
    warehouseGroupId: 'grp-xsy',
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

  it('starts from current week, hides past weeks, and defaults to 12 future weeks', () => {
    const draft = createDraftFromProduct(
      {
        productId: 'SKU-001',
        productCode: 'SKU-001',
        productName: '黄维艺',
        productFamily: '起酥油',
        specification: '16kg/箱',
        hasSavedOrder: true,
        inventoryDate: '2026-11-17',
        transitDate: '2026-11-17',
        weeks: [
          { year: 2026, week: 47, key: '2026-W47', availableDate: '2026-11-22' },
          { year: 2026, week: 48, key: '2026-W48', availableDate: '2026-11-29' },
        ],
        rows: [
          {
            warehouseId: 'WH-1',
            warehouseCode: '01',
            warehouseName: '上海仓',
            portName: '上海',
            sortOrder: 0,
            onHandQtyTon: '100',
            transitByWeek: { '2026-W47': '999', '2026-W48': '50' },
            delayByWeek: {},
          },
        ],
      },
      '2026-11-26', // ISO week 2026-W48
    )

    expect(draft.weeks).toHaveLength(DEFAULT_WEEK_COUNT)
    expect(draft.weeks[0].key).toBe('2026-W48')
    expect(draft.rows[0].transitByWeek['2026-W47']).toBeUndefined()
    expect(draft.rows[0].transitByWeek['2026-W48']).toBe('50')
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
    expect(result.touchedInventory).toBe(true)
    expect(result.touchedTransit).toBe(true)
    expect(result.nextDraft.weeks.map((w) => w.key)).toEqual(['2026-W51', '2026-W52', '2026-W53', '2027-W01'])
    expect(result.nextDraft.rows[0].onHandQty).toBe('1448')
    expect(result.nextDraft.rows[0].transitByWeek['2027-W01']).toBe('121')
    expect(result.nextDraft.rows[1].transitByWeek['2027-W01']).toBe('246')

    const totals = computeMatrixTotals(result.nextDraft)
    expect(formatTotalMillis(totals.inventoryMillis)).toBe('2,179')
    expect(formatTotalMillis(totals.weekTotalsMillis['2027-W01'])).toBe('367')
    expect(formatTotalMillis(totals.grandTransitMillis)).toBe('1,218')
  })

  it('overwrites a selected rectangular range cleanly on paste, fill, clear, and TSV copy', () => {
    const draft = sampleDraft()
    draft.rows[0].transitByWeek = { '2026-W51': '88', '2026-W52': '99' }
    draft.rows[1].transitByWeek = { '2026-W51': '77', '2026-W52': '66' }

    // Paste a 2x1 column into a 2x2 selection -> clears uncovered cells in selection box!
    const overwritten = applyClipboardPaste({
      draft,
      clipboardText: '10\n20',
      startRowIndex: 0,
      startColumn: { kind: 'transit', weekIndex: 0 },
      canWriteInventory: true,
      canWriteShipments: true,
      selectionRange: { minRow: 0, maxRow: 1, minCol: 1, maxCol: 2 },
    })
    expect(overwritten.touchedInventory).toBe(false)
    expect(overwritten.touchedTransit).toBe(true)
    expect(overwritten.nextDraft.rows[0].transitByWeek['2026-W51']).toBe('10')
    expect(overwritten.nextDraft.rows[0].transitByWeek['2026-W52']).toBe('')
    expect(overwritten.nextDraft.rows[1].transitByWeek['2026-W51']).toBe('20')
    expect(overwritten.nextDraft.rows[1].transitByWeek['2026-W52']).toBe('')

    // Serialize selection to TSV
    expect(serializeSelectionToTsv(overwritten.nextDraft, { minRow: 0, maxRow: 1, minCol: 1, maxCol: 2 }, true)).toBe('10\t\n20\t')

    // Clear selection
    const cleared = clearSelectionCells({
      draft: overwritten.nextDraft,
      range: { minRow: 0, maxRow: 1, minCol: 1, maxCol: 2 },
      canWriteInventory: true,
      canWriteShipments: true,
    })
    expect(cleared.nextDraft.rows[0].transitByWeek['2026-W51']).toBe('')
    expect(cleared.nextDraft.rows[1].transitByWeek['2026-W51']).toBe('')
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

  it('computes auto week count from container width and preserves populated far-future weeks', () => {
    expect(computeAutoWeekCount(0, { hasInventoryCol: true, hasTransitCol: true })).toBe(DEFAULT_WEEK_COUNT)
    expect(computeAutoWeekCount(1100, { hasInventoryCol: true, hasTransitCol: true })).toBe(9)
    expect(computeAutoWeekCount(1600, { hasInventoryCol: true, hasTransitCol: true })).toBe(16)

    const weeks = buildConsecutiveWeeks(2026, 48, 12)
    const rows = [
      { warehouseId: 'WH-1', warehouseCode: '01', warehouseName: '上海仓', portName: '上海', onHandQty: '10', transitByWeek: { [weeks[10].key]: '120' }, delayByWeek: {} },
    ]
    // Viewport only fits 8 weeks, but week index 10 (11th week) has data -> must not truncate it
    const preserved = buildVisibleWeeks(weeks, rows, 8, '2026-11-26')
    expect(preserved).toHaveLength(11)
    expect(preserved[10].key).toBe(weeks[10].key)

    // Wide viewport fits 16 weeks -> auto-extends beyond initial 12 weeks
    const expanded = buildVisibleWeeks(weeks, rows, 16, '2026-11-26')
    expect(expanded).toHaveLength(16)
  })

  it('groups consecutive weeks by year for cross-year merged headers and collapses single-year headers', () => {
    const crossYear = buildConsecutiveWeeks(2026, 48, 12) // 2026 W48..W53 (6) + 2027 W1..W6 (6)
    expect(groupWeeksByYear(crossYear)).toEqual([
      { year: 2026, count: 6, startIndex: 0 },
      { year: 2027, count: 6, startIndex: 6 },
    ])

    const singleYear = buildConsecutiveWeeks(2026, 10, 12) // 2026 W10..W21
    expect(groupWeeksByYear(singleYear)).toEqual([
      { year: 2026, count: 12, startIndex: 0 },
    ])
  })
})
