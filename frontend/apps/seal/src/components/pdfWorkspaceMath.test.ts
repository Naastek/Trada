import { describe, expect, it } from 'vitest'
import { clampRatio, clampLayerTopLeftRatio, clampPreviewZoomPercent, pageSizesSignature, previewScaleForZoom } from './pdfWorkspaceMath'

describe('PDF workspace preview geometry', () => {
  it('keeps a layer inside the PDF page even when its size exceeds the page', () => {
    expect(clampRatio(-0.1)).toBe(0)
    expect(clampRatio(1)).toBe(0.98)
    expect(clampLayerTopLeftRatio(0.9, 0.25)).toBe(0.75)
    expect(clampLayerTopLeftRatio(-0.2, 0.25)).toBe(0)
    expect(clampLayerTopLeftRatio(0.5, 1.2)).toBe(0)
  })

  it('uses the same zoom bounds and fitted width for preview rendering', () => {
    expect(clampPreviewZoomPercent(25)).toBe(50)
    expect(clampPreviewZoomPercent(250)).toBe(200)
    expect(previewScaleForZoom(100)).toBeCloseTo(96 / 72)
    expect(previewScaleForZoom(200, 600, 500)).toBeCloseTo(2 * (468 / 600))
    expect(previewScaleForZoom(100, 600, 100)).toBeCloseTo(320 / 600)
  })

  it('compares page dimensions at the original three-decimal millimeter precision', () => {
    expect(pageSizesSignature([])).toBe('')
    expect(pageSizesSignature([{ widthMm: 297, heightMm: 210 }, { widthMm: 210, heightMm: 297 }, { widthMm: 297, heightMm: 210 }])).toBe('297.000x210.000|210.000x297.000|297.000x210.000')
    expect(pageSizesSignature([{ widthMm: 210.0004, heightMm: 297 }])).toBe('210.000x297.000')
    expect(pageSizesSignature([{ widthMm: 210.0006, heightMm: 297 }])).toBe('210.001x297.000')
  })
})
