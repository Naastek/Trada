import { describe, expect, it } from 'vitest'
import { highlightedIndexes } from './invoicePdfHighlight'
import { nextPdfReviewPageNumber, pdfReviewCanvasMetrics, pdfReviewFitScale, pdfReviewPixelRatio } from './invoicePdfRender'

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

  it('renders a one-page PDF with enough backing pixels for a high-density display', () => {
    const ratio = pdfReviewPixelRatio([{ width: 920, height: 1_300 }], 2)
    expect(ratio).toBeGreaterThan(1.8)
    expect(pdfReviewCanvasMetrics(920, 1_300, ratio)).toMatchObject({
      pixelWidth: expect.any(Number),
      pixelHeight: expect.any(Number),
      renderScale: expect.any(Number),
    })
    expect(pdfReviewCanvasMetrics(920, 1_300, ratio).pixelWidth).toBeGreaterThanOrEqual(1_750)
  })

  it('fits a complete landscape invoice page inside the visible review area', () => {
    const scale = pdfReviewFitScale(1_480, 920, 1_020, 590)

    expect(scale).toBeCloseTo(590 / 920)
    expect(1_480 * scale).toBeLessThanOrEqual(1_020)
    expect(920 * scale).toBeLessThanOrEqual(590)
  })

  it('bounds total canvas pixels for a long multi-page PDF', () => {
    const pages = Array.from({ length: 20 }, () => ({ width: 920, height: 1_300 }))
    const ratio = pdfReviewPixelRatio(pages, 3)
    const metrics = pdfReviewCanvasMetrics(920, 1_300, ratio)
    expect(ratio).toBeLessThan(1)
    expect(metrics.pixelWidth * metrics.pixelHeight * pages.length).toBeLessThanOrEqual(20_050_000)
    expect(Math.max(metrics.pixelWidth, metrics.pixelHeight)).toBeLessThanOrEqual(2_600)
  })

  it('bounds the longest backing side for an oversized PDF page', () => {
    const ratio = pdfReviewPixelRatio([{ width: 4_000, height: 4_000 }], 3)
    const metrics = pdfReviewCanvasMetrics(4_000, 4_000, ratio)
    expect(Math.max(metrics.pixelWidth, metrics.pixelHeight)).toBeLessThanOrEqual(2_600)
  })

  it('bounds total backing pixels across oversized PDF pages', () => {
    const pages = [{ width: 4_000, height: 4_000 }, { width: 4_000, height: 4_000 }]
    const ratio = pdfReviewPixelRatio(pages, 3)
    const metrics = pdfReviewCanvasMetrics(4_000, 4_000, ratio)
    expect(metrics.pixelWidth * metrics.pixelHeight * pages.length).toBeLessThanOrEqual(20_000_000)
    expect(Math.max(metrics.pixelWidth, metrics.pixelHeight)).toBeLessThanOrEqual(2_600)
  })

  it('renders multi-page PDF canvases strictly in page order', () => {
    const pages = [1, 2, 3].map((pageNumber) => ({ page: { pageNumber } }))
    expect(nextPdfReviewPageNumber(pages, new Set())).toBe(1)
    expect(nextPdfReviewPageNumber(pages, new Set([1]))).toBe(2)
    expect(nextPdfReviewPageNumber(pages, new Set([1, 2, 3]))).toBeNull()
  })
})
