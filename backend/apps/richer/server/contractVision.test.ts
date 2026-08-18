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

  it('rejects PDFs beyond the visual page boundary', async () => {
    const document = await PDFDocument.create()
    for (let page = 0; page < 9; page += 1) document.addPage()
    await expect(createContractVisionPreparer().prepare({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', fileName: '长合同.pdf' })).rejects.toMatchObject({ status: 422 })
  })
})
