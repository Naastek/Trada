import { parseDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'

/** A source is recorded even when every arrival cell for that product is zero.
 * snapshot_date is only a compatibility watermark for mixed-date workbooks. */
export type ShipmentSheetSource = {
  sheetId?: string
  sheetName: string
  productId: string
  inventoryDate: string | null
  transitDate: string
  scheduleYear: number
}

export function shipmentDateText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(value)
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value
    return `${part('year')}-${part('month')}-${part('day')}`
  }
  return parseDateOnly(String(value).slice(0, 10))
}

export function readShipmentSheetSources(raw: unknown): ShipmentSheetSource[] {
  // Old snapshots have no per-sheet evidence. Never manufacture dates for them.
  if (raw === null || raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 100) badRequest('在途来源日期不完整，请重新核对库存与在途数据')
  const products = new Set<string>()
  const sheetNames = new Set<string>()
  const sheetIds = new Set<string>()
  return raw.map((value): ShipmentSheetSource => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest('在途来源日期格式不正确')
    const row = value as Record<string, unknown>
    if (typeof row.sheetName !== 'string' || !row.sheetName.trim() || typeof row.productId !== 'string' || !row.productId.trim()
      || typeof row.transitDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.transitDate) || !parseDateOnly(row.transitDate)
      || row.inventoryDate !== null && (typeof row.inventoryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.inventoryDate) || !parseDateOnly(row.inventoryDate))
      || typeof row.scheduleYear !== 'number' || !Number.isInteger(row.scheduleYear) || row.scheduleYear < 2000 || row.scheduleYear > 2100
      || row.sheetId !== undefined && (typeof row.sheetId !== 'string' || !row.sheetId.trim())) {
      badRequest('在途来源日期格式不正确')
    }
    if (products.has(row.productId) || sheetNames.has(row.sheetName) || typeof row.sheetId === 'string' && sheetIds.has(row.sheetId)) {
      badRequest('同一产品只能对应一份工作表日期，请核对产品匹配')
    }
    products.add(row.productId)
    sheetNames.add(row.sheetName)
    if (typeof row.sheetId === 'string') sheetIds.add(row.sheetId)
    return {
      ...(typeof row.sheetId === 'string' ? { sheetId: row.sheetId } : {}),
      sheetName: row.sheetName,
      productId: row.productId,
      inventoryDate: row.inventoryDate as string | null,
      transitDate: row.transitDate,
      scheduleYear: row.scheduleYear,
    }
  }).sort((left, right) => left.productId.localeCompare(right.productId, 'en'))
}

export function shipmentSnapshotProductDate(snapshot: { snapshot_date: unknown; sheet_sources?: unknown }, productId: string): string | null {
  const sources = readShipmentSheetSources(snapshot.sheet_sources)
  if (!sources.length) return shipmentDateText(snapshot.snapshot_date)
  return sources.find((source) => source.productId === productId)?.transitDate ?? null
}

export function shipmentSnapshotDateRange(snapshot: { snapshot_date: unknown; sheet_sources?: unknown }) {
  const sources = readShipmentSheetSources(snapshot.sheet_sources)
  const dates = sources.map((source) => source.transitDate).sort()
  const fallback = shipmentDateText(snapshot.snapshot_date)
  return { start: dates[0] ?? fallback, end: dates.at(-1) ?? fallback }
}

export function olderShipmentSources(
  sources: ShipmentSheetSource[],
  current: { snapshot_date: unknown; sheet_sources?: unknown } | null,
): ShipmentSheetSource[] {
  if (!current) return []
  return sources.filter((source) => {
    const previous = shipmentSnapshotProductDate(current, source.productId)
    return previous !== null && source.transitDate < previous
  })
}
