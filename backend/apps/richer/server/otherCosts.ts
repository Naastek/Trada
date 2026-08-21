import { DecimalValue, sumDecimals } from './decimal.js'
import type { OtherCostEntry, OtherCostItem } from './domain.js'

export function otherCostAmounts(entries: OtherCostEntry[]) {
  const total = (type: OtherCostEntry['entryType']) => sumDecimals(entries.filter(entry => entry.entryType === type).map(entry => DecimalValue.parse(entry.amount)))
  const estimated = total('estimate')
  const actual = total('actual')
  const offset = total('offset')
  const effective = estimated.add(actual).subtract(offset)
  const hasActual = entries.some(entry => entry.entryType === 'actual')
  const hasOffset = entries.some(entry => entry.entryType === 'offset')
  return {
    estimatedAmount: estimated.toString(2),
    actualAmount: actual.toString(2),
    offsetAmount: offset.toString(2),
    effectiveAmount: effective.toString(2),
    varianceAmount: hasActual ? estimated.subtract(actual).toString(2) : null,
    status: (hasActual && hasOffset ? 'reconciled' : hasActual ? 'actual' : 'estimated') as OtherCostItem['status'],
  }
}

export function withOtherCostAmounts<T extends Omit<OtherCostItem, 'estimatedAmount' | 'actualAmount' | 'offsetAmount' | 'effectiveAmount' | 'varianceAmount' | 'status'>>(item: T): OtherCostItem {
  return { ...item, ...otherCostAmounts(item.entries) }
}

export function otherCostForReportingMonth(item: OtherCostItem, month?: string): OtherCostItem | null {
  if (!month) return item
  const entries = item.entries.filter(entry => entry.occurredOn.startsWith(`${month}-`))
  return entries.length > 0 ? withOtherCostAmounts({ ...item, entries }) : null
}
