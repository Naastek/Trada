export function dateInputValue(value: string) {
  const normalized = value.trim()
  return normalized.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1-$2-$3')
}

export function normalizeDateInputValue(value: string) {
  const normalized = value.trim()
  const match = normalized.match(/^(\d{4})[/-](\d{2})[/-](\d{2})$/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value
}

type CalendarCell = {
  day: number
  iso: string
  outside: boolean
}

export function padDatePart(value: number) {
  return String(value).padStart(2, '0')
}

export function isoDate(date: Date) {
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`
}

export function parseDateValue(value: string) {
  const normalized = normalizeDateInputValue(value)
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null
  return date
}

export function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

export function addMonthsClamped(date: Date, offset: number) {
  const targetMonth = new Date(date.getFullYear(), date.getMonth() + offset, 1)
  const lastTargetDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate()
  return new Date(
    targetMonth.getFullYear(),
    targetMonth.getMonth(),
    Math.min(date.getDate(), lastTargetDay),
  )
}

export function calendarCells(month: Date): CalendarCell[] {
  const firstDay = startOfMonth(month)
  const mondayOffset = (firstDay.getDay() + 6) % 7
  const start = new Date(firstDay.getFullYear(), firstDay.getMonth(), 1 - mondayOffset)

  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    return {
      day: date.getDate(),
      iso: isoDate(date),
      outside: date.getMonth() !== firstDay.getMonth(),
    }
  })
}

