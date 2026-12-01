import type { XsyWarehouseCandidate } from './inventoryMatrixModel'

export type PlanQuantityUnit = 'ton' | 'box'

export type PlanMatrixMonthColumn = {
  key: string
  year: number
  month: number
  startDate: string
  endDate: string
}

export type PlanMatrixLockedMonth = {
  reason: 'multiple_plans' | 'hidden_warehouses'
  message: string
}

export type PlanMatrixCellDto = {
  boxQty: number
  qtyTon: string
}

export type PlanMatrixRowDto = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  portName: string
  cellsByMonth: Record<string, PlanMatrixCellDto>
}

export type PlanMatrixProductDto = {
  productId: string
  productCode: string
  productName: string
  productFamily: string
  specification: string
  packageUnit: string
  boxWeightKg: string
  matrixVersion: string
  nonMonthlyPlanCount: number
  earliestHistoryMonth?: string | null
  lockedMonths?: Record<string, PlanMatrixLockedMonth>
  months: PlanMatrixMonthColumn[]
  rows: PlanMatrixRowDto[]
}

export type CustomerPlanMatrixPayload = {
  today: string
  currentMonth: string
  permissions: {
    canReadPlans: boolean
    canWritePlans: boolean
  }
  customer: {
    id: string
    customerCode: string
    customerName: string
  }
  products: PlanMatrixProductDto[]
  availableWarehouses: XsyWarehouseCandidate[]
}

export type PlanCellDraft = {
  /** Exact confirmed whole-box count (0 = empty/zero; null = unvalidated/invalid raw text). */
  confirmedBoxQty: number | null
  /** Current text displayed in the input. */
  rawText: string
  /** The unit in which rawText was entered, preserved across display-unit switches. */
  inputUnit: PlanQuantityUnit
}

export type PlanMatrixRowDraft = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  portName: string
  cellsByMonth: Record<string, PlanCellDraft>
}

export type PlanProductDraft = {
  productId: string
  productName: string
  packageUnit: string
  boxWeightKg: string
  matrixVersion: string
  earliestHistoryMonth: string | null
  lockedMonths: Record<string, PlanMatrixLockedMonth>
  months: PlanMatrixMonthColumn[]
  rows: PlanMatrixRowDraft[]
}

export type PlanCellCoord = {
  row: number
  col: number
}

export type PlanCellRange = {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
}

export type PlanMonthYearGroup = {
  year: number
  count: number
}

export const DEFAULT_PLAN_MONTH_COUNT = 12
export const MIN_AUTO_PLAN_MONTHS = 6
export const MAX_PLAN_MONTH_COLUMNS = 24
export const PLAN_HISTORY_STEP_MONTHS = 3
const WAREHOUSE_COL_WIDTH = 184
const SUMMARY_COL_WIDTH = 92
const MONTH_COL_MIN_WIDTH = 78

const GRAMS_PER_MILLITON = 1_000n
const MAX_BOX_QTY = 2_147_483_647n
const NUMERIC_12_3_PATTERN = /^\d{1,9}(?:\.\d{1,3})?$/
const NON_NEGATIVE_INT_PATTERN = /^\d+$/

export function normalizePlanCellInput(raw: string): string {
  return raw.replaceAll(',', '').replaceAll('，', '').replace(/\s+/g, '').trim()
}

export function trimTrailingZeros(value: string): string {
  if (!value.includes('.')) return value
  return value.replace(/\.?0+$/, '') || '0'
}

function scale3Units(normalized: string): bigint {
  const [integer, fraction = ''] = normalized.split('.')
  return BigInt(integer) * 1_000n + BigInt(fraction.padEnd(3, '0'))
}

function formatScale3Units(units: bigint): string {
  const integer = units / 1_000n
  const fraction = String(units % 1_000n).padStart(3, '0')
  return `${integer}.${fraction}`
}

function roundGramsToScale3Units(grams: bigint): bigint {
  return (grams + GRAMS_PER_MILLITON / 2n) / GRAMS_PER_MILLITON
}

