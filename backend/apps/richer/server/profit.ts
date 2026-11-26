import { createHash, randomUUID } from 'node:crypto'

import { DecimalValue, sumDecimals } from './decimal.js'

export const PROFIT_POLICY_VERSION = 'richer-contribution-v1'

export type TaxBasis = 'tax_inclusive' | 'tax_exclusive'
export type PriceBasis = 'delivered' | 'ex_works'

export type ProfitSnapshotInput = {
  executionId: string
  dealId: string | null
  termsVersion: number | null
  taxBasis: TaxBasis
  quantity: string
  committedQuantity: string
  purchaseUnitPrice?: string
  saleUnitPrice?: string
  purchaseCostAmount?: string
  revenueAmount?: string
  purchasePriceBasis: PriceBasis
  salePriceBasis: PriceBasis
  companyFreightAmounts?: string[]
  directCosts?: Array<{ id: string; amount: string }>
  allocatedDirectCostAmount?: string
  revision?: number
}

export type ProfitSnapshot = {
  id: string
  executionId: string
  dealId: string | null
  termsVersion: number | null
  revision: number
  policyVersion: string
  taxBasis: TaxBasis
  quantity: string
  revenueAmount: string
  purchaseCostAmount: string
  freightCostAmount: string
  allocatedDirectCostAmount: string
  contributionMarginAmount: string
  contributionMarginRate: string
  inputHash: string
  createdAt: string
}

function validateEnum<T extends string>(value: string, values: readonly T[], field: string): asserts value is T {
  if (!values.includes(value as T)) throw new Error(`${field} 无效`)
}

function stableInputHash(input: ProfitSnapshotInput) {
  const stable = {
    ...input,
    companyFreightAmounts: [...(input.companyFreightAmounts ?? [])].sort(),
    directCosts: [...(input.directCosts ?? [])].sort((a, b) => a.id.localeCompare(b.id)),
  }
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex')
}

function numericValue(value: DecimalValue, precision: number, scale: number, field: string) {
  const rendered = value.toString(scale)
  const [whole] = rendered.replace(/^-/, '').split('.')
  if (whole!.length > precision - scale) throw new Error(`${field} 超出 numeric(${precision}, ${scale}) 范围`)
  return rendered
}

/** The single deterministic financial calculation seam used by writes, reports, and rebuilds. */
export function calculateProfitSnapshot(input: ProfitSnapshotInput): ProfitSnapshot {
  if (!input.executionId.trim() || (input.dealId !== null && !input.dealId.trim())) throw new Error('executionId 和 dealId 不能为空')
  if (input.termsVersion !== null && (!Number.isInteger(input.termsVersion) || input.termsVersion < 1)) throw new Error('termsVersion 无效')
  validateEnum(input.taxBasis, ['tax_inclusive', 'tax_exclusive'] as const, 'taxBasis')
  validateEnum(input.purchasePriceBasis, ['delivered', 'ex_works'] as const, 'purchasePriceBasis')
  validateEnum(input.salePriceBasis, ['delivered', 'ex_works'] as const, 'salePriceBasis')

  const quantity = DecimalValue.parse(input.quantity, { field: 'quantity', positive: true })
  const committedQuantity = DecimalValue.parse(input.committedQuantity, { field: 'committedQuantity', positive: true })
  if (quantity.isGreaterThan(committedQuantity)) throw new Error('执行数量不能超过业务承诺数量')
  const revenue = input.revenueAmount === undefined
    ? quantity.multiply(DecimalValue.parse(input.saleUnitPrice ?? '', { field: 'saleUnitPrice', nonNegative: true }))
    : DecimalValue.parse(input.revenueAmount, { field: 'revenueAmount', nonNegative: true })
  const purchaseCost = input.purchaseCostAmount === undefined
    ? quantity.multiply(DecimalValue.parse(input.purchaseUnitPrice ?? '', { field: 'purchaseUnitPrice', nonNegative: true }))
    : DecimalValue.parse(input.purchaseCostAmount, { field: 'purchaseCostAmount', nonNegative: true })
  const freightCost = sumDecimals((input.companyFreightAmounts ?? []).map((amount) =>
    DecimalValue.parse(amount, { field: 'freightAmount', nonNegative: true }),
  ))
  const directCostTotal = sumDecimals((input.directCosts ?? []).map((cost) =>
    DecimalValue.parse(cost.amount, { field: 'directCostAmount', nonNegative: true }),
  ))
  const allocatedDirectCost = input.allocatedDirectCostAmount === undefined
    ? directCostTotal.multiply(quantity).divide(committedQuantity)
    : DecimalValue.parse(input.allocatedDirectCostAmount, { field: 'allocatedDirectCostAmount', nonNegative: true })
  const contribution = revenue.subtract(purchaseCost).subtract(freightCost).subtract(allocatedDirectCost)
  const rate = revenue.isZero()
    ? DecimalValue.fromUnits(0n)
    : contribution.divide(revenue).multiply(DecimalValue.parse('100'))

  return {
    id: randomUUID(),
    executionId: input.executionId,
    dealId: input.dealId,
    termsVersion: input.termsVersion,
    revision: input.revision ?? 1,
    policyVersion: PROFIT_POLICY_VERSION,
    taxBasis: input.taxBasis,
    quantity: numericValue(quantity, 18, 3, 'quantity'),
    revenueAmount: numericValue(revenue, 18, 2, 'revenueAmount'),
    purchaseCostAmount: numericValue(purchaseCost, 18, 2, 'purchaseCostAmount'),
    freightCostAmount: numericValue(freightCost, 18, 2, 'freightCostAmount'),
    allocatedDirectCostAmount: numericValue(allocatedDirectCost, 18, 2, 'allocatedDirectCostAmount'),
    contributionMarginAmount: numericValue(contribution, 18, 2, 'contributionMarginAmount'),
    contributionMarginRate: numericValue(rate, 12, 2, 'contributionMarginRate'),
    inputHash: stableInputHash(input),
    createdAt: new Date().toISOString(),
  }
}
