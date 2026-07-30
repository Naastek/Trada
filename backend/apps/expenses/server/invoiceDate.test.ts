import { describe, expect, it } from 'vitest'

import { extractInvoiceDate, sortInvoicesByIssueDate } from './invoiceDate.js'

describe('invoice issue date export order', () => {
  it('recognizes common labeled Chinese invoice dates and rejects invalid dates', () => {
    expect(extractInvoiceDate('发票号码：123\n开票日期：2026年07月24日')).toBe('2026-07-24')
    expect(extractInvoiceDate('开 票 日 期\n2026-7-3')).toBe('2026-07-03')
    expect(extractInvoiceDate('开票日期：2026/02/30')).toBeNull()
    expect(extractInvoiceDate('乘车日期：2026年07月21日')).toBeNull()
  })

  it('sorts dated invoices ascending and keeps undated invoices last in their existing order', () => {
    const rows = [
      { id: 'undated-a', invoice_date: null, sort_order: 1, upload_sequence: 1 },
      { id: 'newer', invoice_date: '2026-07-24', sort_order: 0, upload_sequence: 1 },
      { id: 'older', invoice_date: '2026-07-03', sort_order: 2, upload_sequence: 1 },
      { id: 'undated-b', invoice_date: null, sort_order: 3, upload_sequence: 1 },
    ]

    expect(sortInvoicesByIssueDate(rows).map((row) => row.id)).toEqual(['older', 'newer', 'undated-a', 'undated-b'])
  })
})