export function parseWeightGrams(boxWeightKg: string): bigint | null {
  const cleaned = normalizePlanCellInput(boxWeightKg)
  if (!NUMERIC_12_3_PATTERN.test(cleaned)) return null
  const grams = scale3Units(cleaned)
  return grams > 0n ? grams : null
}

export function boxesToFixedTon(boxes: number, boxWeightKg: string): string {
  if (!Number.isSafeInteger(boxes) || boxes <= 0) return '0.000'
  const weightGrams = parseWeightGrams(boxWeightKg)
  if (!weightGrams) return '0.000'
  const roundedUnits = roundGramsToScale3Units(BigInt(boxes) * weightGrams)
  return formatScale3Units(roundedUnits)
}

export function boxesToDisplayTon(boxes: number, boxWeightKg: string): string {
  if (!Number.isSafeInteger(boxes) || boxes <= 0) return ''
  return trimTrailingZeros(boxesToFixedTon(boxes, boxWeightKg))
}

export type ResolvedPlanCell =
  | { ok: true; empty: boolean; boxQty: number; qtyTon: string }
  | { ok: false; error: string }

/**
 * Mirrors backend resolveProductQuantity() using exact integer-gram BigInt math.
 */
export function resolvePlanCellInput(
  rawValue: string,
  unit: PlanQuantityUnit,
  boxWeightKg: string,
  packageUnit = '箱',
): ResolvedPlanCell {
  const cleaned = normalizePlanCellInput(rawValue)
  if (cleaned === '') {
    return { ok: true, empty: true, boxQty: 0, qtyTon: '0.000' }
  }
  const weightGrams = parseWeightGrams(boxWeightKg)
  if (!weightGrams) {
    return { ok: false, error: '当前产品单箱重量未配置' }
  }

  if (unit === 'box') {
    if (!NON_NEGATIVE_INT_PATTERN.test(cleaned)) {
      return { ok: false, error: `按${packageUnit}录入时须填写非负整数` }
    }
    const boxes = BigInt(cleaned)
    if (boxes > MAX_BOX_QTY) {
      return { ok: false, error: `不能超过 ${MAX_BOX_QTY.toString()} ${packageUnit}` }
    }
    if (boxes === 0n) {
      return { ok: true, empty: false, boxQty: 0, qtyTon: '0.000' }
    }
    const roundedUnits = roundGramsToScale3Units(boxes * weightGrams)
    return {
      ok: true,
      empty: false,
      boxQty: Number(boxes),
      qtyTon: formatScale3Units(roundedUnits),
    }
  }

  // unit === 'ton'
  if (!NUMERIC_12_3_PATTERN.test(cleaned)) {
    return { ok: false, error: '须为非负数字（最多 3 位小数）' }
  }
  const qtyUnits = scale3Units(cleaned)
  if (qtyUnits === 0n) {
    return { ok: true, empty: false, boxQty: 0, qtyTon: '0.000' }
  }
  const roundedRangeStart = qtyUnits * GRAMS_PER_MILLITON - GRAMS_PER_MILLITON / 2n
  const roundedRangeEnd = qtyUnits * GRAMS_PER_MILLITON + GRAMS_PER_MILLITON / 2n - 1n
  const positiveRangeStart = roundedRangeStart > 1n ? roundedRangeStart : 1n
  const candidateStart = (positiveRangeStart + weightGrams - 1n) / weightGrams
  const candidateEnd = roundedRangeEnd / weightGrams
  if (candidateStart > MAX_BOX_QTY && candidateStart <= candidateEnd) {
    return { ok: false, error: `折算${packageUnit}数超出上限` }
  }
  const boundedEnd = candidateEnd < MAX_BOX_QTY ? candidateEnd : MAX_BOX_QTY
  if (candidateStart <= 0n || candidateStart > boundedEnd) {
    return {
      ok: false,
      error: `须符合整${packageUnit}（${trimTrailingZeros(boxWeightKg)} kg/${packageUnit}），不能出现小数${packageUnit}；可切换按${packageUnit}录入`,
    }
  }
  if (candidateStart !== boundedEnd) {
    return {
      ok: false,
      error: `该吨数对应多个整${packageUnit}数，请切换按${packageUnit}录入`,
    }
  }
  return {
    ok: true,
    empty: false,
    boxQty: Number(candidateStart),
    qtyTon: formatScale3Units(qtyUnits),
  }
}

