import { randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { createContractVisionPreparer } from './contractVision.js'

describe('Richer contract vision input', () => {
  it('passes an uploaded image through without running text extraction', async () => {
    const source = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#ffffff' } }).png().toBuffer()
    const result = await createContractVisionPreparer().prepare({ data: source, mimeType: 'image/png', fileName: '合同.png' })
    expect(result).toMatchObject({ pagesProcessed: 1, pagesTotal: 1, images: [{ mimeType: 'image/jpeg', pageNumber: 1 }] })
    expect(result.images[0]!.base64.length).toBeGreaterThan(100)
  })

  it('renders every bounded PDF page to an image for direct model vision', async () => {
    const document = await PDFDocument.create()
    document.addPage([400, 600])
    document.addPage([600, 400])
    const result = await createContractVisionPreparer().prepare({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', fileName: '合同.pdf' })
    expect(result).toMatchObject({ pagesProcessed: 2, pagesTotal: 2 })
    expect(result.images).toHaveLength(2)
    expect(result.images.every((image) => image.mimeType === 'image/jpeg' && image.base64.length > 100 && image.pageNumber > 0)).toBe(true)
  })

  it('renders contracts up to the 50-page visual boundary', async () => {
    const document = await PDFDocument.create()
    for (let page = 0; page < 50; page += 1) document.addPage([200, 300])
    const result = await createContractVisionPreparer().prepare({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', fileName: '50页合同.pdf' })
    expect(result).toMatchObject({ pagesProcessed: 50, pagesTotal: 50 })
    expect(result.images).toHaveLength(50)
  }, 120_000)

  it('keeps a 50-page scanned contract inside the bounded visual request budget', async () => {
    const source = await sharp(randomBytes(500 * 700 * 3), { raw: { width: 500, height: 700, channels: 3 } })
      .jpeg({ quality: 95 })
      .toBuffer()
    const document = await PDFDocument.create()
    const scan = await document.embedJpg(source)
    for (let page = 0; page < 50; page += 1) {
      document.addPage([500, 700]).drawImage(scan, { x: 0, y: 0, width: 500, height: 700 })
    }

    const result = await createContractVisionPreparer().prepare({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', fileName: '50页扫描合同.pdf' })
    const totalBase64Bytes = result.images.reduce((total, image) => total + image.base64.length, 0)
    const firstPage = await sharp(Buffer.from(result.images[0]!.base64, 'base64')).metadata()

    expect(result).toMatchObject({ pagesProcessed: 50, pagesTotal: 50 })
    expect(result.images).toHaveLength(50)
    expect(firstPage.width).toBeLessThanOrEqual(1000)
    expect(totalBase64Bytes).toBeLessThanOrEqual(Math.ceil(28 * 1024 * 1024 * 4 / 3))
  }, 120_000)

  it('rejects PDFs beyond the 50-page visual boundary', async () => {
    const document = await PDFDocument.create()
    for (let page = 0; page < 51; page += 1) document.addPage()
    await expect(createContractVisionPreparer().prepare({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', fileName: '51页合同.pdf' })).rejects.toMatchObject({
      status: 422,
      message: '合同共 51 页，当前最多识别 50 页，请拆分后重试',
    })
  })
})
