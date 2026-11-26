export type MatrixPermissions = {
  canReadInventory: boolean
  canWriteInventory: boolean
  canReadShipments: boolean
  canWriteShipments: boolean
}

export type MatrixWeekColumn = {
  year: number
  week: number
  key: string
  availableDate: string
}

export type MatrixDelayInfo = {
  lineId: string
  delayDays: number
  availableDate: string
}

export type MatrixRowDraft = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  portName: string
  onHandQty: string
  transitByWeek: Record<string, string>
  delayByWeek: Record<string, MatrixDelayInfo>
}

export type MatrixProductDto = {
  productId: string
  productCode: string
  productName: string
  productFamily: string
  specification: string
  hasSavedOrder: boolean
  warehouseGroupId?: string
  warehouseGroupName?: string
  inventoryDate?: string | null
  transitDate?: string | null
  weeks?: MatrixWeekColumn[]
  rows: Array<{
    warehouseId: string
    warehouseCode: string
    warehouseName: string
    portName: string
    sortOrder: number
    onHandQtyTon?: string | null
    transitByWeek?: Record<string, string>
    delayByWeek?: Record<string, MatrixDelayInfo>
  }>
}

export type MatrixWarehouseGroup = {
  id: string
  name: string
}

export type XsyWarehouseCandidate = {
  warehouseId: string | null
  folioRecordId: string | null
  code: string
  name: string
  portName: string
  region: string
  adopted: boolean
  groupId?: string | null
  groupName?: string
  isXsy?: boolean
}

export type InventoryMatrixPayload = {
  permissions: MatrixPermissions
  today: string
  snapshot: {
    id: string
    snapshotDate: string
    confirmedAt: string | null
    updatedByName: string | null
  } | null
  products: MatrixProductDto[]
  availableWarehouses: XsyWarehouseCandidate[]
  warehouseGroups?: MatrixWarehouseGroup[]
  xsyGroupId?: string | null
}

export type ProductMatrixDraft = {
  productId: string
  warehouseGroupId: string
  inventoryDate: string
  transitDate: string
  weeks: MatrixWeekColumn[]
  rows: MatrixRowDraft[]
}

export type CellCoord = {
  row: number
  col: number
}

export type CellRange = {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
}

const DAY_MS = 86_400_000
export const DEFAULT_WEEK_COUNT = 12
export const MIN_AUTO_WEEK_COLUMNS = 4
export const MAX_WEEK_COLUMNS = 53
export const WAREHOUSE_COL_WIDTH = 184
export const NUMERIC_COL_WIDTH = 88
export const WEEK_COL_MIN_WIDTH = 74
const NUMERIC_12_3_PATTERN = /^\d{1,9}(?:\.\d{1,3})?$/

export type MatrixYearGroup = {
  year: number
  count: number
  startIndex: number
}

export function computeAutoWeekCount(
  containerWidth: number,
  options: { hasInventoryCol: boolean; hasTransitCol: boolean },
): number {
  if (!options.hasTransitCol) return 0
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return DEFAULT_WEEK_COUNT
  const fixedWidth = WAREHOUSE_COL_WIDTH + (options.hasInventoryCol ? NUMERIC_COL_WIDTH : 0) + NUMERIC_COL_WIDTH + 2
  const availableForWeeks = containerWidth - fixedWidth
  const fitCount = Math.floor(availableForWeeks / WEEK_COL_MIN_WIDTH)
  return Math.min(MAX_WEEK_COLUMNS, Math.max(MIN_AUTO_WEEK_COLUMNS, fitCount))
}

export function buildVisibleWeeks(
  weeks: MatrixWeekColumn[],
  rows: MatrixRowDraft[],
  autoWeekCount: number,
  today: string,
): MatrixWeekColumn[] {
  if (autoWeekCount <= 0) return []
  let furthestPopulatedIndex = -1
  for (let i = 0; i < weeks.length; i += 1) {
    const key = weeks[i].key
    const hasData = rows.some((row) => {
      const val = normalizeCellInput(row.transitByWeek[key] ?? '')
      return (val !== '' && val !== '0') || Boolean(row.delayByWeek[key])
    })
    if (hasData) furthestPopulatedIndex = i
  }
  const targetCount = Math.min(MAX_WEEK_COLUMNS, Math.max(1, autoWeekCount, furthestPopulatedIndex + 1))
  if (weeks.length >= targetCount) {
    return weeks.slice(0, targetCount)
  }
  return appendFutureWeeks(weeks, targetCount - weeks.length, today)
}

