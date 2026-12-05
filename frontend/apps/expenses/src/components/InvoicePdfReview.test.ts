import { describe, expect, it } from 'vitest'
import { highlightedIndexes } from './invoicePdfHighlight'
import { nextPdfReviewPageNumber, pdfReviewFitScale } from './invoicePdfRender'

describe('InvoicePdfReview recognition coordinates', () => {
  it('keeps a tax amount distinct from the suffix of a larger total', () => {
    const text = ['税额', '9.00', '价税合计（小写）', '109.00']
    expect([...highlightedIndexes(text, [], ['9.00'])]).toEqual([1])
    expect([...highlightedIndexes(text, [], ['109.00'])]).toEqual([3])
    expect([...highlightedIndexes(['税额', '9', '.', '00', '合计', '109', '.', '00'], [], ['9.00'])]).toEqual([1, 2, 3])
    expect([...highlightedIndexes(['税额', '100.00', '9.00', '价税合计（小写）', '109.00'], [], ['9.00'])]).toEqual([2])
    expect([...highlightedIndexes(['税额', '9.00', '109.00'], [], ['9.00'])]).toEqual([1])
    expect([...highlightedIndexes(['税额', '9.00', '109.00'], [], ['109.00'])]).toEqual([2])
    expect([...highlightedIndexes(['总额', '1', '0', '9', '.', '00'], [], ['9.00'])]).toEqual([])
    expect([...highlightedIndexes(['税额', '100.00', '9', '.', '00', '109.00'], [], ['9.00'])]).toEqual([2, 3, 4])
    expect([...highlightedIndexes(['总额', '1', '09.00'], [], ['9.00'])]).toEqual([])
  })

  it('marks every positioned PDF text item intersecting a recognized value', () => {
    expect([...highlightedIndexes(
      ['价税合计', '（小写）', '￥', '48', '.', '00', '项目名称', '出租', '车'],
      ['48.00', '出租车'],
    )]).toEqual([3, 4, 5, 7, 8])
  })

  it('does not highlight unrelated adjacent tax values', () => {
    expect([...highlightedIndexes(['税额', '2.72', '价税合计', '48.00'], ['48.00'])]).toEqual([3])
  })

  it('only highlights the last matching total amount when the same amount appears more than once', () => {
    expect([...highlightedIndexes(['税额', '48.00', '价税合计', '48.00'], [], ['48.00'])]).toEqual([3])
  })

  it('fits a landscape invoice page to the available height without changing its aspect ratio', () => {
    const scale = pdfReviewFitScale(1_480, 920, 1_020, 590)

    expect(scale).toBeCloseTo(590 / 920)
    expect(920 * scale).toBeCloseTo(590)
    expect((1_480 * scale) / (920 * scale)).toBeCloseTo(1_480 / 920)
  })

  it('fits a portrait A4 invoice to the available viewport height so the full page is visible immediately', () => {
    const scale = pdfReviewFitScale(920, 1_480, 1_020, 590)

    expect(scale).toBeCloseTo(590 / 1_480)
    expect(1_480 * scale).toBeCloseTo(590)
    expect(920 * scale).toBeLessThanOrEqual(1_020)
  })

  it('caps height-based upscaling at 2x for small receipts', () => {
    const scale = pdfReviewFitScale(200, 150, 1_000, 800)
    expect(scale).toBe(2)
  })

  it('loads multi-page PDF previews strictly in page order', () => {
    const pages = [1, 2, 3].map((pageNumber) => ({ page: { pageNumber } }))
    expect(nextPdfReviewPageNumber(pages, new Set())).toBe(1)
    expect(nextPdfReviewPageNumber(pages, new Set([1]))).toBe(2)
    expect(nextPdfReviewPageNumber(pages, new Set([1, 2, 3]))).toBeNull()
  })
})