export function createPlanCellDraftFromInput(
  rawText: string,
  unit: PlanQuantityUnit,
  boxWeightKg: string,
  packageUnit = '箱',
): PlanCellDraft {
  const resolved = resolvePlanCellInput(rawText, unit, boxWeightKg, packageUnit)
  if (resolved.ok) {
    return {
      confirmedBoxQty: resolved.boxQty,
      rawText,
      inputUnit: unit,
    }
  }
  return {
    confirmedBoxQty: null,
    rawText,
    inputUnit: unit,
  }
}

export function resolvePlanCellDraft(
  cell: PlanCellDraft | undefined,
  currentUnit: PlanQuantityUnit,
  boxWeightKg: string,
  packageUnit = '箱',
): ResolvedPlanCell {
  if (!cell) {
    return { ok: true, empty: true, boxQty: 0, qtyTon: '0.000' }
  }
  if (cell.confirmedBoxQty !== null) {
    return {
      ok: true,
      empty: cell.confirmedBoxQty === 0,
      boxQty: cell.confirmedBoxQty,
      qtyTon: boxesToFixedTon(cell.confirmedBoxQty, boxWeightKg),
    }
  }
  // Unvalidated raw text must ALWAYS be validated under its original inputUnit,
  // never re-interpreted as currentUnit after a unit toggle.
  const resolved = resolvePlanCellInput(cell.rawText, cell.inputUnit, boxWeightKg, packageUnit)
  if (!resolved.ok && cell.inputUnit !== currentUnit) {
    const originLabel = cell.inputUnit === 'box' ? packageUnit : '吨'
    return {
      ok: false,
      error: `该格在按${originLabel}模式下输入了无效值（${cell.rawText.trim()}）：${resolved.error}`,
    }
  }
  return resolved
}

export function addMonthColumn(year: number, month: number, offset: number): PlanMatrixMonthColumn {
  const date = new Date(Date.UTC(year, month - 1 + offset, 1))
  const nextYear = date.getUTCFullYear()
  const nextMonth = date.getUTCMonth() + 1
  const key = `${nextYear}-${String(nextMonth).padStart(2, '0')}`
  const startDate = `${key}-01`
  const endDate = new Date(Date.UTC(nextYear, nextMonth, 0)).toISOString().slice(0, 10)
  return { key, year: nextYear, month: nextMonth, startDate, endDate }
}

export function parsePlanMonthKey(key: string): PlanMatrixMonthColumn | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key.trim())
  if (!match) return null
  return addMonthColumn(Number(match[1]), Number(match[2]), 0)
}

export function computeAutoPlanMonthCount(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return DEFAULT_PLAN_MONTH_COUNT
  const remaining = containerWidth - WAREHOUSE_COL_WIDTH - SUMMARY_COL_WIDTH
  if (remaining <= 0) return MIN_AUTO_PLAN_MONTHS
  const fit = Math.floor(remaining / MONTH_COL_MIN_WIDTH)
  return Math.max(MIN_AUTO_PLAN_MONTHS, Math.min(DEFAULT_PLAN_MONTH_COUNT, fit))
}

export function countHistoryMonthsAvailable(
  currentMonth: string,
  earliestHistoryMonth: string | null | undefined,
): number {
  if (!earliestHistoryMonth) return 0
  const current = parsePlanMonthKey(currentMonth)
  const earliest = parsePlanMonthKey(earliestHistoryMonth)
  if (!current || !earliest) return 0
  const diff = (current.year - earliest.year) * 12 + (current.month - earliest.month)
  return diff > 0 ? diff : 0
}

