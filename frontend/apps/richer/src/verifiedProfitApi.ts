import { request, type ContractAmountItem, type Currency } from './api'

export type VerifiedProfitComponentState = 'verified_complete' | 'verified_zero' | 'not_applicable'
export type VerifiedProfitSource = 'freight_orders' | 'profit_snapshots' | 'other_costs' | 'contract_amount_items' | 'none'
export type VerifiedProfitAdjustmentTreatment = 'included_in_receivable' | 'included_in_payable' | 'sales_adjustment' | 'purchase_adjustment' | 'profit_increase' | 'profit_decrease'

export type VerifiedProfitComponentDeclaration = {
  state: VerifiedProfitComponentState
  source: VerifiedProfitSource
  sourceIds: string[]
  verificationBasis: string
  evidenceDocumentIds: string[]
}

export type VerifiedProfitDeclaration = {
  id: string
  dealId: string
  month: string
  currency: Currency
  revision: number
  reason: string
  evidenceDocumentIds: string[]
  components: {
    freight: VerifiedProfitComponentDeclaration
    directCost: VerifiedProfitComponentDeclaration
    otherCost: VerifiedProfitComponentDeclaration
    adjustments: VerifiedProfitComponentDeclaration & { decisions: Array<{ itemId: string; treatment: VerifiedProfitAdjustmentTreatment }> }
    specialLoss: VerifiedProfitComponentDeclaration
  }
}

export type VerifiedProfitReviewCandidate = { source: VerifiedProfitSource; sourceIds: string[]; evidenceDocumentIds: string[]; amount: string }
export type VerifiedProfitReview = {
  dealId: string
  month: string
  currency: Currency
  settlement: { receivableLineIds: string[]; payableLineIds: string[]; revenueAmount: string; purchaseAmount: string }
  components: {
    freight: { candidates: VerifiedProfitReviewCandidate[] }
    directCost: { candidates: VerifiedProfitReviewCandidate[] }
    otherCost: { candidates: VerifiedProfitReviewCandidate[] }
    adjustments: { sourceIds: string[]; items: Array<{ id: string; amount: string; financialEffect: ContractAmountItem['financialEffect']; status: ContractAmountItem['status']; evidenceDocumentId: string | null; allowedTreatments: VerifiedProfitAdjustmentTreatment[] }> }
    specialLoss: { allowedStates: Array<'verified_zero' | 'not_applicable'> }
  }
  currentDeclaration: VerifiedProfitDeclaration | null
  baseRevision: number
  blockers: Array<{ code: string; message: string }>
  canSubmit: boolean
}

export type CreateVerifiedProfitDeclarationInput = {
  month: string
  currency: Currency
  baseRevision: number
  reason: string
  evidenceDocumentIds: string[]
  components: VerifiedProfitDeclaration['components']
  idempotencyKey: string
}

export const verifiedProfitApi = {
  review: async (dealId: string, month: string, currency: Currency) => {
    const params = new URLSearchParams({ month, currency })
    return (await request<{ review: VerifiedProfitReview }>(`/trade-deals/${encodeURIComponent(dealId)}/verified-profit-review?${params}`)).review
  },
  create: async (dealId: string, input: CreateVerifiedProfitDeclarationInput) => (
    await request<{ declaration: VerifiedProfitDeclaration }>(`/trade-deals/${encodeURIComponent(dealId)}/verified-profit-declarations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey }, body: JSON.stringify(input),
    })
  ).declaration,
}
