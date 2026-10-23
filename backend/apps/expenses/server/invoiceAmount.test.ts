import { describe, expect, it } from 'vitest'
import { extractInvoiceAmountCents, recognizeInvoiceAmount } from './invoiceAmount.js'

describe('invoice amount recognition module boundary', () => {
  it('requires uppercase and lowercase totals to agree down to cents', () => {
    expect(recognizeInvoiceAmount('价税合计（大写）壹角贰分（小写）￥0.12')).toEqual({ amountCents: 12, status: 'verified' })
    expect(recognizeInvoiceAmount('价税合计（大写）壹角贰分（小写）￥0.13')).toEqual({ amountCents: null, status: 'mismatch' })
  })

  it('preserves empty, duplicate, CRLF and amount-limit evidence semantics', () => {
    expect(recognizeInvoiceAmount('')).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount('价税合计（大写）\r\n壹佰零肆元整\r\n（小写）￥104.00')).toEqual({ amountCents: 10_400, status: 'verified' })
    expect(recognizeInvoiceAmount('价税合计（大写）壹佰零肆元整（小写）￥104.00 ￥104.00')).toEqual({ amountCents: null, status: 'mismatch' })
    expect(recognizeInvoiceAmount('价税合计（大写）零元整（小写）￥0.00')).toEqual({ amountCents: 0, status: 'verified' })
    expect(recognizeInvoiceAmount('价税合计（大写）壹亿元整（小写）￥100000000.00')).toEqual({ amountCents: 10_000_000_000, status: 'verified' })
    expect(extractInvoiceAmountCents('价税合计（大写）壹亿零壹元整（小写）￥100000001.00')).toBeNull()
  })

  it('does not accept a valid numeric prefix or conflicting layout evidence', () => {
    expect(extractInvoiceAmountCents('价税合计（大写）壹佰零肆元整（小写）￥104.001')).toBeNull()
    expect(recognizeInvoiceAmount('价税合计（大写）壹佰零肆元整（小写）￥104.00', { totalText: '价税合计（大写）壹佰零伍元整（小写）￥105.00', multipleTotals: false, invoiceNumber: null, conflictingInvoiceNumbers: false })).toEqual({ amountCents: null, status: 'mismatch' })
  })
})
