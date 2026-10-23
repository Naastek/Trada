import { describe, expect, it } from 'vitest'
import { buildDeliveryRowsHtml, buildPickupRowsHtml, createEmptyResolvedLineItem, escapeHtml, renderValue, slashDate } from './documentPdfRows.js'

describe('document PDF row HTML boundary', () => {
  it('keeps empty values blank and escapes text instead of interpreting markup', () => {
    expect(renderValue(null)).toContain('&nbsp;')
    expect(renderValue(undefined)).toContain('paper-value-text--empty')
    expect(renderValue(' <A & B> ')).toContain('&lt;A &amp; B&gt;')
    expect(escapeHtml(`"'&<>`)).toBe('&quot;&#39;&amp;&lt;&gt;')
    expect(slashDate(' 2026-10-22 ')).toBe('2026/10/22')
    expect(slashDate(undefined)).toBe('/')
    expect(slashDate('not-a-date')).toBe('not-a-date')
  })

  it('preserves repeated row order and renders CRLF batch separators', () => {
    const first = { ...createEmptyResolvedLineItem(), productId: 'P1', productName: 'Alpha', batch: 'A\r\nB' }
    const second = { ...createEmptyResolvedLineItem(), productId: 'P2', productName: 'Alpha', batch: 'A\r\nB' }
    const input = [first, second]
    const before = structuredClone(input)
    const pickup = buildPickupRowsHtml(input, '仓库')
    const delivery = buildDeliveryRowsHtml(input)
    expect(input).toEqual(before)
    for (const html of [pickup, delivery]) {
      expect(html.match(/Alpha/g)).toHaveLength(2)
      expect(html.match(/A<br \/>B/g)).toHaveLength(2)
      expect(html.indexOf('<td>1</td>')).toBeLessThan(html.indexOf('<td>2</td>'))
    }
  })

  it('keeps five empty rows and ignores entries beyond the supported row limit', () => {
    for (const html of [buildPickupRowsHtml([], ''), buildDeliveryRowsHtml([])]) {
      expect(html.match(/<tr>/g)).toHaveLength(5)
      expect(html).not.toContain('undefined')
    }
    const rows = Array.from({ length: 6 }, (_, index) => ({
      ...createEmptyResolvedLineItem(), productId: `P${index}`, productName: `PRODUCT-${index}`,
    }))
    for (const html of [buildPickupRowsHtml(rows, ''), buildDeliveryRowsHtml(rows)]) {
      expect(html).toContain('PRODUCT-4')
      expect(html).not.toContain('PRODUCT-5')
    }
  })
})
