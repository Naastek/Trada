/**
 * Structured reconciliation schedule & due-date calculation (TRADA-15 Rule 5).
 *
 * Strictly distinguishes `0` (same-day settlement, 0 days) from `null` (unconfigured):
 * missing rules NEVER default to 0 days or trigger false overdue alarms.
 */

export type FolioSettlementCycle = 'prepaid' | 'per_order' | 'weekly' | 'semi_monthly' | 'monthly'
export type FolioPaymentAnchor = 'outbound_date' | 'received_date' | 'reconciliation_date' | 'invoice_date'

export const FOLIO_SETTLEMENT_CYCLES: readonly FolioSettlementCycle[] = [
  'prepaid',
  'per_order',
  'weekly',
  'semi_monthly',
  'monthly',
] as const

export const FOLIO_PAYMENT_ANCHORS: readonly FolioPaymentAnchor[] = [
  'outbound_date',
  'received_date',
  'reconciliation_date',
  'invoice_date',
] as const

export interface StructuredSettlementTerms {
  settlementCycle: FolioSettlementCycle | null
  reconciliationDay: number | null
  reconciliationDaySecondary: number | null
  paymentAnchor: FolioPaymentAnchor | null
  paymentDays: number | null
}

export interface ComputedScheduleDates {
  status: 'ok' | 'missing_terms' | 'missing_anchor_date'
  reconciliationDueDate: string | null
  paymentDueDate: string | null
  missingReason: string | null
}

function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function addCalendarDays(dateStr: string, days: number): string | null {
  const parts = parseIsoDateParts(dateStr)
  if (!parts || !Number.isFinite(days)) return null
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
  dt.setUTCDate(dt.getUTCDate() + Math.trunc(days))
  return dt.toISOString().slice(0, 10)
}

function clampDayOfMonth(year: number, month: number, targetDay: number): string {
  const maxDay = daysInMonth(year, month)
  const day = Math.min(Math.max(1, targetDay), maxDay)
  return formatIsoDate(year, month, day)
}

function nextMonth(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 }
}

function prevMonth(year: number, month: number): { year: number; month: number } {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }
}

/**
 * Given a transaction date `T` (YYYY-MM-DD), computes the reconciliation due date `R(T)`
 * according to `settlementCycle` and `reconciliationDay` / `reconciliationDaySecondary`.
 *
 * - `monthly`: if `day(T) <= D`, `min(D, lastDay(month(T)))`; else next month's `min(D, lastDay)`.
 * - `semi_monthly`: sorts `[D1, D2]`; returns first cut-off >= `day(T)` in current month, else `D1` of next month.
 * - `weekly`: `reconciliationDay` in `1..7` (1=Mon .. 7=Sun); returns next matching weekday on or after `T`.
 * - `per_order` / `prepaid`: returns `T`.
 */
export function computeReconciliationDueDate(
  transactionDate: string,
  terms: Pick<StructuredSettlementTerms, 'settlementCycle' | 'reconciliationDay' | 'reconciliationDaySecondary'>,
): string | null {
  const parts = parseIsoDateParts(transactionDate)
  if (!parts || !terms.settlementCycle) return null

  if (terms.settlementCycle === 'prepaid' || terms.settlementCycle === 'per_order') {
    return transactionDate
  }

  if (terms.settlementCycle === 'monthly') {
    const d = terms.reconciliationDay
    if (d === null || d === undefined || d < 1 || d > 31) return null
    const currentMonthDate = clampDayOfMonth(parts.year, parts.month, d)
    if (transactionDate <= currentMonthDate) return currentMonthDate
    const nxt = nextMonth(parts.year, parts.month)
    return clampDayOfMonth(nxt.year, nxt.month, d)
  }

  if (terms.settlementCycle === 'semi_monthly') {
    const d1 = terms.reconciliationDay
    const d2 = terms.reconciliationDaySecondary
    if (d1 === null || d1 === undefined || d1 < 1 || d1 > 31) return null
    const candidates = [d1, ...(d2 !== null && d2 !== undefined && d2 >= 1 && d2 <= 31 ? [d2] : [])].sort(
      (a, b) => a - b,
    )
    for (const d of candidates) {
      const candidateDate = clampDayOfMonth(parts.year, parts.month, d)
      if (transactionDate <= candidateDate) return candidateDate
    }
    const nxt = nextMonth(parts.year, parts.month)
    return clampDayOfMonth(nxt.year, nxt.month, candidates[0]!)
  }

  if (terms.settlementCycle === 'weekly') {
    const targetDow = terms.reconciliationDay
    if (targetDow === null || targetDow === undefined || targetDow < 1 || targetDow > 7) return null
    const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
    const currentIsoDow = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay()
    const delta = (targetDow - currentIsoDow + 7) % 7
    dt.setUTCDate(dt.getUTCDate() + delta)
    return dt.toISOString().slice(0, 10)
  }

  return null
}

