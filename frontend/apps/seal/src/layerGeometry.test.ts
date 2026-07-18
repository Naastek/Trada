import { describe, expect, it } from 'vitest'

import {
  createConsecutiveSealLayers,
  createNormalStampLayer,
  fortyMillimeterReferenceRatio,
  layerWidthMillimeters,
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
})