export function buildVisiblePlanMonths(
  baseMonths: PlanMatrixMonthColumn[],
  rows: PlanMatrixRowDraft[],
  autoMonthCount: number,
  currentMonth: string,
  historyMonthsCount = 0,
): PlanMatrixMonthColumn[] {
  const futureBaseMonths = baseMonths.filter((m) => m.key >= currentMonth)
  const start = futureBaseMonths[0] ?? parsePlanMonthKey(currentMonth)
  if (!start) return []

  let lastNonEmptyIndex = -1
  for (let i = 0; i < futureBaseMonths.length; i += 1) {
    const key = futureBaseMonths[i].key
    if (rows.some((row) => normalizePlanCellInput(row.cellsByMonth[key]?.rawText ?? '') !== '')) {
      lastNonEmptyIndex = i
    }
  }
  const desiredFutureCount = Math.min(
    MAX_PLAN_MONTH_COLUMNS,
    Math.max(autoMonthCount, futureBaseMonths.length, lastNonEmptyIndex + 1),
  )
  const result: PlanMatrixMonthColumn[] = []
  const safeHistoryCount = Math.max(0, Math.floor(historyMonthsCount))
  for (let offset = -safeHistoryCount; offset < 0; offset += 1) {
    result.push(addMonthColumn(start.year, start.month, offset))
  }
  for (let i = 0; i < desiredFutureCount; i += 1) {
    result.push(addMonthColumn(start.year, start.month, i))
  }
  return result
}

export function groupPlanMonthsByYear(months: PlanMatrixMonthColumn[]): PlanMonthYearGroup[] {
  const groups: PlanMonthYearGroup[] = []
  for (const month of months) {
    const last = groups[groups.length - 1]
    if (last && last.year === month.year) {
      last.count += 1
    } else {
      groups.push({ year: month.year, count: 1 })
    }
  }
  return groups
}

export function createPlanDraftFromProduct(
  product: PlanMatrixProductDto,
  unit: PlanQuantityUnit,
): PlanProductDraft {
  const rows: PlanMatrixRowDraft[] = product.rows.map((row) => {
    const cellsByMonth: Record<string, PlanCellDraft> = {}
    for (const [monthKey, cell] of Object.entries(row.cellsByMonth)) {
      if (cell.boxQty <= 0) continue
      cellsByMonth[monthKey] = {
        confirmedBoxQty: cell.boxQty,
        rawText: unit === 'box' ? String(cell.boxQty) : trimTrailingZeros(cell.qtyTon),
        inputUnit: unit,
      }
    }
    return {
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      portName: row.portName,
      cellsByMonth,
    }
  })
  return {
    productId: product.productId,
    productName: product.productName,
    packageUnit: product.packageUnit || '箱',
    boxWeightKg: product.boxWeightKg,
    matrixVersion: product.matrixVersion,
    earliestHistoryMonth: product.earliestHistoryMonth ?? null,
    lockedMonths: { ...(product.lockedMonths ?? {}) },
    months: product.months.map((m) => ({ ...m })),
    rows,
  }
}

export function convertPlanDraftUnit(
  draft: PlanProductDraft,
  fromUnit: PlanQuantityUnit,
  toUnit: PlanQuantityUnit,
): PlanProductDraft {
  if (fromUnit === toUnit) return draft
  return {
    ...draft,
    rows: draft.rows.map((row) => {
      const nextCells: Record<string, PlanCellDraft> = {}
      for (const [monthKey, cell] of Object.entries(row.cellsByMonth)) {
        if (cell.confirmedBoxQty !== null) {
          if (cell.confirmedBoxQty === 0) continue
          nextCells[monthKey] = {
            confirmedBoxQty: cell.confirmedBoxQty,
            rawText:
              toUnit === 'box'
                ? String(cell.confirmedBoxQty)
                : boxesToDisplayTon(cell.confirmedBoxQty, draft.boxWeightKg),
            inputUnit: toUnit,
          }
        } else if (normalizePlanCellInput(cell.rawText) !== '') {
          // Keep invalid raw text tagged with its original inputUnit so switching
          // display units never re-interprets an invalid value as valid.
          nextCells[monthKey] = { ...cell }
        }
      }
      return { ...row, cellsByMonth: nextCells }
    }),
  }
}

