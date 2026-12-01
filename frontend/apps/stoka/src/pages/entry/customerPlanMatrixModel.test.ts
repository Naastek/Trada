import { describe, expect, it } from 'vitest'
import {
  addMonthColumn,
  applyPlanClipboardPaste,
  buildVisiblePlanMonths,
  computePlanMatrixTotals,
  convertPlanDraftUnit,
  countHistoryMonthsAvailable,
  createPlanCellDraftFromInput,
  createPlanDraftFromProduct,
  extractChangedMonthsForSave,
  resolvePlanCellDraft,
  resolvePlanCellInput,
  type PlanMatrixProductDto,
} from './customerPlanMatrixModel'

const sampleProduct: PlanMatrixProductDto = {
  productId: 'SKU-001',
  productCode: 'SKU-001',
  productName: '紫维艺起酥油',
  productFamily: '起酥油',
  specification: '16kg/箱',
  packageUnit: '箱',
  boxWeightKg: '16',
  matrixVersion: 'v1-hash',
  nonMonthlyPlanCount: 0,
  lockedMonths: {},
  months: [
    addMonthColumn(2026, 12, 0),
    addMonthColumn(2026, 12, 1),
    addMonthColumn(2026, 12, 2),
  ],
  rows: [
    {
      warehouseId: 'WH-001',
      warehouseCode: 'WH-001',
      warehouseName: '上海仓',
      portName: '上海',
      cellsByMonth: {
        '2026-12': { boxQty: 500, qtyTon: '8.000' },
      },
    },
    {
      warehouseId: 'WH-002',
      warehouseCode: 'WH-002',
      warehouseName: '广州仓',
      portName: '广州',
      cellsByMonth: {},
    },
  ],
}

