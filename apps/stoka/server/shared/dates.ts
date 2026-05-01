export type DateOnly = string

export function addDays(date: DateOnly, days: number): DateOnly {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function today(): DateOnly {
  return new Date().toISOString().slice(0, 10)
}

export function daysBetween(start: DateOnly, end: DateOnly): number {
  const a = Date.parse(`${start}T00:00:00.000Z`)
  const b = Date.parse(`${end}T00:00:00.000Z`)
  return Math.floor((b - a) / 86_400_000)
}