export function serializePlanDraftForCompare(
  draft: PlanProductDraft,
  unit: PlanQuantityUnit,
  currentMonth?: string,
): string {
  const entries: Array<[string, string, string]> = []
  for (const row of draft.rows) {
    for (const month of draft.months) {
      if (currentMonth && month.key < currentMonth) continue
      if (draft.lockedMonths[month.key]) continue
      const cell = row.cellsByMonth[month.key]
      if (!cell) continue
      const resolved = resolvePlanCellDraft(cell, unit, draft.boxWeightKg, draft.packageUnit)
      if (resolved.ok) {
        if (resolved.boxQty > 0) {
          entries.push([row.warehouseId, month.key, `B:${resolved.boxQty}`])
        }
      } else {
        entries.push([row.warehouseId, month.key, `RAW:${cell.inputUnit}:${normalizePlanCellInput(cell.rawText)}`])
      }
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
  return JSON.stringify({
    productId: draft.productId,
    entries,
  })
}

/**
 * Returns only unlocked months whose cell quantities actually changed relative to the loaded product baseline.
 */
export function extractChangedMonthsForSave(
  draft: PlanProductDraft,
  baselineProduct: PlanMatrixProductDto,
  visibleMonths: PlanMatrixMonthColumn[],
  unit: PlanQuantityUnit,
  currentMonth?: string,
): string[] {
  const baselineByMonth = new Map<string, Map<string, number>>()
  for (const row of baselineProduct.rows) {
    for (const [monthKey, cell] of Object.entries(row.cellsByMonth)) {
      if (cell.boxQty <= 0) continue
      const byWh = baselineByMonth.get(monthKey) ?? new Map<string, number>()
      byWh.set(row.warehouseId, cell.boxQty)
      baselineByMonth.set(monthKey, byWh)
    }
  }

  const changedMonths: string[] = []
  for (const month of visibleMonths) {
    if (currentMonth && month.key < currentMonth) continue
    if (draft.lockedMonths[month.key]) continue
    const currentByWh = new Map<string, number>()
    for (const row of draft.rows) {
      const resolved = resolvePlanCellDraft(row.cellsByMonth[month.key], unit, draft.boxWeightKg, draft.packageUnit)
      if (resolved.ok && resolved.boxQty > 0) {
        currentByWh.set(row.warehouseId, resolved.boxQty)
      }
    }
    const baseByWh = baselineByMonth.get(month.key) ?? new Map<string, number>()
    let same = currentByWh.size === baseByWh.size
    if (same) {
      for (const [whId, qty] of currentByWh.entries()) {
        if (baseByWh.get(whId) !== qty) {
          same = false
          break
        }
      }
    }
    if (!same) changedMonths.push(month.key)
  }
  return changedMonths
}

export type PlanMatrixTotals = {
  rowBoxTotals: Record<string, number>
  rowTonTotals: Record<string, string>
  monthBoxTotals: Record<string, number>
  monthTonTotals: Record<string, string>
  grandBoxTotal: number
  grandTonTotal: string
}

export function computePlanMatrixTotals(
  draft: PlanProductDraft,
  visibleMonths: PlanMatrixMonthColumn[],
  unit: PlanQuantityUnit,
): PlanMatrixTotals {
  const rowBoxTotals: Record<string, number> = {}
  const rowTonTotals: Record<string, string> = {}
  const monthBoxTotals: Record<string, number> = {}
  const monthTonTotals: Record<string, string> = {}
  let grandBoxTotal = 0

  for (const month of visibleMonths) {
    monthBoxTotals[month.key] = 0
  }

  for (const row of draft.rows) {
    let rowBoxes = 0
    for (const month of visibleMonths) {
      const resolved = resolvePlanCellDraft(row.cellsByMonth[month.key], unit, draft.boxWeightKg, draft.packageUnit)
      if (resolved.ok && resolved.boxQty > 0) {
        rowBoxes += resolved.boxQty
        monthBoxTotals[month.key] = (monthBoxTotals[month.key] ?? 0) + resolved.boxQty
        grandBoxTotal += resolved.boxQty
      }
    }
    rowBoxTotals[row.warehouseId] = rowBoxes
    rowTonTotals[row.warehouseId] = boxesToDisplayTon(rowBoxes, draft.boxWeightKg) || '0'
  }

  for (const month of visibleMonths) {
    const boxes = monthBoxTotals[month.key] ?? 0
    monthTonTotals[month.key] = boxesToDisplayTon(boxes, draft.boxWeightKg) || '0'
  }

  return {
    rowBoxTotals,
    rowTonTotals,
    monthBoxTotals,
    monthTonTotals,
    grandBoxTotal,
    grandTonTotal: boxesToDisplayTon(grandBoxTotal, draft.boxWeightKg) || '0',
  }
}

export function normalizePlanCellRange(anchor: PlanCellCoord, focus: PlanCellCoord): PlanCellRange {
  return {
    minRow: Math.min(anchor.row, focus.row),
    maxRow: Math.max(anchor.row, focus.row),
    minCol: Math.min(anchor.col, focus.col),
    maxCol: Math.max(anchor.col, focus.col),
  }
}

export function isMultiPlanCellRange(range: PlanCellRange | null): boolean {
  if (!range) return false
  return range.minRow !== range.maxRow || range.minCol !== range.maxCol
}

export function parseClipboardGrid(clipboardText: string): string[][] {
  const normalized = clipboardText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines.map((line) => line.split('\t'))
}

export function applyPlanClipboardPaste(params: {
  draft: PlanProductDraft
  clipboardText: string
  startRowIndex: number
  startMonthIndex: number
  unit: PlanQuantityUnit
  selectionRange?: PlanCellRange | null
  currentMonth?: string
}): {
  nextDraft: PlanProductDraft
  appliedRows: number
  appliedCols: number
  expandedMonths: number
  overflowRows: number
  skippedLockedCells: number
  pastedCellKeys: string[]
  invalidCells: Array<{ rowIndex: number; monthKey: string; rawValue: string }>
} {
  const { draft, clipboardText, startRowIndex, startMonthIndex, unit, selectionRange, currentMonth } = params
  const grid = parseClipboardGrid(clipboardText)
  if (grid.length === 0) {
    return {
      nextDraft: draft,
      appliedRows: 0,
      appliedCols: 0,
      expandedMonths: 0,
      overflowRows: 0,
      skippedLockedCells: 0,
      pastedCellKeys: [],
      invalidCells: [],
    }
  }

  const isSingleValue = grid.length === 1 && grid[0].length === 1
  const useSelectionFill = isSingleValue && selectionRange && isMultiPlanCellRange(selectionRange)

  const targetStartRow = useSelectionFill ? selectionRange.minRow : startRowIndex
  const targetStartCol = useSelectionFill ? selectionRange.minCol : startMonthIndex
  const targetRowCount = useSelectionFill ? selectionRange.maxRow - selectionRange.minRow + 1 : grid.length
  const targetColCount = useSelectionFill
    ? selectionRange.maxCol - selectionRange.minCol + 1
    : Math.max(...grid.map((r) => r.length))

  const nextMonths = [...draft.months]
  let expandedMonths = 0
  const neededMonths = Math.min(MAX_PLAN_MONTH_COLUMNS, targetStartCol + targetColCount)
  while (nextMonths.length < neededMonths && nextMonths.length > 0) {
    const last = nextMonths[nextMonths.length - 1]
    nextMonths.push(addMonthColumn(last.year, last.month, 1))
    expandedMonths += 1
  }

  const nextRows = draft.rows.map((row) => ({
    ...row,
    cellsByMonth: { ...row.cellsByMonth },
  }))

  let appliedRows = 0
  let appliedCols = 0
  let overflowRows = 0
  let skippedLockedCells = 0
  const pastedCellKeys: string[] = []
  const invalidCells: Array<{ rowIndex: number; monthKey: string; rawValue: string }> = []

  for (let rOffset = 0; rOffset < targetRowCount; rOffset += 1) {
    const rowIdx = targetStartRow + rOffset
    if (rowIdx < 0 || rowIdx >= nextRows.length) {
      overflowRows += 1
      continue
    }
    const row = nextRows[rowIdx]
    let rowTouched = false
    const sourceRow = useSelectionFill ? grid[0] : (grid[rOffset] ?? [])
    const colsForRow = useSelectionFill ? targetColCount : sourceRow.length
    for (let cOffset = 0; cOffset < colsForRow; cOffset += 1) {
      const colIdx = targetStartCol + cOffset
      if (colIdx < 0 || colIdx >= nextMonths.length) continue
      const monthKey = nextMonths[colIdx].key
      if ((currentMonth && monthKey < currentMonth) || draft.lockedMonths[monthKey]) {
        skippedLockedCells += 1
        continue
      }
      const rawCell = useSelectionFill ? sourceRow[0] : (sourceRow[cOffset] ?? '')
      const cleaned = normalizePlanCellInput(rawCell)
      const cellDraft = createPlanCellDraftFromInput(cleaned, unit, draft.boxWeightKg, draft.packageUnit)
      row.cellsByMonth[monthKey] = cellDraft
      pastedCellKeys.push(`${row.warehouseId}::${monthKey}`)
      rowTouched = true
      appliedCols = Math.max(appliedCols, cOffset + 1)
      if (cleaned !== '' && cellDraft.confirmedBoxQty === null) {
        invalidCells.push({ rowIndex: rowIdx, monthKey, rawValue: rawCell.trim() })
      }
    }
    if (rowTouched) appliedRows += 1
  }

  return {
    nextDraft: {
      ...draft,
      months: nextMonths,
      rows: nextRows,
    },
    appliedRows,
    appliedCols,
    expandedMonths,
    overflowRows,
    skippedLockedCells,
    pastedCellKeys,
    invalidCells,
  }
}

export function clearPlanSelectionCells(
  draft: PlanProductDraft,
  range: PlanCellRange,
  currentMonth?: string,
): PlanProductDraft {
  const nextRows = draft.rows.map((row, rowIndex) => {
    if (rowIndex < range.minRow || rowIndex > range.maxRow) return row
    const nextCells = { ...row.cellsByMonth }
    for (let colIndex = range.minCol; colIndex <= range.maxCol; colIndex += 1) {
      const month = draft.months[colIndex]
      if (!month || (currentMonth && month.key < currentMonth) || draft.lockedMonths[month.key]) continue
      delete nextCells[month.key]
    }
    return { ...row, cellsByMonth: nextCells }
  })
  return { ...draft, rows: nextRows }
}

export function serializePlanSelectionToTsv(
  draft: PlanProductDraft,
  range: PlanCellRange,
): string {
  const lines: string[] = []
  for (let rowIndex = range.minRow; rowIndex <= range.maxRow; rowIndex += 1) {
    const row = draft.rows[rowIndex]
    if (!row) continue
    const cols: string[] = []
    for (let colIndex = range.minCol; colIndex <= range.maxCol; colIndex += 1) {
      const month = draft.months[colIndex]
      cols.push(month ? (row.cellsByMonth[month.key]?.rawText ?? '') : '')
    }
    lines.push(cols.join('\t'))
  }
  return lines.join('\n')
}