/**
 * Computes both `reconciliationDueDate` and `paymentDueDate` for an execution or order.
 * Respects `paymentDays === 0` (same-day due) and explicitly returns `missing_terms` when `null`.
 */
export function computeExecutionScheduleDates(input: {
  outboundDate?: string | null
  receivedDate?: string | null
  invoiceDate?: string | null
  executionDate?: string | null
  terms: StructuredSettlementTerms
}): ComputedScheduleDates {
  const { terms } = input
  const baseDate = input.outboundDate ?? input.executionDate ?? input.receivedDate ?? null
  const reconciliationDueDate = baseDate ? computeReconciliationDueDate(baseDate, terms) : null

  if (terms.paymentDays === null || terms.paymentDays === undefined) {
    return {
      status: 'missing_terms',
      reconciliationDueDate,
      paymentDueDate: null,
      missingReason: '未配置账期天数',
    }
  }

  const effectiveAnchor: FolioPaymentAnchor =
    terms.paymentAnchor ?? (reconciliationDueDate ? 'reconciliation_date' : 'outbound_date')

  let anchorDate: string | null = null
  if (effectiveAnchor === 'reconciliation_date') {
    anchorDate = reconciliationDueDate
    if (!anchorDate) {
      return {
        status: 'missing_terms',
        reconciliationDueDate: null,
        paymentDueDate: null,
        missingReason: '账期按对账日起算，但未配置完整对账周期/对账日',
      }
    }
  } else if (effectiveAnchor === 'received_date') {
    anchorDate = input.receivedDate ?? null
    if (!anchorDate) {
      return {
        status: 'missing_anchor_date',
        reconciliationDueDate,
        paymentDueDate: null,
        missingReason: '待客户签收后起算账期',
      }
    }
  } else if (effectiveAnchor === 'invoice_date') {
    anchorDate = input.invoiceDate ?? null
    if (!anchorDate) {
      return {
        status: 'missing_anchor_date',
        reconciliationDueDate,
        paymentDueDate: null,
        missingReason: '待开票后起算账期',
      }
    }
  } else {
    anchorDate = input.outboundDate ?? input.executionDate ?? null
    if (!anchorDate) {
      return {
        status: 'missing_anchor_date',
        reconciliationDueDate,
        paymentDueDate: null,
        missingReason: '缺少出库/执行日期',
      }
    }
  }

  const paymentDueDate = addCalendarDays(anchorDate, terms.paymentDays)
  return {
    status: paymentDueDate ? 'ok' : 'missing_anchor_date',
    reconciliationDueDate,
    paymentDueDate,
    missingReason: paymentDueDate ? null : '日期格式无效',
  }
}

/**
 * Computes the suggested `[periodStart, periodEnd]` window for creating a new Richer
 * settlement period around a reference date (defaults to today in YYYY-MM-DD).
 */
