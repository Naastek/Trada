import type { PageSizeMillimeters } from '../layerGeometry'

export const DEFAULT_PREVIEW_ZOOM_PERCENT = 100
export const MIN_PREVIEW_ZOOM_PERCENT = 50
export const MAX_PREVIEW_ZOOM_PERCENT = 200
const PDF_CSS_PIXEL_SCALE = 96 / 72
const PDF_PREVIEW_HORIZONTAL_MARGIN_PX = 16

export interface RenderedPage {
  height: number
  pageIndex: number
  thumbnailUrl: string
  width: number
  sizeMm: PageSizeMillimeters
}

export interface PreviewStageSize {
  height: number
  width: number
}


export function clampRatio(value: number, min = 0, max = 0.98) {
  return Math.max(min, Math.min(max, value))
}

export function clampLayerTopLeftRatio(value: number, sizeRatio: number) {
  return clampRatio(value, 0, Math.max(0, 1 - sizeRatio))
}

export function clampPreviewZoomPercent(value: number) {
  return Math.max(MIN_PREVIEW_ZOOM_PERCENT, Math.min(MAX_PREVIEW_ZOOM_PERCENT, value))
}

export function pageSizesSignature(pageSizes: PageSizeMillimeters[]) {
  return pageSizes.map((size) => `${size.widthMm.toFixed(3)}x${size.heightMm.toFixed(3)}`).join('|')
}

export function previewScaleForZoom(zoomPercent: number, basePageWidth = 0, availableWidth = 0) {
  const zoomRatio = zoomPercent / DEFAULT_PREVIEW_ZOOM_PERCENT
  if (!basePageWidth || !availableWidth) return PDF_CSS_PIXEL_SCALE * zoomRatio

  const maxPageWidth = Math.max(320, availableWidth - PDF_PREVIEW_HORIZONTAL_MARGIN_PX * 2)
  const fittedScale = maxPageWidth / basePageWidth
  const baselineScale = Math.min(PDF_CSS_PIXEL_SCALE, fittedScale)
  return baselineScale * zoomRatio
}
