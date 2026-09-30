import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { createPdfConverter, isImageFile } from './documentConverter.js'
import { isA4WorkingPaper } from './workingPaper.js'

describe('Seal document converter', () => {
  it('normalizes oversized scan PDFs to A4 before preview and stores the original buffer unchanged', async () => {
    const source = await PDFDocument.create()
    source.addPage([2092, 3358])
    const original = Buffer.from(await source.save()), before = Buffer.from(original)
    const result = await createPdfConverter()(original, 'scan.pdf')
    expect(await isA4WorkingPaper(result)).toBe(true)
    expect(original).toEqual(before)
  })
  it.each([
    { fileName: 'scan.png', mimeType: 'image/png', format: 'png' as const },
    { fileName: 'scan.jpg', mimeType: 'image/jpeg', format: 'jpeg' as const },
    { fileName: 'scan.jpeg', mimeType: 'image/jpeg', format: 'jpeg' as const },
  ])('converts $fileName images into a normalized single-page PDF', async ({ fileName, mimeType, format }) => {
    const source = sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 4,
        background: { r: 32, g: 64, b: 96, alpha: 0.5 },
      },
    })
    const imageBytes = format === 'png' ? await source.png().toBuffer() : await source.jpeg().toBuffer()

    const pdfBytes = await createPdfConverter()(imageBytes, fileName, mimeType)
    const pdf = await PDFDocument.load(pdfBytes)

    expect(pdf.getPageCount()).toBe(1)
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(841.89, 1)
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(595.28, 1)
  })

  it('recognizes image MIME types when an attachment has no useful extension', () => {
    expect(isImageFile('feishu-attachment', 'image/jpeg')).toBe(true)
  })

  it('uses a parameterized image MIME type before a misleading PDF fallback filename', async () => {
    const imageBytes = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: '#ffffff' },
    }).jpeg().toBuffer()

    const converted = await createPdfConverter()(imageBytes, '飞书审批附件.pdf', 'image/jpeg; charset=binary')

    expect((await PDFDocument.load(converted)).getPageCount()).toBe(1)
    expect(converted.equals(imageBytes)).toBe(false)
  })

  it('applies JPEG EXIF orientation before selecting the PDF page direction', async () => {
    const portraitPixelsWithLandscapeOrientation = await sharp({
      create: { width: 800, height: 1200, channels: 3, background: '#ffffff' },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer()

    const pdfBytes = await createPdfConverter()(portraitPixelsWithLandscapeOrientation, 'phone-scan.jpg', 'image/jpeg')
    const page = (await PDFDocument.load(pdfBytes)).getPage(0)

    expect(page.getWidth()).toBeGreaterThan(page.getHeight())
  })

  it('bounds the embedded image to an A4 300 DPI pixel budget', async () => {
    const largeImage = await sharp({
      create: { width: 4000, height: 3000, channels: 3, background: '#ffffff' },
    }).png().toBuffer()

    const pdf = await PDFDocument.load(await createPdfConverter()(largeImage, 'large.png', 'image/png'))
    const imageDimensions = pdf.context.enumerateIndirectObjects().flatMap(([, object]) => {
      if (!(object instanceof PDFRawStream)) return []
      if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return []
      return [{
        width: Number(object.dict.get(PDFName.of('Width'))?.toString()),
        height: Number(object.dict.get(PDFName.of('Height'))?.toString()),
      }]
    })

    expect(imageDimensions).toEqual([expect.objectContaining({ width: 3307, height: 2480 })])
  })

  it('rejects a file whose claimed image extension contains another image format', async () => {
    const webpBytes = await sharp({
      create: { width: 16, height: 16, channels: 3, background: '#ffffff' },
    }).webp().toBuffer()

    await expect(createPdfConverter()(webpBytes, 'renamed.jpg', 'image/jpeg')).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('仅支持 PDF、Word 或 PNG/JPEG 图片'),
    })
  })

  it('classifies a corrupt supported image as a deterministic format failure', async () => {
    await expect(createPdfConverter()(Buffer.from('not-an-image'), 'broken.png', 'image/png')).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('无法读取'),
    })
  })

  it('reports missing LibreOffice as a server configuration error', async () => {
    const convert = createPdfConverter('/definitely/missing/soffice')

    await expect(convert(Buffer.from('fake-docx'), 'contract.docx')).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('LibreOffice'),
    })
  })
})