export function suggestReconciliationPeriodWindow(
  referenceDate: string,
  terms: Pick<StructuredSettlementTerms, 'settlementCycle' | 'reconciliationDay' | 'reconciliationDaySecondary'>,
): { periodStart: string; periodEnd: string } | null {
  const parts = parseIsoDateParts(referenceDate)
  if (!parts || !terms.settlementCycle) return null

  if (terms.settlementCycle === 'monthly') {
    const d = terms.reconciliationDay ?? 31
    const periodEnd = computeReconciliationDueDate(referenceDate, {
      settlementCycle: 'monthly',
      reconciliationDay: d,
      reconciliationDaySecondary: null,
    })
    if (!periodEnd) return null
    const endParts = parseIsoDateParts(periodEnd)!
    const prev = prevMonth(endParts.year, endParts.month)
    const prevEnd = clampDayOfMonth(prev.year, prev.month, d)
    const periodStart = addCalendarDays(prevEnd, 1)
    return periodStart ? { periodStart, periodEnd } : null
  }

  if (terms.settlementCycle === 'semi_monthly') {
    const d1 = terms.reconciliationDay
    const d2 = terms.reconciliationDaySecondary
    if (!d1 || !d2) return null
    const [low, high] = d1 <= d2 ? [d1, d2] : [d2, d1]
    const lowDate = clampDayOfMonth(parts.year, parts.month, low)
    const highDate = clampDayOfMonth(parts.year, parts.month, high)
    if (referenceDate <= lowDate) {
      const prev = prevMonth(parts.year, parts.month)
      const prevHigh = clampDayOfMonth(prev.year, prev.month, high)
      const periodStart = addCalendarDays(prevHigh, 1)
      return periodStart ? { periodStart, periodEnd: lowDate } : null
    }
    if (referenceDate <= highDate) {
      const periodStart = addCalendarDays(lowDate, 1)
      return periodStart ? { periodStart, periodEnd: highDate } : null
    }
    const nxt = nextMonth(parts.year, parts.month)
    const nxtLow = clampDayOfMonth(nxt.year, nxt.month, low)
    const periodStart = addCalendarDays(highDate, 1)
    return periodStart ? { periodStart, periodEnd: nxtLow } : null
  }

  if (terms.settlementCycle === 'weekly') {
    const periodEnd = computeReconciliationDueDate(referenceDate, terms)
    if (!periodEnd) return null
    const periodStart = addCalendarDays(periodEnd, -6)
    return periodStart ? { periodStart, periodEnd } : null
  }

  return { periodStart: referenceDate, periodEnd: referenceDate }
}

const CYCLE_LABELS: Record<FolioSettlementCycle, string> = {
  prepaid: '先款后货',
  per_order: '逐单结算',
  weekly: '周结',
  semi_monthly: '半月结',
  monthly: '月结',
}

const ANCHOR_LABELS: Record<FolioPaymentAnchor, string> = {
  outbound_date: '提货/出库后',
  received_date: '签收后',
  reconciliation_date: '对账后',
  invoice_date: '开票后',
}

const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const

export function formatStructuredSettlementSummary(terms: StructuredSettlementTerms): string | null {
  const parts: string[] = []
  if (terms.settlementCycle) {
    parts.push(CYCLE_LABELS[terms.settlementCycle])
    if (terms.settlementCycle === 'monthly' && terms.reconciliationDay != null) {
      parts.push(terms.reconciliationDay === 31 ? '每月末对账' : `每月 ${terms.reconciliationDay} 日对账`)
    } else if (terms.settlementCycle === 'semi_monthly' && terms.reconciliationDay != null) {
      const d1 = terms.reconciliationDay === 31 ? '月末' : `${terms.reconciliationDay} 日`
      const d2 =
        terms.reconciliationDaySecondary != null
          ? terms.reconciliationDaySecondary === 31
            ? '月末'
            : `${terms.reconciliationDaySecondary} 日`
          : null
      parts.push(d2 ? `每月 ${d1} / ${d2} 对账` : `每月 ${d1} 对账`)
    } else if (terms.settlementCycle === 'weekly' && terms.reconciliationDay != null) {
      const wd = WEEKDAY_LABELS[terms.reconciliationDay] ?? `周 ${terms.reconciliationDay}`
      parts.push(`每${wd}对账`)
    }
  }
  if (terms.paymentDays !== null && terms.paymentDays !== undefined) {
    const anchorPrefix = terms.paymentAnchor ? ANCHOR_LABELS[terms.paymentAnchor] : ''
    parts.push(terms.paymentDays === 0 ? `${anchorPrefix}当日现结` : `${anchorPrefix} ${terms.paymentDays} 天结款`.trim())
  }
  return parts.length > 0 ? parts.join(' · ') : null
}
