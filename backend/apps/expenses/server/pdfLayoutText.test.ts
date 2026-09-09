import { describe, expect, it } from 'vitest'
import { locateInvoiceFields } from './pdfLayoutText.js'
import { extractInvoiceIdentity } from './invoiceIdentity.js'
import { recognizeInvoiceAmount } from './createApp.js'

function tsv(words: Array<[string, number, number, number?]>) {
  return words.map(([text, x, y, height = 10], index) => `5\t1\t0\t0\t0\t${index}\t${x}\t${y}\t40\t${height}\t100\t${text}`).join('\n')
}
const totalWords: Array<[string, number, number, number?]> = [
  ['合计', 10, 170], ['¥161.78', 240, 170], ['¥4.85', 350, 170],
  ['价税合计', 10, 200], ['(大写)', 60, 200], ['壹佰陆拾陆圆陆角叁分', 110, 200], ['(小写)', 300, 200], ['¥166.63', 350, 200],
]

describe('invoice layout evidence', () => {
  it('locates the total on its own visual row even when PDF object order is reversed', () => {
    const evidence = locateInvoiceFields(tsv([...totalWords].reverse()))
    expect(evidence.totalText).toBe('价税合计(大写)壹佰陆拾陆圆陆角叁分(小写)¥166.63')
    expect(recognizeInvoiceAmount('标签和值的对象顺序不连续', evidence)).toEqual({ amountCents: 16663, status: 'verified' })
    expect(evidence.totalText).not.toContain('161.78')
  })

  it('keeps a one-cent mismatch unresolved instead of substituting uppercase money', () => {
    const evidence = locateInvoiceFields(tsv(totalWords.map(([text, ...box]) => [text === '¥166.63' ? '¥166.62' : text, ...box])))
    expect(recognizeInvoiceAmount(evidence.totalText!, evidence)).toEqual({ amountCents: null, status: 'mismatch' })
    expect(recognizeInvoiceAmount('价税合计(大写)壹佰陆拾陆圆陆角叁分(小写)¥166.63', evidence)).toEqual({ amountCents: null, status: 'mismatch' })
  })

  it.each(['¥166.633', '¥166.63 ¥999.00', '¥166.63.00', '¥166.63/999.00'])('rejects an ambiguous or malformed lowercase total: %s', (amount) => {
    const evidence = locateInvoiceFields(tsv(totalWords.map(([text, ...box]) => [text === '¥166.63' ? amount : text, ...box])))
    expect(recognizeInvoiceAmount(evidence.totalText!, evidence)).toEqual({ amountCents: null, status: 'mismatch' })
    expect(recognizeInvoiceAmount(evidence.totalText!)).toEqual({ amountCents: null, status: 'mismatch' })
  })

  it('does not borrow a subtotal when the total value is missing', () => {
    const evidence = locateInvoiceFields(tsv(totalWords.filter(([text]) => text !== '¥166.63')))
    expect(recognizeInvoiceAmount(evidence.totalText!, evidence).amountCents).toBeNull()
  })

  it('does not combine labels or values from different pages', () => {
    const evidence = locateInvoiceFields(tsv(totalWords).replaceAll('5\t1\t', '5\t2\t'))
    expect(evidence.totalText).toBeNull()
    expect(evidence.invoiceNumber).toBeNull()
  })

  it('refuses multiple invoice totals on a page', () => {
    const evidence = locateInvoiceFields(tsv([...totalWords, ...totalWords.map(([text, x, y]) => [text, x, y + 200] as [string, number, number])]))
    expect(evidence.multipleTotals).toBe(true)
    expect(recognizeInvoiceAmount('价税合计(大写)壹元整(小写)¥1.00', evidence)).toEqual({ amountCents: null, status: 'mismatch' })
  })

  it('joins a separated number with its aligned label, without treating bank or order numbers as an invoice', () => {
    const evidence = locateInvoiceFields(tsv([
      ['发票号码:', 20, 20], ['26990000000000000001', 80, 20],
      ['银行账号', 20, 100], ['26990000000000000002', 80, 100],
    ]))
    expect(evidence.invoiceNumber).toBe('26990000000000000001')
    expect(extractInvoiceIdentity('发票号码:\n开票日期:\n26990000000000000001', evidence)).toBe('digital:26990000000000000001')
    expect(extractInvoiceIdentity('银行账号:26990000000000000001 订单号:26990000000000000002')).toBeNull()
  })

  it('does not attach a distant number to an empty invoice label on the same row', () => {
    const evidence = locateInvoiceFields(tsv([['发票号码:', 20, 20], ['26990000000000000001', 5000, 20]]))
    expect(evidence.invoiceNumber).toBeNull()
    expect(extractInvoiceIdentity('发票号码:                  26990000000000000001', evidence)).toBeNull()
  })

  it('rejects contradictory invoice numbers from text and coordinates', () => {
    const evidence = locateInvoiceFields(tsv([['发票号码:26990000000000000001', 20, 20]]))
    expect(extractInvoiceIdentity('发票号码:26990000000000000002', evidence)).toBeNull()
    expect(extractInvoiceIdentity('发票号码:26990000000000000001\n发票号码:26990000000000000002')).toBeNull()
    expect(extractInvoiceIdentity('发票号码:26990000000000000001/26990000000000000002')).toBeNull()
    expect(extractInvoiceIdentity('发票号码:26990000000000000001;发票号码:26990000000000000002')).toBeNull()
    expect(extractInvoiceIdentity('发票号码:26990000000000000001;银行账号:26990000000000000002')).toBe('digital:26990000000000000001')
    const ambiguous = locateInvoiceFields(tsv([['发票号码:26990000000000000001/26990000000000000002', 20, 20]]))
    expect(extractInvoiceIdentity('', ambiguous)).toBeNull()
  })

  it('preserves legacy identities and does not infer an 8-digit identity without a code', () => {
    expect(extractInvoiceIdentity('发票代码:131002261015\n发票号码:14922234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('发祭代矾 _“13100 2261015\n发票号码 : 1492 2 234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('发票号码:14922234')).toBeNull()
    expect(extractInvoiceIdentity('发票号码:269900000000000000011')).toBeNull()
    expect(extractInvoiceIdentity('发票号码:26990000000000000001 开票日期:2026年09月01日')).toBe('digital:26990000000000000001')
  })
})
