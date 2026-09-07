import { replaceSearchParams } from '@trada/shared/navigationState'

export const INSPECTION_CONTEXT_PARAM = 'sdtInspection'

export type InspectionContext = {
  from?: string
  to?: string
  grain?: 'day' | 'week'
  productIds?: string[]
  warehouseIds?: string[]
  customerIds?: string[]
}

export type InspectionContextAllowedIds = {
  productIds?: readonly string[]
  warehouseIds?: readonly string[]
  customerIds?: readonly string[]
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function permittedIds(value: unknown, allowedIds?: readonly string[]) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return undefined
  if (value.length === 0) return []
  const allowed = allowedIds ? new Set(allowedIds) : null
  const ids = [...new Set(value.map((item) => item.trim()).filter((item) => item.length > 0 && item.length <= 300 && (!allowed || allowed.has(item))))]
  return ids.length > 0 ? ids : undefined
}

/** Read only the portable, non-business-result filters shared by inspection views. */
export function readInspectionContext(
  search = window.location.search,
  allowedIds: InspectionContextAllowedIds = {},
): InspectionContext {
  try {
    const raw = new URLSearchParams(search).get(INSPECTION_CONTEXT_PARAM)
    if (!raw || raw.length > 6000) return {}
    const value = JSON.parse(raw) as Record<string, unknown>
    if (!value || Array.isArray(value) || typeof value !== 'object') return {}

    const result: InspectionContext = {}
    if (isValidDate(value.from) && isValidDate(value.to) && value.from <= value.to) {
      result.from = value.from
      result.to = value.to
    }
    if (value.grain === 'day' || value.grain === 'week') result.grain = value.grain
    for (const key of ['productIds', 'warehouseIds', 'customerIds'] as const) {
      const ids = permittedIds(value[key], allowedIds[key])
      if (ids !== undefined) result[key] = ids
    }
    return result
  } catch {
    return {}
  }
}

/** Preserve unrelated query/hash state while updating the small shared inspection context. */
export function writeInspectionContext(context: InspectionContext) {
  replaceSearchParams({ [INSPECTION_CONTEXT_PARAM]: JSON.stringify(context) })
}

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function isoWeekStart(date: string) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  const weekday = parsed.getUTCDay() || 7
  parsed.setUTCDate(parsed.getUTCDate() - weekday + 1)
  return parsed
}

function addIsoWeeks(date: string, weeks: number) {
  const start = isoWeekStart(date)
  start.setUTCDate(start.getUTCDate() + weeks * 7)
  return start.toISOString().slice(0, 10)
}

export type MatrixCompatibleInspectionContext = {
  context: InspectionContext
  truncated: boolean
}

/**
 * The legacy matrix is intentionally smaller than the 365-day supply-demand
 * table: 92 calendar days in daily mode and 13 ISO weeks in weekly mode.
 */
export function matrixCompatibleInspectionContext(context: InspectionContext): MatrixCompatibleInspectionContext {
  if (!context.from || !context.to) return { context, truncated: false }
  const grain = context.grain ?? 'week'
  const maximumTo = grain === 'day'
    ? addDays(context.from, 91)
    : addDays(addIsoWeeks(context.from, 13), -1)
  if (context.to <= maximumTo) return { context, truncated: false }
  return { context: { ...context, to: maximumTo }, truncated: true }
}
