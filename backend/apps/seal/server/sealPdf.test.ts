import { describe, expect, it } from 'vitest'

import {
  createConsecutiveSealGroup,
  millimetersToPdfPoints,
  pagePointsToMillimeters,
  referenceFrame40mm,
  renderSealedPdf,
} from './sealPdf.js'

describe('Seal PDF layer geometry', () => {
  it('rejects a malformed stored clip before producing archive bytes', async () => {
    await expect(renderSealedPdf({ pdfBytes: Buffer.from('unused'), assetVersions: [], layers: [{
      id: 'legacy-bad-clip', type: 'stamp', pageIndex: 0, xRatio: 0.9, yRatio: 0.3,
      widthRatio: 0.1, heightRatio: 0.2, rotation: 0, clip: { xRatio: 0, widthRatio: 0 },
    }] })).rejects.toMatchObject({ status: 400, message: '图层裁切范围无效' })
  })

  it('converts the 40mm reference standard to PDF points', () => {
    expect(millimetersToPdfPoints(40)).toBeCloseTo(113.39, 2)
    expect(pagePointsToMillimeters(113.3858267717)).toBeCloseTo(40, 2)
    expect(referenceFrame40mm()).toEqual({
      heightMm: 40,
      heightPoints: expect.closeTo(113.39, 2),
      widthMm: 40,
      widthPoints: expect.closeTo(113.39, 2),
    })
  })

  it('splits a consecutive seal into one right-edge segment per page', () => {
    const group = createConsecutiveSealGroup({
      assetId: 'asset-stamp',
      assetVersionId: 'asset-version-stamp',
      assetName: '合同专用章',
      pageCount: 4,
      yRatio: 0.42,
    })

    expect(group.kind).toBe('consecutive')
    expect(group.layers).toHaveLength(4)
    expect(group.layers.map((layer) => layer.pageIndex)).toEqual([0, 1, 2, 3])
    expect(group.layers.map((layer) => layer.clip)).toEqual([
      { xRatio: 0, widthRatio: 0.25 },
      { xRatio: 0.25, widthRatio: 0.25 },
      { xRatio: 0.5, widthRatio: 0.25 },
      { xRatio: 0.75, widthRatio: 0.25 },
    ])
    expect(group.layers.every((layer) => layer.xRatio > 0.93)).toBe(true)
    expect(group.layers.every((layer) => layer.yRatio === 0.42)).toBe(true)
  })
})
