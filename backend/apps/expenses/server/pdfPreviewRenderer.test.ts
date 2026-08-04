import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import sharp from 'sharp'
import { renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'

describe('PDF preview renderer', () => {
  it('renders the requested PDF page into a bounded PNG without invoking a shell', async () => {
    const document = await PDFDocument.create()
    const firstPage = document.addPage([300, 200])
    firstPage.drawText('Railway ticket 261.00', {
      x: 20,
      y: 100,
      font: await document.embedFont(StandardFonts.Helvetica),
    })
    document.addPage([200, 300])
    const source = Buffer.from(await document.save())

    const firstPreview = await renderPdfPageWithPoppler(source, 1)
    const secondPreview = await renderPdfPageWithPoppler(source, 2)

    expect(firstPreview.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(secondPreview.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(firstPreview.length).toBeGreaterThan(100)
    expect(secondPreview.length).toBeGreaterThan(100)
    expect(firstPreview.length).toBeLessThan(20 * 1024 * 1024)
    expect(secondPreview.length).toBeLessThan(20 * 1024 * 1024)
    const firstMetadata = await sharp(firstPreview).metadata()
    const secondMetadata = await sharp(secondPreview).metadata()
    expect([firstMetadata.width, firstMetadata.height]).toEqual([2_400, 1_600])
    expect([secondMetadata.width, secondMetadata.height]).toEqual([1_600, 2_400])
  })

  it('renders the visible CropBox when it is smaller than the MediaBox', async () => {
    const document = await PDFDocument.create()
    const page = document.addPage([300, 600])
    page.setCropBox(0, 300, 300, 300)
    page.drawText('Visible invoice area', {
      x: 20,
      y: 450,
      font: await document.embedFont(StandardFonts.Helvetica),
    })

    const preview = await renderPdfPageWithPoppler(Buffer.from(await document.save()))
    const metadata = await sharp(preview).metadata()

    expect([metadata.width, metadata.height]).toEqual([2_400, 2_400])
  })
})
