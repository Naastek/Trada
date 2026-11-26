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

export type XsyWarehouseCandidate = {
  warehouseId: string | null
  folioRecordId: string | null
  code: string
  name: string
  portName: string
  region: string
  adopted: boolean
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
}

export type ProductMatrixDraft = {
  productId: string
  inventoryDate: string
  transitDate: string
  weeks: MatrixWeekColumn[]
  rows: MatrixRowDraft[]
}

const DAY_MS = 86_400_000
const MAX_WEEK_COLUMNS = 53
const NUMERIC_12_3_PATTERN = /^\d{1,9}(?:\.\d{1,3})?$/

export function weekColumnKey(year: number, week: number): string {
  return `${year}-W${String(week).padStart(2, '0')}`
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
  const fallbackWeeks = product.weeks && product.weeks.length > 0
    ? product.weeks
    : (() => {
        const current = getIsoWeekFromDate(product.transitDate || today)
        return buildConsecutiveWeeks(current.year, current.week, 7)
      })()

  return {
    productId: product.productId,
    inventoryDate: product.inventoryDate ?? today,
    transitDate: product.transitDate ?? today,
    weeks: fallbackWeeks.map((week) => ({ ...week })),
    rows: product.rows.map((row) => ({
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      portName: row.portName,
      onHandQty: formatEditableNumber(row.onHandQtyTon),
      transitByWeek: Object.fromEntries(
        Object.entries(row.transitByWeek ?? {}).map(([key, value]) => [key, formatEditableNumber(value)]),
      ),
      delayByWeek: { ...(row.delayByWeek ?? {}) },
    })),
  }
}

export function serializeDraftForCompare(draft: ProductMatrixDraft): string {
  return JSON.stringify({
    productId: draft.productId,
    inventoryDate: draft.inventoryDate,
    transitDate: draft.transitDate,
    weeks: draft.weeks.map((w) => w.key),
    rows: draft.rows.map((row) => ({
      warehouseId: row.warehouseId,
      onHandQty: normalizeCellInput(row.onHandQty),
      transit: draft.weeks.map((w) => {
        const val = normalizeCellInput(row.transitByWeek[w.key] ?? '')
        return val === '0' ? '' : val
      }),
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

export function parseClipboardMatrix(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  // Excel appends a trailing newline to copied ranges; drop trailing empty line(s)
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
}

/**
 * Applies a rectangular TSV/Excel paste starting at `(startRowIndex, startCol)`.
 * When `includeInventoryCol` is true:
 *   col 0 = inventory, col 1..N = weeks[0..N-1]
 * When `includeInventoryCol` is false (transit-only user):
 *   col 0..N-1 = weeks[0..N-1]
 * Automatically appends consecutive ISO weeks (with cross-year rollover) when
 * pasted columns exceed current week headers and transit editing is allowed.
 */
export function applyClipboardPaste(input: {
  draft: ProductMatrixDraft
  clipboardText: string
  startRowIndex: number
  startColumn: PasteTargetColumn
  canWriteInventory: boolean
  canWriteShipments: boolean
}): PasteMatrixResult {
  const { draft, clipboardText, startRowIndex, startColumn, canWriteInventory, canWriteShipments } = input
  const grid = parseClipboardMatrix(clipboardText)
  const maxPasteCols = Math.max(...grid.map((row) => row.length), 0)
  const nextWeeks = draft.weeks.map((week) => ({ ...week }))
  const nextRows = draft.rows.map((row) => ({
    ...row,
    transitByWeek: { ...row.transitByWeek },
    delayByWeek: { ...row.delayByWeek },
  }))

  const startOffset = startColumn.kind === 'inventory'
    ? 0
    : (canWriteInventory ? 1 : 0) + startColumn.weekIndex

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
    const targetRowIndex = startRowIndex + r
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
    }
  }

  const overflowRows = Math.max(0, startRowIndex + grid.length - nextRows.length)
  return {
    nextDraft: { ...draft, weeks: nextWeeks, rows: nextRows },
    appliedRows,
    appliedCols,
    expandedWeeks,
    overflowRows,
    invalidCells,
    pastedCellKeys,
  }
}

export function computeMatrixTotals(draft: ProductMatrixDraft) {
  let inventoryMillis = 0
  let grandTransitMillis = 0
  const weekTotalsMillis: Record<string, number> = {}
  const rowTransitTotalsMillis: Record<string, number> = {}

  for (const week of draft.weeks) {
    weekTotalsMillis[week.key] = 0
  }

  for (const row of draft.rows) {
    inventoryMillis += toMillis(row.onHandQty)
    let rowTransit = 0
    for (const week of draft.weeks) {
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
