import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { degrees, PDFDocument, PDFName, PDFNumber, rgb } from 'pdf-lib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { normalizeA4WorkingPaper } from './workingPaper.js'
import { renderSealedPdf } from './sealPdf.js'
import type { SealAssetVersion, SealLayer } from '../shared/types.js'

const execFileAsync = promisify(execFile)

describe('A4 paper content and exported stamp measurements', () => {
  it.each(['media', 'crop'] as const)('preserves visible annotation and signature-widget appearances on the %s box', async (coordinateBox) => {
    const dir = await mkdtemp(join(tmpdir(), 'seal-a4-annotations-'))
    try {
      const source = await PDFDocument.create()
      const page = source.addPage([300, 420])
      page.setMediaBox(37, -29, 300, 420)
      page.setCropBox(47, -19, 280, 400)
      page.setRotation(degrees(90))
      page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
      page.drawRectangle({ x: 257, y: 311, width: 40, height: 40, color: rgb(0, 0, 1) })
      const appearance = source.context.register(source.context.flateStream('1 0 0 rg 0 0 50 50 re f', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50], Resources: {},
      }))
      for (const [i, subtype] of ['Stamp', 'Widget'].entries()) {
        const annot = source.context.obj({ Type: 'Annot', Subtype: subtype, Rect: [57 + i * 70, 1, 107 + i * 70, 51], F: i === 0 ? 0 : 4, AP: { N: appearance } })
        page.node.addAnnot(source.context.register(annot))
      }
      const original = Buffer.from(await source.save())
      const { bytes } = await normalizeA4WorkingPaper(original, coordinateBox)
      await writeFile(join(dir, 'original.pdf'), original); await writeFile(join(dir, 'a4.pdf'), bytes)
      await execFileAsync('pdftoppm', [...(coordinateBox === 'crop' ? ['-cropbox'] : []), '-r', '72', '-png', '-singlefile', join(dir, 'original.pdf'), join(dir, 'original')])
      await execFileAsync('pdftoppm', ['-r', '72', '-png', '-singlefile', join(dir, 'a4.pdf'), join(dir, 'a4')])
      const actual = await sharp(join(dir, 'a4.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const expected = await sharp(join(dir, 'original.png')).resize(actual.info.width, actual.info.height, { fit: 'contain', background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const red = (data: Buffer, i: number) => data[i] > 180 && data[i + 1] < 100 && data[i + 2] < 100
      let expectedRed = 0, actualRed = 0, mismatches = 0
      for (let i = 0; i < actual.data.length; i += 3) {
        if (red(expected.data, i)) expectedRed++
        if (red(actual.data, i)) actualRed++
        if (red(actual.data, i) !== red(expected.data, i)) mismatches++
      }
      expect(expectedRed).toBeGreaterThan(1000)
      expect(Math.abs(actualRed - expectedRed) / expectedRed).toBeLessThan(0.04)
      expect(mismatches / expectedRed).toBeLessThan(0.04)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it.each([0, 90, 180, 270])('keeps source orientation and full content for rotation %i, offset and UserUnit', async (rotation) => {
    const dir = await mkdtemp(join(tmpdir(), 'seal-a4-render-'))
    try {
      const source = await PDFDocument.create()
      const page = source.addPage([300, 420])
      page.setMediaBox(37, -29, 300, 420)
      page.setRotation(degrees(rotation))
      page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
      page.drawRectangle({ x: 57, y: -9, width: 40, height: 40, color: rgb(1, 0, 0) })
      page.drawRectangle({ x: 257, y: 311, width: 60, height: 60, color: rgb(0, 0, 1) })
      const original = Buffer.from(await source.save())
      const { bytes } = await normalizeA4WorkingPaper(original)
      await writeFile(join(dir, 'original.pdf'), original)
      await writeFile(join(dir, 'a4.pdf'), bytes)
      await execFileAsync('pdftoppm', ['-r', '72', '-png', '-singlefile', join(dir, 'original.pdf'), join(dir, 'original')])
      await execFileAsync('pdftoppm', ['-r', '72', '-png', '-singlefile', join(dir, 'a4.pdf'), join(dir, 'a4')])
      const actual = await sharp(await readFile(join(dir, 'a4.png'))).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const expected = await sharp(await readFile(join(dir, 'original.png'))).resize(actual.info.width, actual.info.height, { fit: 'contain', background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      let colored = 0, mismatches = 0
      const classify = (data: Buffer, i: number) => data[i + 1] < 128 ? (data[i] > data[i + 2] ? 'red' : 'blue') : 'white'
      for (let i = 0; i < actual.data.length; i += 3) {
        if (classify(expected.data, i) !== 'white') colored++
        if (classify(actual.data, i) !== classify(expected.data, i)) mismatches++
      }
      expect(colored).toBeGreaterThan(1000)
      expect(mismatches / colored).toBeLessThan(0.04)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('exports a 40mm normal stamp and reconstructed consecutive stamp at the same measured size', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'seal-a4-size-'))
    try {
      const source = await PDFDocument.create()
      source.addPage([2092, 3358]); source.addPage([2100, 3400])
      const { bytes } = await normalizeA4WorkingPaper(Buffer.from(await source.save()))
      const imagePath = join(dir, 'stamp.png')
      await writeFile(imagePath, await sharp({ create: { width: 200, height: 200, channels: 3, background: '#ff0000' } }).png().toBuffer())
      const asset = { id: 'v1', imagePath } as SealAssetVersion
      const layers: SealLayer[] = [{ id: 'normal', type: 'stamp', pageIndex: 0, assetVersionId: 'v1', xRatio: 30 / 210,
        yRatio: 50 / 297, widthRatio: 40 / 210, heightRatio: 40 / 297, rotation: 0 }, ...[0, 1].map((pageIndex) => ({
          id: `slice-${pageIndex}`, type: 'stamp' as const, placement: 'consecutive' as const, groupId: 'group', assetVersionId: 'v1', pageIndex,
          xRatio: 190 / 210, yRatio: 100 / 297, widthRatio: 20 / 210, heightRatio: 40 / 297, rotation: 0, clip: { xRatio: pageIndex / 2, widthRatio: 0.5 },
        }))]
      await writeFile(join(dir, 'sealed.pdf'), await renderSealedPdf({ pdfBytes: bytes, layers, assetVersions: [asset], coordinateBox: 'media' }))
      const output = await PDFDocument.load(await readFile(join(dir, 'sealed.pdf')))
      expect(output.getPage(0).getWidth() * 25.4 / 72).toBeCloseTo(210, 8)
      expect(output.getPage(0).getHeight() * 25.4 / 72).toBeCloseTo(297, 8)
      await execFileAsync('pdftoppm', ['-r', '254', '-png', join(dir, 'sealed.pdf'), join(dir, 'page')])
      const raw = await sharp(join(dir, 'page-1.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const measure = (left: number, top: number, width: number, height: number) => {
        let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1
        for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) {
          const i = (y * raw.info.width + x) * 3
          if (raw.data[i] > 200 && raw.data[i + 1] < 50 && raw.data[i + 2] < 50) {
            minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y)
          }
        }
        return { widthMm: (maxX - minX + 1) / 10, heightMm: (maxY - minY + 1) / 10 }
      }
      const normal = measure(250, 450, 500, 500), slice = measure(1850, 950, 250, 500)
      // 254 DPI is 10 pixels/mm: inclusive raster edges can add one pixel
      // per independent image. PDF coordinates above are exact millimetres.
      expect(Math.abs(normal.widthMm - 40)).toBeLessThanOrEqual(0.11)
      expect(Math.abs(normal.heightMm - 40)).toBeLessThanOrEqual(0.11)
      expect(Math.abs(slice.widthMm * 2 - normal.widthMm)).toBeLessThanOrEqual(0.21)
      expect(Math.abs(slice.heightMm - normal.heightMm)).toBeLessThanOrEqual(0.11)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})
