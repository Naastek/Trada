import { describe, expect, it } from 'vitest'

import type { ContractLegalEvent, ExecutionBasis, LegalContract } from './domain.js'
import { assertContractExecutableOn, deriveContractLifecycle } from './contractLifecycle.js'

const baseContract = {
  status: 'effective',
  effectiveDate: '2026-08-01',
  expiryDate: '2026-12-31',
} satisfies Pick<LegalContract, 'status' | 'effectiveDate' | 'expiryDate'>

const interval = {
  id: 'price-1', basisId: 'basis-1', originDraftBasisId: null, contractRevisionId: 'rev-1', sourceDocumentId: 'doc-1', startDate: '2026-08-01', endDate: null,
  currency: 'CNY', pricingMode: 'unit_price', unitPrice: '80.000000', totalAmount: null, taxBasis: 'tax_inclusive', taxRate: '13.00', priceBasis: 'delivered', paymentDays: 30,
  directCosts: [], entryStatus: 'completed', changeReason: '初始报价', createdByAuthUserId: 'assistant', createdAt: '2026-08-01T00:00:00.000Z',
} as const

const basis = {
  id: 'basis-1', contractId: 'contract-1', basisNumber: 'Q-1', sourceType: 'quotation', sourceDocumentId: 'doc-1', contractRevisionId: 'rev-1', purpose: 'independent', targetBasisId: null,
  entryStatus: 'completed', quantity: '100.000', quantityUnit: '箱', validFrom: '2026-08-01', validTo: null, consumedQuantity: '0.000', remainingQuantity: '100.000', priceIntervals: [interval],
  createdByAuthUserId: 'assistant', completedAt: '2026-08-01T00:00:00.000Z', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
} satisfies ExecutionBasis

const event = {
  id: 'event-1', contractId: 'contract-1', eventType: 'termination', lastExecutableDate: '2026-09-30', reason: '双方终止', evidenceDocumentId: 'doc-2', createdByAuthUserId: 'finance', createdAt: '2026-08-20T00:00:00.000Z',
} satisfies ContractLegalEvent

describe('contract lifecycle', () => {
  it('keeps a future termination active through the last executable date', () => {
    expect(deriveContractLifecycle(baseContract, { today: '2026-09-30', hasCurrentMainDocument: true, legalEvents: [event], executionBases: [basis] })).toMatchObject({
      entryStatus: 'completed', dateStatus: 'active', executionStatus: 'executable', scheduledLegalEvent: event,
    })
    expect(() => assertContractExecutableOn(baseContract, [event], '2026-09-30')).not.toThrow()
  })

  it('stops execution on the day after termination', () => {
    expect(deriveContractLifecycle(baseContract, { today: '2026-10-01', hasCurrentMainDocument: true, legalEvents: [event], executionBases: [basis] })).toMatchObject({ dateStatus: 'terminated', executionStatus: 'stopped' })
    expect(() => assertContractExecutableOn(baseContract, [event], '2026-10-01')).toThrow('次日起不能登记订单')
  })

  it('keeps draft separate from legal date status', () => {
    expect(deriveContractLifecycle({ ...baseContract, status: 'draft' }, { today: '2026-08-20', hasCurrentMainDocument: true, executionBases: [basis] })).toMatchObject({ entryStatus: 'draft', dateStatus: 'active', executionStatus: 'no_basis' })
  })

  it('reports a completed framework without prices as not ready', () => {
    expect(deriveContractLifecycle(baseContract, { today: '2026-08-20', hasCurrentMainDocument: true, executionBases: [{ ...basis, priceIntervals: [] }] })).toMatchObject({ dateStatus: 'active', executionStatus: 'no_current_price' })
  })
})
