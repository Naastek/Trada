import { formatDate, formatDateTime, type DateInput } from '@trada/ui/format'

const EXPENSES_TIME_ZONE = 'Asia/Shanghai'

export function formatDisplayDateTime(value: DateInput) {
  return formatDateTime(value, { timeZone: EXPENSES_TIME_ZONE })
}

export function formatDisplayDate(value: DateInput) {
  return formatDate(value, { timeZone: EXPENSES_TIME_ZONE })
}