export function groupWeeksByYear(weeks: MatrixWeekColumn[]): MatrixYearGroup[] {
  const groups: MatrixYearGroup[] = []
  for (let i = 0; i < weeks.length; i += 1) {
    const year = weeks[i].year
    const last = groups[groups.length - 1]
    if (last && last.year === year) {
      last.count += 1
    } else {
      groups.push({ year, count: 1, startIndex: i })
    }
  }
  return groups
}

export function weekColumnKey(year: number, week: number): string {
  return `${year}-W${String(week).padStart(2, '0')}`
}

export function compareIsoWeek(a: { year: number; week: number }, b: { year: number; week: number }): number {
  return a.year - b.year || a.week - b.week
}

export function getIsoWeekFromDate(dateOnly: string): { year: number; week: number } {
  const value = new Date(`${dateOnly}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() + 4 - day)
  const year = value.getUTCFullYear()
  const yearStart = new Date(Date.UTC(year, 0, 1))
  const week = Math.ceil((((value.getTime() - yearStart.getTime()) / DAY_MS) + 1) / 7)
  return { year, week }
}

export function isoWeeksInYear(year: number): number {
  return getIsoWeekFromDate(`${year}-12-28`).week
}

export function isoSundayForWeek(year: number, week: number): string | null {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null
  if (!Number.isInteger(week) || week < 1 || week > 53) return null
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const jan4Day = jan4.getUTCDay() || 7
  jan4.setUTCDate(jan4.getUTCDate() - jan4Day + 1 + (week - 1) * 7 + 6)
  const sunday = jan4.toISOString().slice(0, 10)
  const actual = getIsoWeekFromDate(sunday)
  return actual.year === year && actual.week === week ? sunday : null
}

export function nextIsoWeek(year: number, week: number): { year: number; week: number } {
  const maxWeek = isoWeeksInYear(year)
  return week < maxWeek ? { year, week: week + 1 } : { year: year + 1, week: 1 }
}

export function prevIsoWeek(year: number, week: number): { year: number; week: number } {
  if (week > 1) return { year, week: week - 1 }
  const previousYear = year - 1
  return { year: previousYear, week: isoWeeksInYear(previousYear) }
}

export function buildConsecutiveWeeks(startYear: number, startWeek: number, count: number): MatrixWeekColumn[] {
  const result: MatrixWeekColumn[] = []
  let year = startYear
  let week = startWeek
  const safeCount = Math.min(Math.max(count, 1), MAX_WEEK_COLUMNS)
  for (let i = 0; i < safeCount; i += 1) {
    const availableDate = isoSundayForWeek(year, week)
    if (!availableDate) break
    result.push({ year, week, key: weekColumnKey(year, week), availableDate })
    const next = nextIsoWeek(year, week)
    year = next.year
    week = next.week
  }
  return result
}

export function appendFutureWeeks(weeks: MatrixWeekColumn[], count: number, today: string): MatrixWeekColumn[] {
  if (count <= 0) return weeks
  const nextWeeks = weeks.map((w) => ({ ...w }))
  for (let i = 0; i < count && nextWeeks.length < MAX_WEEK_COLUMNS; i += 1) {
    const last = nextWeeks[nextWeeks.length - 1]
    const next = last ? nextIsoWeek(last.year, last.week) : getIsoWeekFromDate(today)
    const availableDate = isoSundayForWeek(next.year, next.week)
    if (!availableDate) break
    nextWeeks.push({ year: next.year, week: next.week, key: weekColumnKey(next.year, next.week), availableDate })
  }
  return nextWeeks
}

export function formatEditableNumber(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return ''
  const text = String(raw).trim()
  if (!text) return ''
  if (!/^\d+(?:\.\d+)?$/.test(text)) return text
  const [integerPart, decimalPart] = text.split('.')
  const cleanInt = String(Number(integerPart))
  if (!decimalPart) return cleanInt
  const trimmedDec = decimalPart.replace(/0+$/, '')
  return trimmedDec ? `${cleanInt}.${trimmedDec}` : cleanInt
}

export function normalizeCellInput(raw: string): string {
  return raw.replace(/,/g, '').replace(/\u00a0/g, ' ').trim()
}

export function isValidNonNegativeTon(raw: string): boolean {
  const normalized = normalizeCellInput(raw)
  if (!normalized) return false
  return NUMERIC_12_3_PATTERN.test(normalized)
}

export function toMillis(raw: string): number {
  const normalized = normalizeCellInput(raw)
  if (!NUMERIC_12_3_PATTERN.test(normalized)) return 0
  const [intPart, fracPart = ''] = normalized.split('.')
  return Number(intPart) * 1000 + Number(fracPart.padEnd(3, '0'))
}

export function formatTotalMillis(millis: number): string {
  const negative = millis < 0
  const abs = Math.abs(millis)
  const whole = Math.trunc(abs / 1000)
  const frac = abs % 1000
  const fracText = frac === 0 ? '' : `.${String(frac).padStart(3, '0').replace(/0+$/, '')}`
  return `${negative ? '-' : ''}${whole.toLocaleString('en-US')}${fracText}`
}

export function createDraftFromProduct(product: MatrixProductDto, today: string): ProductMatrixDraft {
  const currentWeek = getIsoWeekFromDate(today)
  const providedFutureWeeks = (product.weeks ?? [])
    .filter((week) => compareIsoWeek(week, currentWeek) >= 0)
    .map((week) => ({ ...week }))

  let weeks: MatrixWeekColumn[]
  if (providedFutureWeeks.length > 0) {
    const last = providedFutureWeeks[providedFutureWeeks.length - 1]
    // Always start from currentWeek and span at least DEFAULT_WEEK_COUNT weeks
    const spanned: MatrixWeekColumn[] = []
    let cursor = { ...currentWeek }
    while (compareIsoWeek(cursor, last) <= 0 && spanned.length < MAX_WEEK_COLUMNS) {
      const availableDate = isoSundayForWeek(cursor.year, cursor.week)
      if (availableDate) {
        spanned.push({ year: cursor.year, week: cursor.week, key: weekColumnKey(cursor.year, cursor.week), availableDate })
      }
      cursor = nextIsoWeek(cursor.year, cursor.week)
    }
    weeks = spanned.length < DEFAULT_WEEK_COUNT
      ? appendFutureWeeks(spanned, DEFAULT_WEEK_COUNT - spanned.length, today)
      : spanned
  } else {
    weeks = buildConsecutiveWeeks(currentWeek.year, currentWeek.week, DEFAULT_WEEK_COUNT)
  }

  const visibleWeekKeys = new Set(weeks.map((w) => w.key))
  const inventoryDate = product.inventoryDate ?? today
  const transitDate = product.transitDate ?? inventoryDate

  return {
    productId: product.productId,
    warehouseGroupId: product.warehouseGroupId ?? '__xsy__',
    inventoryDate,
    transitDate,
    weeks,
    rows: product.rows.map((row) => ({
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      portName: row.portName,
      onHandQty: formatEditableNumber(row.onHandQtyTon),
      transitByWeek: Object.fromEntries(
        Object.entries(row.transitByWeek ?? {})
          .filter(([key]) => visibleWeekKeys.has(key))
          .map(([key, value]) => [key, formatEditableNumber(value)]),
      ),
      delayByWeek: Object.fromEntries(
        Object.entries(row.delayByWeek ?? {}).filter(([key]) => visibleWeekKeys.has(key)),
      ),
    })),
  }
}

export function serializeDraftForCompare(draft: ProductMatrixDraft): string {
  return JSON.stringify({
    productId: draft.productId,
    warehouseGroupId: draft.warehouseGroupId,
    inventoryDate: draft.inventoryDate,
    transitDate: draft.transitDate,
    rows: draft.rows.map((row) => ({
      warehouseId: row.warehouseId,
      onHandQty: normalizeCellInput(row.onHandQty),
      transit: Object.entries(row.transitByWeek)
        .map(([key, raw]) => [key, normalizeCellInput(raw)] as const)
        .filter(([, val]) => val !== '' && val !== '0')
        .sort(([a], [b]) => a.localeCompare(b)),
    })),
  })
}

export function reorderRows<T>(rows: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= rows.length || toIndex >= rows.length) {
    return rows
  }
  const next = [...rows]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function normalizeCellRange(anchor: CellCoord, focus: CellCoord): CellRange {
  return {
    minRow: Math.min(anchor.row, focus.row),
    maxRow: Math.max(anchor.row, focus.row),
    minCol: Math.min(anchor.col, focus.col),
    maxCol: Math.max(anchor.col, focus.col),
  }
}

export function isMultiCellRange(range: CellRange | null): boolean {
  if (!range) return false
  return range.maxRow > range.minRow || range.maxCol > range.minCol
}

export function parseClipboardMatrix(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  while (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines.map((line) => line.split('\t'))
}

export type PasteTargetColumn =
  | { kind: 'inventory' }
  | { kind: 'transit'; weekIndex: number }

export type PasteMatrixResult = {
  nextDraft: ProductMatrixDraft
  appliedRows: number
  appliedCols: number
  expandedWeeks: number
  overflowRows: number
  invalidCells: Array<{ rowLabel: string; colLabel: string; rawValue: string }>
  pastedCellKeys: string[]
  touchedInventory: boolean
  touchedTransit: boolean
}

export function applyClipboardPaste(input: {
  draft: ProductMatrixDraft
  clipboardText: string
  startRowIndex: number
  startColumn: PasteTargetColumn
  canWriteInventory: boolean
  canWriteShipments: boolean
  selectionRange?: CellRange | null
}): PasteMatrixResult {
  const { draft, clipboardText, startRowIndex, startColumn, canWriteInventory, canWriteShipments, selectionRange } = input
  const rawGrid = parseClipboardMatrix(clipboardText)
  const nextWeeks = draft.weeks.map((week) => ({ ...week }))
  const nextRows = draft.rows.map((row) => ({
    ...row,
    transitByWeek: { ...row.transitByWeek },
    delayByWeek: { ...row.delayByWeek },
  }))

  const hasMultiSelection = isMultiCellRange(selectionRange ?? null)
  const effectiveStartRow = hasMultiSelection && selectionRange ? selectionRange.minRow : startRowIndex
  const startOffset = hasMultiSelection && selectionRange
    ? selectionRange.minCol
    : startColumn.kind === 'inventory'
      ? 0
      : (canWriteInventory ? 1 : 0) + startColumn.weekIndex

  // If user selected a multi-cell box and pasted a single value, fill every cell in the selection box.
  const isSingleCellClipboard = rawGrid.length === 1 && rawGrid[0].length === 1
  const grid: string[][] = hasMultiSelection && selectionRange && isSingleCellClipboard
    ? Array.from(
        { length: selectionRange.maxRow - selectionRange.minRow + 1 },
        () => Array.from({ length: selectionRange.maxCol - selectionRange.minCol + 1 }, () => rawGrid[0][0]),
      )
    : rawGrid

  let touchedInventory = false
  let touchedTransit = false

  // When pasting into a multi-cell selection box, clear the selected range first so stale values are cleanly replaced.
  if (hasMultiSelection && selectionRange) {
    for (let r = selectionRange.minRow; r <= selectionRange.maxRow && r < nextRows.length; r += 1) {
      const targetRow = nextRows[r]
      for (let c = selectionRange.minCol; c <= selectionRange.maxCol; c += 1) {
        if (canWriteInventory && c === 0) {
          targetRow.onHandQty = ''
          touchedInventory = true
        } else if (canWriteShipments) {
          const weekIndex = canWriteInventory ? c - 1 : c
          const weekCol = nextWeeks[weekIndex]
          if (weekCol) {
            targetRow.transitByWeek[weekCol.key] = ''
            touchedTransit = true
          }
        }
      }
    }
  }

  const maxPasteCols = Math.max(...grid.map((row) => row.length), 0)
  let expandedWeeks = 0
  if (canWriteShipments && maxPasteCols > 0) {
    const neededTransitCols = canWriteInventory
      ? Math.max(0, startOffset + maxPasteCols - 1)
      : startOffset + maxPasteCols
    while (nextWeeks.length < neededTransitCols && nextWeeks.length < MAX_WEEK_COLUMNS) {
      const last = nextWeeks[nextWeeks.length - 1]
      const next = last
        ? nextIsoWeek(last.year, last.week)
        : getIsoWeekFromDate(draft.transitDate || new Date().toISOString().slice(0, 10))
      const availableDate = isoSundayForWeek(next.year, next.week)
      if (!availableDate) break
      nextWeeks.push({ year: next.year, week: next.week, key: weekColumnKey(next.year, next.week), availableDate })
      expandedWeeks += 1
    }
  }

  const invalidCells: PasteMatrixResult['invalidCells'] = []
  const pastedCellKeys: string[] = []
  let appliedRows = 0
  let appliedCols = 0

  for (let r = 0; r < grid.length; r += 1) {
    const targetRowIndex = effectiveStartRow + r
    if (targetRowIndex >= nextRows.length) break
    appliedRows += 1
    const targetRow = nextRows[targetRowIndex]
    const sourceRow = grid[r]

    for (let c = 0; c < sourceRow.length; c += 1) {
      const absoluteCol = startOffset + c
      const cleaned = normalizeCellInput(sourceRow[c] ?? '')
      if (canWriteInventory && absoluteCol === 0) {
        appliedCols = Math.max(appliedCols, c + 1)
        if (cleaned !== '' && !NUMERIC_12_3_PATTERN.test(cleaned)) {
          invalidCells.push({ rowLabel: targetRow.warehouseName, colLabel: '库存', rawValue: cleaned })
        }
        targetRow.onHandQty = cleaned
        pastedCellKeys.push(`${targetRow.warehouseId}::inventory`)
        touchedInventory = true
        continue
      }
      if (!canWriteShipments) continue
      const weekIndex = canWriteInventory ? absoluteCol - 1 : absoluteCol
      const weekCol = nextWeeks[weekIndex]
      if (!weekCol) continue
      appliedCols = Math.max(appliedCols, c + 1)
      if (cleaned !== '' && !NUMERIC_12_3_PATTERN.test(cleaned)) {
        invalidCells.push({ rowLabel: targetRow.warehouseName, colLabel: `第 ${weekCol.week} 周`, rawValue: cleaned })
      }
      targetRow.transitByWeek[weekCol.key] = cleaned === '0' ? '' : cleaned
      pastedCellKeys.push(`${targetRow.warehouseId}::${weekCol.key}`)
      touchedTransit = true
    }
  }

  const overflowRows = Math.max(0, effectiveStartRow + grid.length - nextRows.length)
  return {
    nextDraft: { ...draft, weeks: nextWeeks, rows: nextRows },
    appliedRows,
    appliedCols,
    expandedWeeks,
    overflowRows,
    invalidCells,
    pastedCellKeys,
    touchedInventory,
    touchedTransit,
  }
}

export function clearSelectionCells(input: {
  draft: ProductMatrixDraft
  range: CellRange
  canWriteInventory: boolean
  canWriteShipments: boolean
}): { nextDraft: ProductMatrixDraft; touchedInventory: boolean; touchedTransit: boolean } {
  const { draft, range, canWriteInventory, canWriteShipments } = input
  const nextRows = draft.rows.map((row) => ({
    ...row,
    transitByWeek: { ...row.transitByWeek },
    delayByWeek: { ...row.delayByWeek },
  }))
  let touchedInventory = false
  let touchedTransit = false

  for (let r = range.minRow; r <= range.maxRow && r < nextRows.length; r += 1) {
    const row = nextRows[r]
    for (let c = range.minCol; c <= range.maxCol; c += 1) {
      if (canWriteInventory && c === 0) {
        row.onHandQty = ''
        touchedInventory = true
      } else if (canWriteShipments) {
        const weekIndex = canWriteInventory ? c - 1 : c
        const week = draft.weeks[weekIndex]
        if (week) {
          row.transitByWeek[week.key] = ''
          touchedTransit = true
        }
      }
    }
  }

  return {
    nextDraft: { ...draft, rows: nextRows },
    touchedInventory,
    touchedTransit,
  }
}

export function serializeSelectionToTsv(
  draft: ProductMatrixDraft,
  range: CellRange,
  hasInventoryCol: boolean,
): string {
  const lines: string[] = []
  for (let r = range.minRow; r <= range.maxRow && r < draft.rows.length; r += 1) {
    const row = draft.rows[r]
    const cols: string[] = []
    for (let c = range.minCol; c <= range.maxCol; c += 1) {
      if (hasInventoryCol && c === 0) {
        cols.push(row.onHandQty ?? '')
      } else {
        const weekIndex = hasInventoryCol ? c - 1 : c
        const week = draft.weeks[weekIndex]
        cols.push(week ? (row.transitByWeek[week.key] ?? '') : '')
      }
    }
    lines.push(cols.join('\t'))
  }
  return lines.join('\n')
}

export function computeMatrixTotals(draft: ProductMatrixDraft, weeksOverride?: MatrixWeekColumn[]) {
  const weeks = weeksOverride ?? draft.weeks
  let inventoryMillis = 0
  let grandTransitMillis = 0
  const weekTotalsMillis: Record<string, number> = {}
  const rowTransitTotalsMillis: Record<string, number> = {}

  for (const week of weeks) {
    weekTotalsMillis[week.key] = 0
  }

  for (const row of draft.rows) {
    inventoryMillis += toMillis(row.onHandQty)
    let rowTransit = 0
    for (const week of weeks) {
      const valueMillis = toMillis(row.transitByWeek[week.key] ?? '')
      rowTransit += valueMillis
      weekTotalsMillis[week.key] = (weekTotalsMillis[week.key] ?? 0) + valueMillis
    }
    rowTransitTotalsMillis[row.warehouseId] = rowTransit
    grandTransitMillis += rowTransit
  }

  return {
    inventoryMillis,
    grandTransitMillis,
    weekTotalsMillis,
    rowTransitTotalsMillis,
  }
}
