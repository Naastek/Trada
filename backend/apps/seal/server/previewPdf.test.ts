import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { createRasterPreviewPdfRenderer } from './previewPdf.js'

describe('Seal raster preview PDF', () => {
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

  it('keeps an unusually large PDF page within the preview pixel edge limit', async () => {
    const source = await PDFDocument.create()
    source.addPage([10_000, 10_000])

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
