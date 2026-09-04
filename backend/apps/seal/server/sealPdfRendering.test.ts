import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { degrees, PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { SealAssetVersion, SealLayer } from '../shared/types.js'
import { renderSealedPdf } from './sealPdf.js'

const execFileAsync = promisify(execFile)

describe('Seal exported PDF matches the displayed layer', () => {
  let directory = ''
  let asset: SealAssetVersion

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'seal-geometry-'))
    const imagePath = join(directory, 'stamp.png')
    // An asymmetric image makes direction errors visible as well as size/position errors.
    await writeFile(imagePath, await sharp(Buffer.from('<svg width="100" height="100"><rect width="100" height="100" fill="red"/><rect width="30" height="30" fill="blue"/></svg>')).png().toBuffer())
    asset = { id: 'v1', assetId: 'stamp', kind: 'stamp', name: 'Synthetic stamp', folderId: '', ownerAuthUserId: '', imagePath, imageHash: '', widthPx: 100, heightPx: 100, defaultRotation: 0, canRestoreCrop: false, enabled: true, createdAt: '' }
  })

  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  async function assertRendering(pageRotation: number, layerRotation = 0, consecutive = false, offset = false, cropped = false, rectangular = false, coordinateBox: 'crop' | 'media' = 'crop', date = false) {
    const source = await PDFDocument.create()
    const page = source.addPage([300, 420])
    if (offset) page.setMediaBox(37, -29, 300, 420)
    if (cropped) page.setCropBox(20, 40, 260, 320)
    if (rectangular) {
      await writeFile(asset.imagePath, await sharp(Buffer.from('<svg width="200" height="100"><rect width="200" height="100" fill="red"/><rect width="60" height="30" fill="blue"/></svg>')).png().toBuffer())
    }
    page.setRotation(degrees(pageRotation))
    const landscape = pageRotation % 180 !== 0
    const frameWidth = cropped && coordinateBox === 'crop' ? 260 : 300
    const frameHeight = cropped && coordinateBox === 'crop' ? 320 : 420
    const width = landscape ? frameHeight : frameWidth
    const height = landscape ? frameWidth : frameHeight
    const x = 100, y = 120, boxWidth = consecutive ? 50 : 100, boxHeight = 100
    const layer: SealLayer = {
      id: 'layer', type: date ? 'date' : rectangular ? 'signature' : 'stamp', assetId: asset.assetId, assetVersionId: asset.id, text: '09',
      pageIndex: 0, xRatio: x / width, yRatio: y / height,
      widthRatio: boxWidth / width, heightRatio: boxHeight / height, rotation: layerRotation,
      ...(consecutive ? { placement: 'consecutive', clip: { xRatio: 0.5, widthRatio: 0.5 } } : {}),
    }
    const output = await renderSealedPdf({ pdfBytes: Buffer.from(await source.save()), layers: [layer], assetVersions: [asset], coordinateBox })
    const outputPath = join(directory, 'sealed.pdf')
    await writeFile(outputPath, output)
    await execFileAsync('pdftoppm', ['-cropbox', '-r', '144', '-png', '-singlefile', outputPath, join(directory, 'actual')])
    const svg = `<svg width="${width * 2}" height="${height * 2}" viewBox="0 0 ${width} ${height}">
      <rect width="100%" height="100%" fill="white"/>
      <defs><clipPath id="slice"><rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}"/></clipPath></defs>
      <g ${consecutive ? 'clip-path="url(#slice)"' : ''}>
        <g transform="translate(${consecutive ? x - 50 : x},${y}) rotate(${layerRotation},50,50)">
          ${date ? '<text x="0" y="76" font-size="55" font-family="Helvetica, Arial, sans-serif" fill="#1f211f">09</text>' : `<g transform="translate(0,${rectangular ? 25 : 0})"><rect width="100" height="${rectangular ? 50 : 100}" fill="red"/><rect width="30" height="${rectangular ? 15 : 30}" fill="blue"/></g>`}
        </g>
      </g></svg>`
    const actual = await sharp(await readFile(join(directory, 'actual.png'))).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let expectedImage = sharp(Buffer.from(svg))
    if (cropped && coordinateBox === 'media') {
      // Independently specified visible crop positions after each page rotation.
      const [left, top] = ({ 0: [20, 60], 90: [40, 20], 180: [20, 40], 270: [60, 20] })[pageRotation as 0 | 90 | 180 | 270]
      expectedImage = expectedImage.extract({ left: left * 2, top: top * 2, width: (landscape ? 320 : 260) * 2, height: (landscape ? 260 : 320) * 2 })
    }
    const expected = await expectedImage.removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect([actual.info.width, actual.info.height]).toEqual([expected.info.width, expected.info.height])
    let different = 0, colored = 0
    for (let i = 0; i < actual.data.length; i += 3) {
      const a = actual.data[i + 1] < 128 ? (actual.data[i] > actual.data[i + 2] ? 'red' : 'blue') : 'white'
      const e = expected.data[i + 1] < 128 ? (expected.data[i] > expected.data[i + 2] ? 'red' : 'blue') : 'white'
      if (a !== 'white' || e !== 'white') colored++
      if (a !== e) different++
    }
    expect(colored).toBeGreaterThan(100)
    // Font rasterizers differ in edge antialiasing, while wrong baselines/pivots
    // move most glyph pixels. Image cases have a stricter edge-only tolerance.
    expect(different / colored, 'exported pixels must match the independent SVG/CSS preview').toBeLessThan(date ? 0.15 : 0.025)
  }

  it.each([0, 90, 180, 270])('keeps position, square proportions and orientation on a %i degree page', async (rotation) => {
    await assertRendering(rotation)
  })
  it.each([0, 90, 180, 270])('rotates the stamp clockwise about its center on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 30)
  })
  it.each([0, 90, 180, 270])('accounts for a nonzero MediaBox origin on a %i degree page', async (rotation) => {
    await assertRendering(rotation, -25, false, true)
  })
  it.each([0, 90, 180, 270])('rotates the whole consecutive stamp before clipping on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 35, true)
  })
  it.each([0, 90, 180, 270])('matches raw PDF.js CropBox coordinates on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 30, false, false, true)
  })
  it.each([0, 90, 180, 270])('preserves saved Feishu MediaBox coordinates despite a smaller CropBox on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 30, false, false, true, false, 'media')
  })
  it.each([0, 90, 180, 270])('contains a rectangular signature instead of stretching it on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 30, false, false, false, true)
  })
  it.each([0, 90, 180, 270])('keeps date baseline and clockwise center rotation on a %i degree page', async (rotation) => {
    await assertRendering(rotation, 30, false, false, false, false, 'crop', true)
  })
})
