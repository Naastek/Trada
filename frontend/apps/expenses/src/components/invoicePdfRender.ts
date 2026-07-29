const PDF_REVIEW_DISPLAY_SCALE = 1.55

export function pdfReviewDisplayScale() {
  return PDF_REVIEW_DISPLAY_SCALE
}

export function pdfReviewFitScale(pageWidth: number, pageHeight: number, availableWidth: number, availableHeight: number) {
  if (![pageWidth, pageHeight, availableWidth, availableHeight].every((value) => Number.isFinite(value) && value > 0)) return 1
  return Math.min(1, availableWidth / pageWidth, availableHeight / pageHeight)
}

export function nextPdfReviewPageNumber(pages: Array<{ page: { pageNumber: number } }>, renderedPages: ReadonlySet<number>) {
  return pages.find((page) => !renderedPages.has(page.page.pageNumber))?.page.pageNumber ?? null
}
