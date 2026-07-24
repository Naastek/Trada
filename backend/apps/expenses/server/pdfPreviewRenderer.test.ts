import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import sharp from 'sharp'
import { renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'

describe('PDF preview renderer', () => {
  it('renders a PDF buffer into a bounded PNG without invoking a shell', async () => {
    const document = await PDFDocument.create()
    const page = document.addPage([300, 200])
    page.drawText('Railway ticket 261.00', {
      x: 20,
      y: 100,
      font: await document.embedFont(StandardFonts.Helvetica),
    })

    const preview = await renderPdfPageWithPoppler(Buffer.from(await document.save()))

    expect(preview.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(preview.length).toBeGreaterThan(100)
    expect(preview.length).toBeLessThan(20 * 1024 * 1024)
    const metadata = await sharp(preview).metadata()
    expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBe(2_400)
  })
})
