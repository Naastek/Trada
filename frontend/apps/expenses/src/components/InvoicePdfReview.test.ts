import { describe, expect, it } from 'vitest'
import { highlightedIndexes } from './invoicePdfHighlight'
import { nextPdfReviewPageNumber, pdfReviewFitScale } from './invoicePdfRender'

describe('InvoicePdfReview recognition coordinates', () => {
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

  it('fits a landscape invoice page to the available width without changing its aspect ratio', () => {
    const scale = pdfReviewFitScale(1_480, 920, 1_020, 590)

    expect(scale).toBeCloseTo(1_020 / 1_480)
    expect(1_480 * scale).toBeLessThanOrEqual(1_020)
    expect((1_480 * scale) / (920 * scale)).toBeCloseTo(1_480 / 920)
  })

  it('keeps a portrait A4 invoice readable at full width and lets the review area scroll vertically', () => {
    const scale = pdfReviewFitScale(920, 1_480, 1_020, 590)

    expect(scale).toBe(1)
    expect(920 * scale).toBeLessThanOrEqual(1_020)
    expect(1_480 * scale).toBeGreaterThan(590)
  })

  it('loads multi-page PDF previews strictly in page order', () => {
    const pages = [1, 2, 3].map((pageNumber) => ({ page: { pageNumber } }))
    expect(nextPdfReviewPageNumber(pages, new Set())).toBe(1)
    expect(nextPdfReviewPageNumber(pages, new Set([1]))).toBe(2)
    expect(nextPdfReviewPageNumber(pages, new Set([1, 2, 3]))).toBeNull()
  })
})