describe('customerPlanMatrixModel', () => {
  it('resolves exact whole-box conversions in ton and box modes', () => {
    expect(resolvePlanCellInput('8', 'ton', '16')).toEqual({
      ok: true,
      empty: false,
      boxQty: 500,
      qtyTon: '8.000',
    })
    expect(resolvePlanCellInput('500', 'box', '16')).toEqual({
      ok: true,
      empty: false,
      boxQty: 500,
      qtyTon: '8.000',
    })
    expect(resolvePlanCellInput('1', 'ton', '16').ok).toBe(false)
    expect(resolvePlanCellInput('12.5', 'box', '16').ok).toBe(false)
  })

  it('converts draft values losslessly between ton and box without losing exact box counts on rounded weights', () => {
    const lightProduct: PlanMatrixProductDto = {
      ...sampleProduct,
      productId: 'SKU-LIGHT',
      boxWeightKg: '0.600',
      rows: [
        {
          warehouseId: 'WH-001',
          warehouseCode: 'WH-001',
          warehouseName: '上海仓',
          portName: '上海',
          cellsByMonth: {
            // 2 boxes * 0.600 kg = 1.2 kg = 0.0012 ton -> rounds to 0.001 ton (ambiguous if re-parsed!)
            '2026-12': { boxQty: 2, qtyTon: '0.001' },
          },
        },
      ],
    }

    const tonDraft = createPlanDraftFromProduct(lightProduct, 'ton')
    expect(tonDraft.rows[0].cellsByMonth['2026-12']?.rawText).toBe('0.001')
    expect(tonDraft.rows[0].cellsByMonth['2026-12']?.confirmedBoxQty).toBe(2)

    const backToBox = convertPlanDraftUnit(tonDraft, 'ton', 'box')
    expect(backToBox.rows[0].cellsByMonth['2026-12']?.rawText).toBe('2')
    expect(backToBox.rows[0].cellsByMonth['2026-12']?.confirmedBoxQty).toBe(2)

    const backToTon = convertPlanDraftUnit(backToBox, 'box', 'ton')
    expect(backToTon.rows[0].cellsByMonth['2026-12']?.rawText).toBe('0.001')
    expect(resolvePlanCellDraft(backToTon.rows[0].cellsByMonth['2026-12'], 'ton', '0.600')).toEqual({
      ok: true,
      empty: false,
      boxQty: 2,
      qtyTon: '0.001',
    })
  })

  it('keeps invalid box input invalid after switching to ton mode (never turns 0.016 box into 1 box)', () => {
    const boxDraft = createPlanDraftFromProduct(sampleProduct, 'box')
    const invalidCell = createPlanCellDraftFromInput('0.016', 'box', '16', '箱')
    expect(invalidCell.confirmedBoxQty).toBeNull()
    expect(invalidCell.inputUnit).toBe('box')

    boxDraft.rows[1].cellsByMonth['2026-12'] = invalidCell
    const switchedToTon = convertPlanDraftUnit(boxDraft, 'box', 'ton')
    const cellAfterSwitch = switchedToTon.rows[1].cellsByMonth['2026-12']
    expect(cellAfterSwitch?.confirmedBoxQty).toBeNull()
    expect(cellAfterSwitch?.inputUnit).toBe('box')

    const validation = resolvePlanCellDraft(cellAfterSwitch, 'ton', '16', '箱')
    expect(validation.ok).toBe(false)
  })

  it('pastes Excel TSV blocks, auto-expands natural months, and skips locked months', () => {
    const draft = createPlanDraftFromProduct(
      {
        ...sampleProduct,
        lockedMonths: {
          '2027-01': { reason: 'multiple_plans', message: '锁定' },
        },
      },
      'box',
    )
    const pasted = applyPlanClipboardPaste({
      draft,
      clipboardText: '100\t200\t300\t400\n50\t60\t70\t80',
      startRowIndex: 0,
      startMonthIndex: 0,
      unit: 'box',
    })
    expect(pasted.appliedRows).toBe(2)
    expect(pasted.expandedMonths).toBe(1)
    expect(pasted.skippedLockedCells).toBe(2)
    expect(pasted.nextDraft.months.map((m) => m.key)).toEqual(['2026-12', '2027-01', '2027-02', '2027-03'])
    // Locked month 2027-01 was NOT overwritten
    expect(pasted.nextDraft.rows[0].cellsByMonth['2027-01']).toBeUndefined()
    expect(pasted.nextDraft.rows[1].cellsByMonth['2027-03']?.confirmedBoxQty).toBe(80)

    const totals = computePlanMatrixTotals(pasted.nextDraft, pasted.nextDraft.months, 'box')
    expect(totals.grandBoxTotal).toBe(1000)
    expect(totals.grandTonTotal).toBe('16')
  })

  it('prepends historical months without dropping future months and excludes history from save', () => {
    expect(countHistoryMonthsAvailable('2026-12', null)).toBe(0)
    expect(countHistoryMonthsAvailable('2026-12', '2026-12')).toBe(0)
    expect(countHistoryMonthsAvailable('2026-12', '2026-08')).toBe(4)

    const productWithHistory: PlanMatrixProductDto = {
      ...sampleProduct,
      earliestHistoryMonth: '2026-08',
      rows: [
        {
          ...sampleProduct.rows[0],
          cellsByMonth: {
            '2026-10': { boxQty: 250, qtyTon: '4.000' },
            '2026-12': { boxQty: 500, qtyTon: '8.000' },
          },
        },
        sampleProduct.rows[1],
      ],
    }
    const draft = createPlanDraftFromProduct(productWithHistory, 'ton')
    const defaultMonths = buildVisiblePlanMonths(draft.months, draft.rows, 6, '2026-12', 0)
    expect(defaultMonths[0].key).toBe('2026-12')
    expect(defaultMonths).toHaveLength(6)

    const expandedMonths = buildVisiblePlanMonths(draft.months, draft.rows, 6, '2026-12', 3)
    expect(expandedMonths.map((m) => m.key)).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
      '2027-04',
      '2027-05',
    ])

    // Even if historical cells were mutated in draft, extractChangedMonthsForSave ignores < currentMonth
    draft.rows[0].cellsByMonth['2026-10'] = createPlanCellDraftFromInput('99', 'ton', '16')
    expect(extractChangedMonthsForSave(draft, productWithHistory, expandedMonths, 'ton', '2026-12')).toEqual([])
  })
})
