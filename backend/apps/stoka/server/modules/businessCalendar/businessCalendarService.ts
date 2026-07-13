import { addDays, dateOnly, isDateOnly, type DateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { supplyCycleDay } from '../shared/inputValidation.js'

export type CalendarKind = 'holiday' | 'makeup_workday'

type CalendarDayRow = {
  date: unknown
  kind: string
  name: string
}

const maximumBusinessDays = 365
const maximumCalendarScanDays = maximumBusinessDays * 3

function calendarKind(value: unknown): CalendarKind {
  const kind = String(value ?? '').trim()
  if (kind !== 'holiday' && kind !== 'makeup_workday') {
    badRequest('日历类型只能是 holiday 或 makeup_workday')
  }
  return kind
}

function requiredDate(value: unknown, label: string): DateOnly {
  const text = dateOnly(value)
  if (!isDateOnly(text)) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function isWeekend(date: DateOnly): boolean {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay()
  return day === 0 || day === 6
}

export async function upsertBusinessCalendarDay(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
) {
  const payload = {
    date: requiredDate(input.date, '日期'),
    kind: calendarKind(input.kind),
    name: String(input.name ?? '').trim() || (String(input.kind) === 'holiday' ? '节假日' : '调休工作日'),
  }
  await pool.query(
    `insert into business_calendar_days (date, kind, name)
     values ($1, $2, $3)
     on conflict (date) do update
     set kind = excluded.kind,
         name = excluded.name,
         updated_at = now()`,
    [payload.date, payload.kind, payload.name],
  )
  await logOperation(pool, {
    userId,
    actionType: 'upsert',
    objectType: 'business_calendar_day',
    objectId: payload.date,
    newValue: payload,
  })
  return payload
}

export async function listBusinessCalendarDays(pool: Queryable, from?: string, to?: string) {
  const params: unknown[] = []
  const where: string[] = []
  if (from) {
    params.push(requiredDate(from, '开始日期'))
    where.push(`date >= $${params.length}`)
  }
  if (to) {
    params.push(requiredDate(to, '结束日期'))
    where.push(`date <= $${params.length}`)
  }
  const result = await pool.query<CalendarDayRow>(
    `select date, kind, name
     from business_calendar_days
     ${where.length ? `where ${where.join(' and ')}` : ''}
     order by date`,
    params,
  )
  return result.rows.map((row) => ({ date: dateOnly(row.date), kind: row.kind, name: row.name }))
}

export async function isBusinessDate(pool: Queryable, date: DateOnly): Promise<boolean> {
  const result = await pool.query<{ kind: string }>('select kind from business_calendar_days where date = $1', [date])
  const kind = result.rows[0]?.kind
  const override = kind === 'holiday' || kind === 'makeup_workday' ? kind : null
  if (override === 'holiday') return false
  if (override === 'makeup_workday') return true
  return !isWeekend(date)
}

export async function addBusinessDays(pool: Queryable, date: DateOnly, days: number): Promise<DateOnly> {
  supplyCycleDay(days, '工作日天数')
  if (days === 0) return date

  const firstDate = addDays(date, 1)
  const lastDate = addDays(date, maximumCalendarScanDays)
  const result = await pool.query<{ date: unknown; kind: string }>(
    `select date, kind
     from business_calendar_days
     where date >= $1 and date <= $2
     order by date`,
    [firstDate, lastDate],
  )
  const overrides = new Map<DateOnly, CalendarKind>()
  for (const row of result.rows) {
    const overrideDate = dateOnly(row.date)
    if (isDateOnly(overrideDate) && (row.kind === 'holiday' || row.kind === 'makeup_workday')) {
      overrides.set(overrideDate, row.kind)
    }
  }

  let cursor = date
  let remaining = days
  for (let scanned = 0; scanned < maximumCalendarScanDays; scanned += 1) {
    cursor = addDays(cursor, 1)
    const override = overrides.get(cursor)
    const businessDate = override === 'makeup_workday' || (override !== 'holiday' && !isWeekend(cursor))
    if (businessDate) {
      remaining -= 1
      if (remaining === 0) return cursor
    }
  }
  badRequest('工作日日历覆盖过长，无法在安全范围内完成计算')
}
