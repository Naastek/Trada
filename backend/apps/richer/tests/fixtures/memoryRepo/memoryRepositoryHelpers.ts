

import type {
Execution,
LegalContract,
ReportingFilters
} from '../../../server/domain.js'




import { allocateMoneyByWeights,DecimalValue,sumDecimals } from '../../../server/decimal.js'

import { HttpError } from '../../../server/httpError.js'

import { calculateProfitSnapshot,type ProfitSnapshotInput } from '../../../server/profit.js'

import { decimalString } from '../../../server/validation.js'







export function cleanText(value: string, field: string, max = 200) {
  const normalized = value.trim()
  if (!normalized) throw new HttpError(400, `${field} 不能为空`)
  if (normalized.length > max) throw new HttpError(400, `${field} 过长`)
  return normalized
}


export function dateValue(value: string, field: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new HttpError(400, `${field} 必须是有效日期`)
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() !== Number(match[2]) - 1 || parsed.getUTCDate() !== Number(match[3])) throw new HttpError(400, `${field} 必须是有效日期`)
  return value
}


export function normalizedReportingFilters(filters: ReportingFilters = {}) {
  const customerGroupId = filters.customerGroupId?.trim() || undefined
  const businessPortfolioId = filters.businessPortfolioId?.trim() || undefined
  const dealId = filters.dealId?.trim() || undefined
  const customerPartyId = filters.customerPartyId?.trim() || undefined
  const productId = filters.productId?.trim() || undefined
  const tradeType = filters.tradeType?.trim() || undefined
  const month = filters.month?.trim() || undefined
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
  return { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType, month }
}


export function decimal(value: string, field: string, positive = false, scale = 6) {
  try { return DecimalValue.parse(decimalString(value, field, scale, { positive, nonNegative: !positive }), { field, positive, nonNegative: !positive }) }
  catch (error) { throw new HttpError(400, error instanceof Error ? error.message : `${field} 无效`) }
}


export function taxRate(value: string, field: string) {
  const rate = decimal(value, field, false, 2)
  if (rate.isGreaterThan(DecimalValue.parse('100'))) throw new HttpError(400, `${field} 不能超过 100%`)
  return rate.toString(2)
}


export function redactReason() {
  return 'Richer business operation'
}


export function businessProfitSnapshot(input: ProfitSnapshotInput) {
  try { return calculateProfitSnapshot(input) }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, error instanceof Error ? error.message : '利润计算输入无效') }
}


export function effectiveContractUnitPrice(value: Pick<LegalContract, 'pricingMode' | 'unitPrice' | 'totalAmount' | 'quantity'>) {
  if (value.pricingMode === 'unit_price') return value.unitPrice
  if (!value.totalAmount || !value.quantity) return null
  return DecimalValue.parse(value.totalAmount).divide(DecimalValue.parse(value.quantity)).toString(6)
}


export function totalPriceAllocations(
  contract: Pick<LegalContract, 'pricingMode' | 'totalAmount' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (contract.pricingMode !== 'total_amount' || !contract.totalAmount || !contract.quantity) return null
  const consumed = sumDecimals(executions.map((row) => DecimalValue.parse(row.quantity)))
  const accrued = DecimalValue.parse(contract.totalAmount).multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map((row) => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}


export function directCostAllocations(
  contract: Pick<LegalContract, 'directCosts' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (!contract.quantity) return new Map<string, string>()
  const total = sumDecimals(contract.directCosts.map((cost) => DecimalValue.parse(cost.amount)))
  const consumed = sumDecimals(executions.map((row) => DecimalValue.parse(row.quantity)))
  const accrued = total.multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map((row) => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}
