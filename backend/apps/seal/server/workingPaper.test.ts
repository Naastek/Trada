import { degrees, PDFDocument, PDFName, PDFNumber } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { A4_POINTS, isA4WorkingPaper, layersOnA4Paper, normalizeA4WorkingPaper } from './workingPaper.js'
import type { SealLayer } from '../shared/types.js'

describe('A4 working paper physical size', () => {
  it('fits scanner pixel-sized pages to exact A4 and keeps blank pages and orientation', async () => {
    const source = await PDFDocument.create()
    source.addPage([2092, 3358])
    source.addPage([3358, 2092])
    source.addPage([420, 297]).setRotation(degrees(90))
    const result = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
    const pdf = await PDFDocument.load(result.bytes)
    expect(pdf.getPages().map((page) => page.getSize())).toEqual([
      { width: A4_POINTS.width, height: A4_POINTS.height },
      { width: A4_POINTS.height, height: A4_POINTS.width },
      { width: A4_POINTS.width, height: A4_POINTS.height },
    ])
    expect(await isA4WorkingPaper(result.bytes)).toBe(true)
    expect(result.frames[0].sourceWidth * 25.4 / 72).toBeCloseTo(738.011111, 5)
  })

  it('preserves old stamp millimetres rather than shrinking the stamp with the document', async () => {
    const source = await PDFDocument.create()
    source.addPage([2092, 3358])
    const { frames } = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
    const layer: SealLayer = { id: 'normal', type: 'stamp', pageIndex: 0, xRatio: 0.58, yRatio: 0.58,
      widthRatio: 40 * 72 / 25.4 / 2092, heightRatio: 40 * 72 / 25.4 / 3358, rotation: 0 }
    const [mapped] = layersOnA4Paper([layer], frames)
    expect(mapped.widthRatio * 210).toBeCloseTo(40, 10)
    expect(mapped.heightRatio * 297).toBeCloseTo(40, 10)
    expect(mapped.assetVersionId).toBe(layer.assetVersionId)
  })

  it('keeps a consecutive group physically aligned across different source pages', async () => {
    const source = await PDFDocument.create()
    source.addPage([2092, 3358])
    source.addPage([842, 595])
    const { frames } = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
    const layers: SealLayer[] = frames.map((frame, pageIndex) => ({
      id: `slice-${pageIndex}`, type: 'stamp', placement: 'consecutive', groupId: 'group', pageIndex,
      widthRatio: 20 * 72 / 25.4 / frame.sourceWidth, heightRatio: 40 * 72 / 25.4 / frame.sourceHeight,
      xRatio: 1 - 20 * 72 / 25.4 / frame.sourceWidth, yRatio: 100 * 72 / 25.4 / frame.sourceHeight,
      clip: { xRatio: pageIndex / 2, widthRatio: 0.5 }, rotation: 12,
    }))
    const mapped = layersOnA4Paper(layers, frames)
    mapped.forEach((layer, i) => {
      expect(layer.widthRatio * frames[i].width * 25.4 / 72 / layer.clip!.widthRatio).toBeCloseTo(40, 8)
      expect(layer.heightRatio * frames[i].height * 25.4 / 72).toBeCloseTo(40, 8)
      expect(layer.xRatio + layer.widthRatio).toBeCloseTo(1, 10)
    })
    expect(mapped[0].yRatio * frames[0].height).toBeCloseTo(mapped[1].yRatio * frames[1].height, 10)
    expect(mapped[0].clip).toEqual(layers[0].clip)
    expect(() => layersOnA4Paper([layers[0], { ...layers[1], heightRatio: layers[1].heightRatio * 2 }], frames)).toThrow('尺寸不一致')
  })

  it('uses displayed source dimensions including UserUnit, offsets and rotations', async () => {
    const source = await PDFDocument.create()
    const page = source.addPage([300, 420])
    page.setMediaBox(37, -29, 300, 420)
    page.setRotation(degrees(90))
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
    const result = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
    expect(result.frames[0]).toMatchObject({ sourceWidth: 840, sourceHeight: 600, width: A4_POINTS.height, height: A4_POINTS.width })
    expect(await isA4WorkingPaper(result.bytes)).toBe(true)
  })

  it('recovers oversized legacy layers with a consistent fit on A4', async () => {
    const source = await PDFDocument.create()
    source.addPage([2092, 3358]); source.addPage([3358, 2092])
    const { frames } = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
    const layers: SealLayer[] = [{ id: 'large-normal', type: 'stamp', pageIndex: 0, rotation: 45,
      xRatio: 0.1, yRatio: 0.1, widthRatio: 500 * 72 / 25.4 / frames[0].sourceWidth,
      heightRatio: 500 * 72 / 25.4 / frames[0].sourceHeight }, ...frames.map((frame, pageIndex) => ({
      id: `slice-${pageIndex}`, type: 'stamp' as const, placement: 'consecutive' as const, groupId: 'group', pageIndex,
      widthRatio: 250 * 72 / 25.4 / frame.sourceWidth, heightRatio: 500 * 72 / 25.4 / frame.sourceHeight,
      xRatio: 0.6, yRatio: 0.6, clip: { xRatio: pageIndex / 2, widthRatio: 0.5 }, rotation: 0,
    }))]
    const mapped = layersOnA4Paper(layers, frames)
    expect(mapped[0].widthRatio * 210 * Math.SQRT2).toBeCloseTo(210, 8)
    mapped.slice(1).forEach((layer, i) => {
      expect(layer.widthRatio * frames[i].width * 25.4 / 72 / layer.clip!.widthRatio).toBeCloseTo(210, 8)
      expect(layer.heightRatio * frames[i].height * 25.4 / 72).toBeCloseTo(210, 8)
      expect(layer.xRatio + layer.widthRatio).toBeCloseTo(1, 10)
    })
  })
})
