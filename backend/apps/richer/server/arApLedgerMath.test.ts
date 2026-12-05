import { describe, expect, it } from 'vitest'
import { DecimalValue } from './decimal.js'
import {
  allocateSignedMoneyByWeights,
  computeMaxAdditionalInvoiceSettlement,
  computeSourceLedgerState,
  computeTaxInclusiveBillableAmount,
  formatMicroUnitsToMoney,
  roundMicroUnitsToMoney,
} from './arApLedgerMath.js'
import {
  normalizeInvoiceRecognitionPayload,
  sanitizeInvoiceRecognitionForPacta,
} from './invoiceRecognition.js'

describe('arApLedgerMath & invoiceRecognition redlines', () => {
  it('supports both positive (normal) and negative (red credit) deterministic allocations to 0.01 fen', () => {
    const pos = allocateSignedMoneyByWeights(DecimalValue.parse('100.00'), [
      { key: 'a', weight: DecimalValue.parse('1') },
      { key: 'b', weight: DecimalValue.parse('1') },
      { key: 'c', weight: DecimalValue.parse('1') },
    ])
    expect([...pos.values()]).toEqual(['33.34', '33.33', '33.33'])

    const red = allocateSignedMoneyByWeights(DecimalValue.parse('-100.00'), [
      { key: 'a', weight: DecimalValue.parse('1') },
      { key: 'b', weight: DecimalValue.parse('1') },
      { key: 'c', weight: DecimalValue.parse('1') },
    ])
    expect([...red.values()]).toEqual(['-33.34', '-33.33', '-33.33'])
  })

  it('P0-2: refuses to treat tax_exclusive quotes with missing taxRate as 0% tax', () => {
    const missing = computeTaxInclusiveBillableAmount({
      rawAmount: DecimalValue.parse('1000.00'),
      taxBasis: 'tax_exclusive',
      taxRatePercent: null,
    })
    expect(missing).toEqual({ ok: false, reason: 'pending_tax_rate' })

    const converted = computeTaxInclusiveBillableAmount({
      rawAmount: DecimalValue.parse('1000.00'),
      taxBasis: 'tax_exclusive',
      taxRatePercent: '13',
    })
    expect(converted).toEqual({
      ok: true,
      taxInclusiveAmount: '1130.00',
      taxExclusiveAmount: '1000.00',
      taxAmount: '130.00',
    })
  })

  it('P0-3 Example 1: 100 CNY order pre-settled 40 CNY directly then invoiced 100 CNY caps remaining collectible at 60 CNY', () => {
    const sourceState = computeSourceLedgerState({
      effectiveBillableAmount: '100.00',
      netInvoicedAmount: '100.00',
      directSettledAmount: '40.00',
      invoiceSettledAmount: '0.00',
      refundedFromSourceAmount: '0.00',
      hasLinkedInvoicePartialSettlement: false,
      reconciliationStatus: 'reconciled',
    })
    expect(sourceState.remainingClaimAmount).toBe('60.00')
    expect(sourceState.settlementStatus).toBe('partially_settled')

    const cap = computeMaxAdditionalInvoiceSettlement({
      invoiceEffectiveNetAmount: '100.00',
      invoiceSettledAmount: '0.00',
      linkedSources: [
        {
          sourceKey: 'execution_sale:exec-1',
          invoiceAllocatedAmount: '100.00',
          sourceRemainingClaim: sourceState.remainingClaimAmount,
        },
      ],
    })
    expect(cap.invoiceRemaining).toBe('100.00')
    expect(cap.sourcesRemainingCap).toBe('60.00')
    expect(cap.maxCollectible).toBe('60.00')
  })

  it('2A Example 2: 100 CNY order with only 60 CNY invoiced and 60 CNY paid stays partially_settled (remaining 40 CNY)', () => {
    const state = computeSourceLedgerState({
      effectiveBillableAmount: '100.00',
      netInvoicedAmount: '60.00',
      directSettledAmount: '0.00',
      invoiceSettledAmount: '60.00',
      refundedFromSourceAmount: '0.00',
      hasLinkedInvoicePartialSettlement: false,
      reconciliationStatus: 'unreconciled',
    })
    expect(state.remainingClaimAmount).toBe('40.00')
    expect(state.invoiceStatus).toBe('partially_invoiced')
    expect(state.settlementStatus).toBe('partially_settled')

    const fullySettled = computeSourceLedgerState({
      effectiveBillableAmount: '100.00',
      netInvoicedAmount: '100.00',
      directSettledAmount: '0.00',
      invoiceSettledAmount: '100.00',
      refundedFromSourceAmount: '0.00',
      hasLinkedInvoicePartialSettlement: false,
      reconciliationStatus: 'reconciled',
    })
    expect(fullySettled.remainingClaimAmount).toBe('0.00')
    expect(fullySettled.settlementStatus).toBe('settled')
  })

  it('1B & §3: validates 20-digit digital invoice, arithmetic mismatch, entity matching, and strips ALL amounts for Pacta preview', () => {
    const recognized = normalizeInvoiceRecognitionPayload(
      {
        fields: {
          invoiceKind: { value: 'vat_digital_special', sourceText: '电子发票（增值税专用发票）', confidence: 'high' },
          invoiceCode: { value: null, sourceText: null, confidence: 'low' },
          invoiceNumber: { value: '2631 2000 0062 8541 0176', sourceText: '2631 2000 0062 8541 0176', confidence: 'high' },
          issueDate: { value: '2026-10-01', sourceText: '2026年10月01日', confidence: 'high' },
          sellerName: { value: '上海测试外部公司', sourceText: '上海测试外部公司', confidence: 'high' },
          sellerTaxId: { value: '91310000111111111A', sourceText: '91310000111111111A', confidence: 'high' },
          buyerName: { value: '顺新晖（东莞）供应链管理有限公司', sourceText: '顺新晖（东莞）供应链管理有限公司', confidence: 'high' },
          buyerTaxId: { value: '91441900222222222B', sourceText: '91441900222222222B', confidence: 'high' },
          currency: { value: 'CNY', sourceText: '¥', confidence: 'high' },
          taxExclusiveAmount: { value: '733688.85', sourceText: '¥733688.85', confidence: 'high' },
          taxAmount: { value: '95379.55', sourceText: '¥95379.55', confidence: 'high' },
          totalAmount: { value: '829068.50', sourceText: '¥829068.50', confidence: 'high' }, // intentional 0.10 mismatch
          isRedInvoice: { value: 'false', sourceText: null, confidence: 'high' },
        },
        items: [{ itemName: '牛油', amount: '733688.85', unitPrice: '100.00' }],
        warnings: ['存在金额差额 ¥0.10', '扫描件底部略模糊'],
      },
      'qwen3.8-max',
      {
        ownEntityCandidates: [{ id: 'own-1', name: '广荟食品有限公司', taxId: '91310000999999999Z' }],
        partyCandidates: [{ id: 'party-1', name: '顺新晖（东莞）供应链管理有限公司', taxId: '91441900222222222B' }],
      },
    )

    expect(recognized.fields.invoiceNumber.value).toBe('26312000006285410176')
    expect(recognized.fields.totalAmount.confidence).toBe('low')
    expect(recognized.entityMatch?.neitherPartyMatchesOwnEntity).toBe(true)
    expect(recognized.warnings.some((w) => w.includes('未匹配到我方主体'))).toBe(true)

    // 1B: Pacta preview MUST contain ZERO financial fields or leaked numbers
    const pactaPreview = sanitizeInvoiceRecognitionForPacta(recognized)
    expect(pactaPreview.invoiceNumber.value).toBe('26312000006285410176')
    expect(pactaPreview.issueDate.value).toBe('2026-10-01')
    expect(pactaPreview.buyerName.value).toBe('顺新晖（东莞）供应链管理有限公司')

    const serialized = JSON.stringify(pactaPreview)
    expect(serialized).not.toContain('totalAmount')
    expect(serialized).not.toContain('taxAmount')
    expect(serialized).not.toContain('taxExclusiveAmount')
    expect(serialized).not.toContain('unitPrice')
    expect(serialized).not.toContain('currency')
    expect(serialized).not.toContain('829068')
    expect(serialized).not.toContain('733688')
    expect(serialized).not.toContain('95379')
    expect(serialized).not.toContain('0.10')
    expect(pactaPreview.warnings).toEqual([])
    expect(pactaPreview.invoiceNumber.sourceText).toBeNull()
  })

  it('[Ablation Guard] formats large micro-unit BigInts to exact fen without JS Number precision loss', () => {
    // 90,071,992,547.41 CNY -> 90,071,992,547,410,000n micro-units (> Number.MAX_SAFE_INTEGER = 9,007,199,254,740,991)
    const hugeUnits = 90_071_992_547_410_000n
    expect(formatMicroUnitsToMoney(hugeUnits)).toBe('90071992547.41')
    expect(roundMicroUnitsToMoney(hugeUnits).units).toBe(hugeUnits)
    expect(formatMicroUnitsToMoney(-12_345_675_000n)).toBe('-12345.68')
    expect(formatMicroUnitsToMoney(0n)).toBe('0.00')
  })
})
