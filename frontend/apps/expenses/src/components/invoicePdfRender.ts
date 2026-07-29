const PDF_REVIEW_DISPLAY_SCALE = 1.55
const MAX_CANVAS_DEVICE_RATIO = 2.25
const MAX_CANVAS_LONG_SIDE = 2_600
const MAX_TOTAL_CANVAS_PIXELS = 20_000_000

export function pdfReviewPixelRatio(pages: Array<{ width: number; height: number }>, devicePixelRatio: number) {
  if (pages.length === 0) return 1
  const totalCssPixels = pages.reduce((total, page) => total + page.width * page.height, 0)
  const longestSide = Math.max(...pages.map((page) => Math.max(page.width, page.height)))
  const boundedDeviceRatio = Number.isFinite(devicePixelRatio) ? Math.max(1, devicePixelRatio) : 1
  return Math.min(
    boundedDeviceRatio,
    MAX_CANVAS_DEVICE_RATIO,
    MAX_CANVAS_LONG_SIDE / longestSide,
    Math.sqrt(MAX_TOTAL_CANVAS_PIXELS / totalCssPixels),
  )
}

export function pdfReviewCanvasMetrics(width: number, height: number, pixelRatio: number) {
  const pixelHeight = Math.max(1, Math.floor(height * pixelRatio))
  const pixelWidth = Math.max(1, Math.floor(width * pixelRatio))
  return {
    pixelHeight,
    pixelWidth,
    renderScale: PDF_REVIEW_DISPLAY_SCALE * Math.min(pixelWidth / width, pixelHeight / height),
  }
}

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
