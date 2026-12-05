const PDF_REVIEW_DISPLAY_SCALE = 1.55
const PDF_REVIEW_MAX_FIT_SCALE = 2

export function pdfReviewDisplayScale() {
  return PDF_REVIEW_DISPLAY_SCALE
}

/**
 * Fit-height-first scaling so the full invoice page height (including bottom amount totals)
 * is immediately visible on narrow or short screens without forcing vertical scroll.
 */
export function pdfReviewFitScale(pageWidth: number, pageHeight: number, availableWidth: number, availableHeight: number) {
  if (![pageWidth, pageHeight, availableWidth, availableHeight].every((value) => Number.isFinite(value) && value > 0)) return 1
  return Math.min(PDF_REVIEW_MAX_FIT_SCALE, availableHeight / pageHeight)
}

export function nextPdfReviewPageNumber(pages: Array<{ page: { pageNumber: number } }>, renderedPages: ReadonlySet<number>) {
  return pages.find((page) => !renderedPages.has(page.page.pageNumber))?.page.pageNumber ?? null
}
