import { describe, expect, it } from 'vitest'

import {
  createConsecutiveSealLayers,
  createNormalStampLayer,
  fortyMillimeterReferenceRatio,
  layerWidthMillimeters,
  synchronizeConsecutiveSealLayers,
} from './layerGeometry'

describe('Seal layer geometry', () => {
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
