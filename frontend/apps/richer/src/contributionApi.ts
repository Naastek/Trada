import { request, type Currency, type ContractAmountItem } from './api'

export type ContributionMode = 'estimated' | 'verified'
export type ContributionDimension = 'customer_group' | 'business_portfolio' | 'trade_deal'
export type VerifiedProfitComponentState = 'verified_complete' | 'verified_zero' | 'not_applicable'
export type VerifiedProfitSource = 'freight_orders' | 'profit_snapshots' | 'other_costs' | 'contract_amount_items' | 'none'
export type VerifiedProfitAdjustmentTreatment =
  | 'included_in_receivable'
  | 'included_in_payable'
  | 'sales_adjustment'
  | 'purchase_adjustment'
  | 'profit_increase'
  | 'profit_decrease'

export type VerifiedProfitComponentDeclaration = {
  state: VerifiedProfitComponentState
  source: VerifiedProfitSource
  sourceIds: string[]
}

export type VerifiedProfitDeclarationComponents = {
  settlements: { receivableLineIds: string[]; payableLineIds: string[] }
  freight: VerifiedProfitComponentDeclaration
  directCost: VerifiedProfitComponentDeclaration
  otherCost: VerifiedProfitComponentDeclaration
  adjustments: VerifiedProfitComponentDeclaration & {
    decisions: Array<{ itemId: string; treatment: VerifiedProfitAdjustmentTreatment }>
  }
  specialLoss: VerifiedProfitComponentDeclaration
}

export type VerifiedProfitDeclaration = {
  id: string
  dealId: string
  month: string
  currency: Currency
  revision: number
  components: VerifiedProfitDeclarationComponents
  reason: string
  evidenceDocumentIds: string[]
  createdByAuthUserId: string
  idempotencyKey: string
  inputHash: string
  createdAt: string
}

export type CreateVerifiedProfitDeclarationInput = {
  month: string
  currency: Currency
  baseRevision?: number
  reason: string
  evidenceDocumentIds: string[]
  components: Omit<VerifiedProfitDeclarationComponents, 'settlements'>
  idempotencyKey: string
}

export type VerifiedProfitReviewCandidate = {
  source: VerifiedProfitSource
  sourceIds: string[]
  amount: string
}

export type VerifiedProfitReview = {
  dealId: string
  month: string
  currency: Currency
  executionIds: string[]
  settlement: {
    receivableLineIds: string[]
    payableLineIds: string[]
    revenueAmount: string
    purchaseAmount: string
  }
  components: {
    freight: { candidates: VerifiedProfitReviewCandidate[] }
    directCost: { candidates: VerifiedProfitReviewCandidate[] }
    otherCost: { candidates: VerifiedProfitReviewCandidate[] }
    adjustments: {
      sourceIds: string[]
      items: Array<{
        id: string
        amount: string
        financialEffect: ContractAmountItem['financialEffect']
        status: ContractAmountItem['status']
        allowedTreatments: VerifiedProfitAdjustmentTreatment[]
      }>
    }
    specialLoss: { allowedStates: Array<'verified_zero' | 'not_applicable'> }
  }
  currentDeclaration: VerifiedProfitDeclaration | null
  baseRevision: number
  blockers: ContributionBlocker[]
  canSubmit: boolean
}

export type ContributionFilters = {
  month: string
  customerGroupId?: string
  businessPortfolioId?: string
  dealId?: string
  productId?: string
  customerPartyId?: string
  mode: ContributionMode
  dimension: ContributionDimension
  currency?: Currency
}

export type ContributionBlocker = {
  code: string
  message: string
  dealId?: string
  executionId?: string
  sourceId?: string
}

export type ContributionRow = {
  id: string
  label: string
  customerGroupId: string | null
  businessPortfolioId: string | null
  dealId: string | null
  currency: Currency
  salesAmount: string
  profitAmount: string
  profitRate: string | null
  salesShareRate: string | null
  profitShareRate: string | null
  selectedDealCount: number
  includedDealCount: number
  selectedExecutionCount: number
  includedExecutionCount: number
  coverage: 'complete' | 'partial' | 'unavailable'
  blockers: ContributionBlocker[]
}

export type ContributionBucket = {
  currency: Currency
  totalSalesAmount: string
  totalProfitAmount: string
  totalProfitRate: string | null
  salesShareAvailable: boolean
  profitShareAvailable: boolean
  selectedDealCount: number
  includedDealCount: number
  selectedExecutionCount: number
  includedExecutionCount: number
  rows: ContributionRow[]
}

export type ContributionReport = {
  mode: ContributionMode
  dimension: ContributionDimension
  month: string
  scope: 'global' | 'owner'
  buckets: ContributionBucket[]
  generatedAt: string
}

export const contributionApi = {
  report: async (filters: ContributionFilters): Promise<ContributionReport> => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value)
    const result = await request<{ report: ContributionReport }>(`/reporting/contributions?${params}`)
    return result.report
  },
}
