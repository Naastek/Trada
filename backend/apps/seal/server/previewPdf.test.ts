import { degrees, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { createRasterPreviewPdfRenderer, isCurrentRasterPreview } from './previewPdf.js'

describe('Seal raster preview PDF', () => {
  it('preserves exact displayed physical sizes for mixed rotations and UserUnit', async () => {
    const source = await PDFDocument.create()
    for (const rotation of [0, 90, 180, 270]) {
      const page = source.addPage([100.1, 200.2])
      page.setMediaBox(15, -20, 100.1, 200.2)
      page.setCropBox(25, 10, 70, 150)
      page.setRotation(degrees(rotation))
      page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
    }
    const bytes = await createRasterPreviewPdfRenderer()(Buffer.from(await source.save()))
    const preview = await PDFDocument.load(bytes)
    expect(await isCurrentRasterPreview(bytes)).toBe(true)
    expect(preview.getPages().map((page) => page.getSize())).toEqual([
      { width: 200.2, height: 400.4 }, { width: 400.4, height: 200.2 },
      { width: 200.2, height: 400.4 }, { width: 400.4, height: 200.2 },
    ])
    expect(preview.getPages().every((page) => page.getRotation().angle === 0)).toBe(true)
    const oldPreview = await PDFDocument.create()
    oldPreview.setSubject('Trada Seal raster preview v2; 200 DPI')
    expect(await isCurrentRasterPreview(Buffer.from(await oldPreview.save()))).toBe(false)
  })

  it('renders at least 200 pixels per inch for readable workbench zoom', async () => {
    const source = await PDFDocument.create()
    source.addPage([72, 72])

    const previewBytes = await createRasterPreviewPdfRenderer()(Buffer.from(await source.save()))
    const preview = await PDFDocument.load(previewBytes)
    const imageWidths = preview.context.enumerateIndirectObjects().flatMap(([, object]) => {
      if (!(object instanceof PDFRawStream)) return []
      if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return []
      const width = Number(object.dict.get(PDFName.of('Width'))?.toString())
      return Number.isFinite(width) ? [width] : []
    })

    expect(imageWidths).toContain(200)
  })

  it.each([1, 2, 75000])('keeps an unusually large PDF with UserUnit=%i within the preview pixel edge limit', async (unit) => {
    const source = await PDFDocument.create()
    source.addPage([10_000, 10_000]).node.set(PDFName.of('UserUnit'), PDFNumber.of(unit))

    const previewBytes = await createRasterPreviewPdfRenderer()(Buffer.from(await source.save()))
    const preview = await PDFDocument.load(previewBytes)
    const imageEdges = preview.context.enumerateIndirectObjects().flatMap(([, object]) => {
      if (!(object instanceof PDFRawStream)) return []
      if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return []
      return [
        Number(object.dict.get(PDFName.of('Width'))?.toString()),
        Number(object.dict.get(PDFName.of('Height'))?.toString()),
      ]
    })

    expect(Math.max(...imageEdges)).toBeLessThanOrEqual(4096)
  })
})
