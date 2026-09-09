export type DateOnly = string

const dayMs = 86_400_000

export function addDays(date: DateOnly, days: number): DateOnly {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

const businessDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function stokaBusinessDate(now = new Date()): DateOnly {
  const values = new Map(businessDateFormatter.formatToParts(now).map((part) => [part.type, part.value]))
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`
}

export function today(): DateOnly {
  return new Date().toISOString().slice(0, 10)
}

export function daysBetween(start: DateOnly, end: DateOnly): number {
  const a = Date.parse(`${start}T00:00:00.000Z`)
  const b = Date.parse(`${end}T00:00:00.000Z`)
  return Math.floor((b - a) / dayMs)
}

function normalizedDate(year: number, month: number, day: number): DateOnly | null {
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseDateOnly(value: unknown): DateOnly | null {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null
    return value.toISOString().slice(0, 10)
  }
  const text = String(value).trim()
  if (!text) return null

  const hyphenMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (hyphenMatch) {
    return normalizedDate(Number(hyphenMatch[1]), Number(hyphenMatch[2]), Number(hyphenMatch[3]))
  }

  const compactMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  if (compactMatch) {
    return normalizedDate(Number(compactMatch[1]), Number(compactMatch[2]), Number(compactMatch[3]))
  }

  return null
}

export function dateOnly(value: unknown): DateOnly {
  return parseDateOnly(value) ?? String(value ?? '').slice(0, 10)
}

export function isDateOnly(value: unknown): value is DateOnly {
  return typeof value === 'string' && parseDateOnly(value) === value
}

export function startOfIsoWeek(date: DateOnly): DateOnly {
  const value = new Date(`${date}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

export function endOfIsoWeek(date: DateOnly): DateOnly {
  return addDays(startOfIsoWeek(date), 6)
}

export function getIsoWeek(date: DateOnly): { isoYear: number; isoWeek: number } {
  const value = new Date(`${date}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() + 4 - day)
  const isoYear = value.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const isoWeek = Math.ceil((((value.getTime() - yearStart.getTime()) / dayMs) + 1) / 7)
  return { isoYear, isoWeek }
}

export function startOfIsoWeekNumber(isoYear: number, isoWeek: number): DateOnly {
  const jan4 = new Date(Date.UTC(isoYear, 0, 4))
  const jan4Day = jan4.getUTCDay() || 7
  jan4.setUTCDate(jan4.getUTCDate() - jan4Day + 1 + (isoWeek - 1) * 7)
  return jan4.toISOString().slice(0, 10)
}

export function endOfIsoWeekNumber(isoYear: number, isoWeek: number): DateOnly {
  return addDays(startOfIsoWeekNumber(isoYear, isoWeek), 6)
}

export function resolvePeriod(period: unknown, fallbackDate = today()): { start: DateOnly; end: DateOnly } {
  const base = isDateOnly(fallbackDate) ? fallbackDate : today()
  switch (String(period ?? 'this_week')) {
    case 'next_week': {
      const start = addDays(startOfIsoWeek(base), 7)
      return { start, end: addDays(start, 6) }
    }
    case 'this_month': {
      const start = `${base.slice(0, 8)}01`
      const value = new Date(`${start}T00:00:00.000Z`)
      value.setUTCMonth(value.getUTCMonth() + 1)
      value.setUTCDate(0)
      return { start, end: value.toISOString().slice(0, 10) }
    }
    case 'next_30_days':
      return { start: base, end: addDays(base, 29) }
    case 'this_week':
    default:
      return { start: startOfIsoWeek(base), end: endOfIsoWeek(base) }
  }
}

export function weekBuckets(
  from: DateOnly,
  weeks: number,
): Array<{ index: number; start: DateOnly; end: DateOnly; from: DateOnly; to: DateOnly; isoYear: number; isoWeek: number; label: string }> {
  const first = startOfIsoWeek(isDateOnly(from) ? from : today())
  return Array.from({ length: weeks }, (_, index) => {
    const start = addDays(first, index * 7)
    const end = addDays(start, 6)
    const { isoYear, isoWeek } = getIsoWeek(start)
    return { index, start, end, from: start, to: end, isoYear, isoWeek, label: `${start.slice(5)}~${end.slice(5)}` }
  })
}
