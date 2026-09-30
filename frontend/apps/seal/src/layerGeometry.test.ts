import { describe, expect, it } from 'vitest'

import {
  createConsecutiveSealLayers,
  createNormalStampLayer,
  fortyMillimeterReferenceRatio,
  layerWidthMillimeters,
  groupLayerScaleLimits,
  cornerLayerScaleLimits,
  resizeLayerAtCorner,
  resizeLayerWithinPage,
  resizeLayerDimensions,
  resizeLayerFromCorner,
  synchronizeConsecutiveSealLayers,
} from './layerGeometry'

describe('Seal layer geometry', () => {
  const a4 = { widthMm: 210, heightMm: 297 }
  const normal = () => createNormalStampLayer({ assetId: 'stamp', assetVersionId: 'v1', assetName: 'stamp', pageIndex: 0, pageSize: a4 })

  it.each(['nw', 'ne', 'sw', 'se'] as const)('scales from the %s corner while keeping the opposite corner anchored', (corner) => {
    const layer = { ...normal(), xRatio: 0.3, yRatio: 0.3 }
    const sx = corner.endsWith('w') ? -1 : 1
    const sy = corner.startsWith('n') ? -1 : 1
    const resized = resizeLayerFromCorner({ layer, pageSize: a4, corner, deltaXRatio: sx * 20 / 210, deltaYRatio: sy * 20 / 297 })
    expect(resized.widthRatio * 210).toBeCloseTo(60, 5)
    expect(resized.heightRatio * 297).toBeCloseTo(60, 5)
    expect(resized.xRatio + (sx < 0 ? resized.widthRatio : 0)).toBeCloseTo(layer.xRatio + (sx < 0 ? layer.widthRatio : 0), 5)
    expect(resized.yRatio + (sy < 0 ? resized.heightRatio : 0)).toBeCloseTo(layer.yRatio + (sy < 0 ? layer.heightRatio : 0), 5)
  })

  it('resizes a rotated rectangular layer along its rotated diagonal without changing its physical shape', () => {
    const layer = { ...normal(), xRatio: 0.3, yRatio: 0.3, heightRatio: 20 / 297, rotation: 90 }
    const resized = resizeLayerFromCorner({ layer, pageSize: a4, corner: 'se', deltaXRatio: -10 / 210, deltaYRatio: 20 / 297 })
    expect(resized.widthRatio * 210).toBeCloseTo(60, 5)
    expect(resized.heightRatio * 297).toBeCloseTo(30, 5)
    const oldAnchorX = layer.xRatio * 210 + 20 + 10
    const oldAnchorY = layer.yRatio * 297 + 10 - 20
    expect(resized.xRatio * 210 + 30 + 15).toBeCloseTo(oldAnchorX, 5)
    expect(resized.yRatio * 297 + 15 - 30).toBeCloseTo(oldAnchorY, 5)
  })

  it('keeps the aspect ratio when a dimension reaches a scaling limit', () => {
    const layer = { ...normal(), widthRatio: 0.7, heightRatio: 0.35 }
    const resized = resizeLayerDimensions(layer, 2)
    expect(resized.widthRatio).toBeCloseTo(0.72, 6)
    expect(resized.widthRatio / resized.heightRatio).toBeCloseTo(2, 6)
    const smallest = resizeLayerDimensions(layer, 0.001)
    expect(smallest.heightRatio).toBeCloseTo(0.012, 6)
    expect(smallest.widthRatio / smallest.heightRatio).toBeCloseTo(2, 6)
  })

  it('does not inflate a thin consecutive slice when resizing a forty-page seal', () => {
    const layer = { ...normal(), placement: 'consecutive' as const, widthRatio: 40 / 210 / 40, clip: { xRatio: 0, widthRatio: 1 / 40 } }
    const resized = resizeLayerDimensions(layer, 1.08)
    expect(resized.widthRatio * 210 * 40).toBeCloseTo(43.2, 5)
    expect(resized.heightRatio * 297).toBeCloseTo(43.2, 5)
  })

  it('resizes a default stamp on the oversized scanned PDF without changing its position or page', () => {
    const pageSize = { widthMm: 2092 / 72 * 25.4, heightMm: 3358 / 72 * 25.4 }
    const layer = createNormalStampLayer({ assetId: 'stamp', assetVersionId: 'v1', assetName: 'stamp', pageIndex: 7, pageSize })
    const resized = resizeLayerFromCorner({ layer, pageSize, corner: 'se', deltaXRatio: 80 / pageSize.widthMm, deltaYRatio: 80 / pageSize.heightMm })
    expect(resized.widthRatio * pageSize.widthMm).toBeCloseTo(120, 5)
    expect(resized.heightRatio * pageSize.heightMm).toBeCloseTo(120, 5)
    expect(resized.xRatio).toBeCloseTo(layer.xRatio, 5)
    expect(resized.yRatio).toBeCloseTo(layer.yRatio, 5)
    expect(layer.pageIndex).toBe(7)
  })

  it.each([0, 45, 90, -45])('allows toolbar enlargement at the bottom-right edge at %s degrees', (rotation) => {
    const layer = { ...normal(), xRatio: 1 - 40 / 210, yRatio: 1 - 40 / 297, rotation }
    const resized = resizeLayerWithinPage(layer, a4, 2)
    const width = resized.widthRatio * 210
    const height = resized.heightRatio * 297
    const radians = rotation * Math.PI / 180
    const halfWidth = (Math.abs(Math.cos(radians)) * width + Math.abs(Math.sin(radians)) * height) / 2
    const halfHeight = (Math.abs(Math.sin(radians)) * width + Math.abs(Math.cos(radians)) * height) / 2
    expect(width).toBeCloseTo(80, 6)
    expect(height).toBeCloseTo(80, 6)
    expect(resized.xRatio * 210 + width / 2 + halfWidth).toBeLessThanOrEqual(210 + 1e-8)
    expect(resized.yRatio * 297 + height / 2 + halfHeight).toBeLessThanOrEqual(297 + 1e-8)
  })

  it('allows a 140mm toolbar width on the oversized source page even when the stamp touches the bottom', () => {
    const pageSize = { widthMm: 2092 / 72 * 25.4, heightMm: 3358 / 72 * 25.4 }
    const layer = { ...createNormalStampLayer({ assetId: 'stamp', assetVersionId: 'v1', assetName: 'stamp', pageIndex: 7, pageSize }), yRatio: 1 - 40 / pageSize.heightMm }
    expect(resizeLayerAtCorner(layer, pageSize, 'se', 1.08).heightRatio).toBeCloseTo(layer.heightRatio, 6)
    const resized = resizeLayerWithinPage(layer, pageSize, 3.5)
    expect(resized.widthRatio * pageSize.widthMm).toBeCloseTo(140, 6)
    expect(resized.heightRatio * pageSize.heightMm).toBeCloseTo(140, 6)
    expect(resized.yRatio + resized.heightRatio).toBeCloseTo(1, 6)
  })

  it('bounds an extreme rotated toolbar resize by the rotated outline', () => {
    const layer = { ...normal(), xRatio: 0, yRatio: 0, rotation: 45 }
    const resized = resizeLayerWithinPage(layer, a4, 100)
    const width = resized.widthRatio * 210
    const height = resized.heightRatio * 297
    const halfWidth = (width + height) / Math.sqrt(2) / 2
    expect(resized.xRatio * 210 + width / 2 - halfWidth).toBeGreaterThanOrEqual(-1e-8)
    expect(resized.xRatio * 210 + width / 2 + halfWidth).toBeLessThanOrEqual(210 + 1e-8)
  })

  it('stops at the page edge without moving the fixed corner', () => {
    const layer = { ...normal(), xRatio: 0.7, yRatio: 0.3 }
    const resized = resizeLayerFromCorner({ layer, pageSize: a4, corner: 'se', deltaXRatio: 100 / 210, deltaYRatio: 100 / 297 })
    expect(resized.xRatio).toBeCloseTo(0.7, 6)
    expect(resized.yRatio).toBeCloseTo(0.3, 6)
    expect(resized.widthRatio * 210).toBeCloseTo(63, 6)
  })

  it('contains a rotated stamp outline when resizing towards the page edge', () => {
    const layer = { ...normal(), xRatio: 0.08, yRatio: 0.3, rotation: 45 }
    const resized = resizeLayerFromCorner({ layer, pageSize: a4, corner: 'se', deltaXRatio: 0, deltaYRatio: 100 / 297 })
    const width = resized.widthRatio * 210
    const height = resized.heightRatio * 297
    const halfExtent = (width + height) / Math.sqrt(2) / 2
    expect(resized.xRatio * 210 + width / 2 - halfExtent).toBeGreaterThanOrEqual(-1e-8)
    expect(resized.xRatio * 210 + width / 2 + halfExtent).toBeLessThanOrEqual(210 + 1e-8)
    expect(resized.xRatio * 210 + width / 2).toBeCloseTo(layer.xRatio * 210 + 20, 6)
    expect(resized.yRatio * 297 + height / 2 - height / Math.sqrt(2)).toBeCloseTo(layer.yRatio * 297 + 20 - 40 / Math.sqrt(2), 6)
  })

  it('keeps a previously out-of-page fixed corner unchanged', () => {
    const layer = { ...normal(), xRatio: 0.02, yRatio: 0.3, rotation: -45 }
    expect(cornerLayerScaleLimits(layer, a4, 'se')).toEqual({ min: 0, max: 0 })
    expect(resizeLayerAtCorner(layer, a4, 'se', 2)).toEqual({
      xRatio: layer.xRatio, yRatio: layer.yRatio, widthRatio: layer.widthRatio, heightRatio: layer.heightRatio,
    })
  })

  it('limits a consecutive group using every page size', () => {
    const pageSizes = [{ widthMm: 738, heightMm: 1185 }, a4]
    const layers = createConsecutiveSealLayers({ assetId: 'stamp', assetVersionId: 'v1', assetName: 'stamp', pageCount: 2, pageSizes, yRatio: 0.1 })
    const limits = groupLayerScaleLimits(layers)
    const dimensions = resizeLayerDimensions(layers[0], 10, limits)
    const linked = synchronizeConsecutiveSealLayers({ layers, pageSizes, sourceLayer: layers[0], patch: dimensions })
    expect(dimensions.widthRatio * 738 * 2).toBeCloseTo(151.2, 5)
    linked.forEach((layer) => expect(layer.heightRatio).toBeLessThanOrEqual(0.72))
  })

  it('calculates the 40mm reference ratio for an A4 page', () => {
    expect(fortyMillimeterReferenceRatio({ widthMm: 210, heightMm: 297 })).toEqual({
      heightRatio: expect.closeTo(40 / 297, 4),
      widthRatio: expect.closeTo(40 / 210, 4),
    })
  })

  it('creates a normal stamp layer at 40mm width by default', () => {
    const layer = createNormalStampLayer({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      defaultRotation: 23,
      pageIndex: 1,
      pageSize: { widthMm: 210, heightMm: 297 },
    })

    expect(layer.type).toBe('stamp')
    expect(layer.placement).toBe('normal')
    expect(layerWidthMillimeters(layer, { widthMm: 210, heightMm: 297 })).toBeCloseTo(40, 1)
    expect(layer.rotation).toBe(23)
  })

  it('creates right-edge consecutive seal segments using the same y position', () => {
    const layers = createConsecutiveSealLayers({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      defaultRotation: -12,
      pageCount: 3,
      pageSize: { widthMm: 210, heightMm: 297 },
      yRatio: 0.36,
    })

    expect(layers).toHaveLength(3)
    expect(layers.map((layer) => layer.pageIndex)).toEqual([0, 1, 2])
    expect(layers.every((layer) => layer.xRatio > 0.93)).toBe(true)
    expect(layers.every((layer) => layer.yRatio === 0.36)).toBe(true)
    expect(layers.every((layer) => layer.rotation === -12)).toBe(true)
    expect(layers[0].widthRatio * 3 * 210).toBeCloseTo(40, 1)
    expect(layers[0].heightRatio * 297).toBeCloseTo(40, 1)
    expect(layers.map((layer) => layer.clip)).toEqual([
      { xRatio: 0, widthRatio: expect.closeTo(1 / 3, 5) },
      { xRatio: expect.closeTo(1 / 3, 5), widthRatio: expect.closeTo(1 / 3, 5) },
      { xRatio: expect.closeTo(2 / 3, 5), widthRatio: expect.closeTo(1 / 3, 5) },
    ])
  })

  it('keeps every consecutive slice at the same physical size on mixed page dimensions', () => {
    const pageSizes = [
      { widthMm: 210, heightMm: 297 },
      { widthMm: 297, heightMm: 210 },
    ]
    const layers = createConsecutiveSealLayers({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      pageCount: 2,
      pageSizes,
      yRatio: 0.38,
    })

    expect(layers[0].widthRatio * pageSizes[0].widthMm).toBeCloseTo(20, 4)
    expect(layers[1].widthRatio * pageSizes[1].widthMm).toBeCloseTo(20, 4)
    expect(layers[0].heightRatio * pageSizes[0].heightMm).toBeCloseTo(40, 4)
    expect(layers[1].heightRatio * pageSizes[1].heightMm).toBeCloseTo(40, 4)
    expect(layers.map((layer) => layer.xRatio + layer.widthRatio)).toEqual([
      expect.closeTo(1, 6),
      expect.closeTo(1, 6),
    ])
  })

  it('preserves the complete-seal lower bound and aligned top position for forty mixed-size pages', () => {
    const pageSizes = Array.from({ length: 40 }, (_, index) => (
      index % 2 === 0 ? { widthMm: 210, heightMm: 297 } : { widthMm: 297, heightMm: 210 }
    ))
    const layers = createConsecutiveSealLayers({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      pageCount: 40,
      pageSizes,
      yRatio: 0.9,
    })

    // The old implementation calculated the complete seal first, then divided
    // it into 40 pieces. Do not apply the normal-layer minimum to each piece.
    expect(layers[0].widthRatio).toBeCloseTo((40 / 210) / 40, 8)
    expect(layers[0].widthRatio * pageSizes[0].widthMm * 40).toBeCloseTo(40, 6)
    expect(layers[1].widthRatio * pageSizes[1].widthMm * 40).toBeCloseTo(40, 6)
    // The short landscape page limits the shared top edge to 98% minus 40mm.
    expect(layers[0].yRatio * pageSizes[0].heightMm).toBeCloseTo(210 * 0.98 - 40, 6)
    expect(layers[1].yRatio * pageSizes[1].heightMm).toBeCloseTo(210 * 0.98 - 40, 6)
  })

  it('keeps linked resize and vertical move physical across mixed page dimensions', () => {
    const pageSizes = [
      { widthMm: 210, heightMm: 297 },
      { widthMm: 297, heightMm: 210 },
    ]
    const layers = createConsecutiveSealLayers({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      pageCount: 2,
      pageSizes,
      yRatio: 0.38,
    })
    const source = layers[1]
    const updated = synchronizeConsecutiveSealLayers({
      layers,
      pageSizes,
      patch: {
        heightRatio: source.heightRatio * 1.25,
        widthRatio: source.widthRatio * 1.25,
        yRatio: 0.5,
      },
      sourceLayer: source,
    })

    expect(updated[0].widthRatio * pageSizes[0].widthMm).toBeCloseTo(25, 4)
    expect(updated[1].widthRatio * pageSizes[1].widthMm).toBeCloseTo(25, 4)
    expect(updated[0].heightRatio * pageSizes[0].heightMm).toBeCloseTo(50, 4)
    expect(updated[1].heightRatio * pageSizes[1].heightMm).toBeCloseTo(50, 4)
    expect(updated[0].yRatio * pageSizes[0].heightMm).toBeCloseTo(105, 4)
    expect(updated[1].yRatio * pageSizes[1].heightMm).toBeCloseTo(105, 4)
    expect(updated.map((layer) => layer.xRatio + layer.widthRatio)).toEqual([
      expect.closeTo(1, 6),
      expect.closeTo(1, 6),
    ])
  })
})
