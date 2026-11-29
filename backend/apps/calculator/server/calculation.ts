import Decimal from 'decimal.js'

import { HttpError } from './httpError.js'

export const UNIT_OPTIONS = ['kg', 'ton', 'piece', 'carton'] as const
export const CURRENCY_OPTIONS = ['CNY', 'USD', 'EUR', 'HKD'] as const
export type Unit = typeof UNIT_OPTIONS[number]
export type CostMethod = 'per_unit' | 'fixed' | 'per_vehicle'
export interface PurchaseTerms { prepaymentDays: number; annualRate: string }
export interface SaleTerms { days: number; annualRate: string }
export interface AdditionalCost { id: string; type: string; name: string; method: CostMethod; amount: string; vehicleLoad?: string; vehicleLoadUnit?: 'kg' | 'ton' }
export interface CalculationInput {
  currency: 'CNY' | 'USD' | 'EUR' | 'HKD'
  unit: Unit
  quantity: string
  purchasePrice: string
  purchaseTerms: PurchaseTerms
  salePrice: string
  saleTerms: SaleTerms
  costs: AdditionalCost[]
}
export interface CalculationResult {
  purchaseAmount: string
  revenueAmount: string
  purchasePrepaymentFinancingCost: string
  saleFinancingCost: string
  financingCostAmount: string
  additionalCostAmount: string
  totalCostAmount: string
  profitPerUnit: string
  contractProfit: string
  marginRate: string
  costBreakdown: Array<{ id: string; name: string; amount: string; perUnit: string }>
}

function decimal(value: unknown, label: string, options: { positive?: boolean; max?: string } = {}) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new HttpError(400, `${label}必须是数字`)
  let result: Decimal
  try { result = new Decimal(value) } catch { throw new HttpError(400, `${label}格式无效`) }
  if (!result.isFinite() || result.isNegative() || (options.positive && result.isZero())) throw new HttpError(400, `${label}必须${options.positive ? '大于' : '不小于'} 0`)
  if (options.max && result.greaterThan(options.max)) throw new HttpError(400, `${label}超出允许范围`)
  return result
}

function money(value: Decimal) { return value.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed() }
function rate(value: Decimal) { return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed() }
function loadInUnit(load: Decimal, loadUnit: 'kg' | 'ton', targetUnit: Unit) {
  if (targetUnit !== 'kg' && targetUnit !== 'ton') throw new HttpError(400, '按车运费只适用于 KG 或吨计价')
  if (loadUnit === targetUnit) return load
  return loadUnit === 'ton' ? load.times(1000) : load.dividedBy(1000)
}

export function calculateProfit(input: CalculationInput): CalculationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '计算输入无效')
  if (!CURRENCY_OPTIONS.includes(input.currency)) throw new HttpError(400, '币种无效')
  if (!UNIT_OPTIONS.includes(input.unit)) throw new HttpError(400, '计价单位无效')
  if (!input.purchaseTerms || typeof input.purchaseTerms !== 'object' || Array.isArray(input.purchaseTerms)) throw new HttpError(400, '采购付款条件无效')
  if (!input.saleTerms || typeof input.saleTerms !== 'object' || Array.isArray(input.saleTerms)) throw new HttpError(400, '销售回款条件无效')
  const quantity = decimal(input.quantity, '合同数量', { positive: true, max: '1000000000000' })
  const purchasePrice = decimal(input.purchasePrice, '买入单价', { max: '1000000000000' })
  const salePrice = decimal(input.salePrice, '卖出单价', { max: '1000000000000' })
  const purchasePrepaymentDays = decimal(input.purchaseTerms.prepaymentDays ?? 0, '采购预付款天数', { max: '3650' })
  const saleDays = decimal(input.saleTerms.days, '销售账期天数', { max: '3650' })
  const purchaseRate = decimal(input.purchaseTerms.annualRate, '采购年利率', { max: '100' }).dividedBy(100)
  const saleRate = decimal(input.saleTerms.annualRate, '销售年利率', { max: '100' }).dividedBy(100)
  if (!Array.isArray(input.costs)) throw new HttpError(400, '其他成本必须是列表')
  if (input.costs.length > 100) throw new HttpError(400, '其他成本最多 100 项')

  const purchaseAmount = purchasePrice.times(quantity)
  const revenueAmount = salePrice.times(quantity)
  const purchasePrepaymentFinancingCost = purchaseAmount.times(purchaseRate).times(purchasePrepaymentDays).dividedBy(365)
  const saleFinancingCost = revenueAmount.times(saleRate).times(saleDays).dividedBy(365)
  const seen = new Set<string>()
  const costBreakdown = input.costs.map((cost, index) => {
    if (!cost || typeof cost.id !== 'string' || !cost.id.trim() || seen.has(cost.id)) throw new HttpError(400, `第 ${index + 1} 项成本 ID 无效`)
    seen.add(cost.id)
    const name = typeof cost.name === 'string' ? cost.name.trim() : ''
    if (!name || name.length > 80) throw new HttpError(400, `第 ${index + 1} 项成本名称无效`)
    const amount = decimal(cost.amount, `${name}金额`, { max: '1000000000000' })
    let total: Decimal
    if (cost.method === 'per_unit') total = amount.times(quantity)
    else if (cost.method === 'fixed') total = amount
    else if (cost.method === 'per_vehicle') {
      const vehicleLoad = decimal(cost.vehicleLoad, `${name}单车载重`, { positive: true, max: '1000000000' })
      if (cost.vehicleLoadUnit !== 'kg' && cost.vehicleLoadUnit !== 'ton') throw new HttpError(400, `${name}载重单位无效`)
      total = quantity.dividedBy(loadInUnit(vehicleLoad, cost.vehicleLoadUnit, input.unit)).times(amount)
    } else throw new HttpError(400, `${name}计费方式无效`)
    return { id: cost.id, name, amount: money(total), perUnit: money(total.dividedBy(quantity)) }
  })
  const additionalCostAmount = costBreakdown.reduce((total, cost) => total.plus(cost.amount), new Decimal(0))
  const totalCostAmount = purchaseAmount.plus(purchasePrepaymentFinancingCost).plus(saleFinancingCost).plus(additionalCostAmount)
  const contractProfit = revenueAmount.minus(totalCostAmount)
  return {
    purchaseAmount: money(purchaseAmount), revenueAmount: money(revenueAmount), purchasePrepaymentFinancingCost: money(purchasePrepaymentFinancingCost),
    saleFinancingCost: money(saleFinancingCost), financingCostAmount: money(purchasePrepaymentFinancingCost.plus(saleFinancingCost)), additionalCostAmount: money(additionalCostAmount), totalCostAmount: money(totalCostAmount),
    profitPerUnit: money(contractProfit.dividedBy(quantity)), contractProfit: money(contractProfit),
    marginRate: rate(revenueAmount.isZero() ? new Decimal(0) : contractProfit.dividedBy(revenueAmount).times(100)), costBreakdown,
  }
}
