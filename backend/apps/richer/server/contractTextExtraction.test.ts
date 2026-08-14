import { beforeEach, describe, expect, it, vi } from 'vitest'

const { extractDocumentText } = vi.hoisted(() => ({ extractDocumentText: vi.fn() }))
vi.mock('@trada/document-text', async (importOriginal) => {
  const original = await importOriginal<typeof import('@trada/document-text')>()
  return { ...original, extractDocumentText }
})

import { createContractTextExtractor } from './contractTextExtraction.js'

describe('Richer contract text extraction adapter', () => {
  beforeEach(() => extractDocumentText.mockReset())

  it('accepts complete shared OCR evidence without adding contract business rules to the shared module', async () => {
    extractDocumentText.mockResolvedValue({ text: '采购合同'.repeat(20), method: 'ocr', pagesProcessed: 2, pagesTotal: 2, truncated: false })
    await expect(createContractTextExtractor().extract({ data: Buffer.from('image'), mimeType: 'image/png', fileName: '合同.png' })).resolves.toMatchObject({ method: 'ocr', pagesProcessed: 2 })
    expect(extractDocumentText).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'image/png', maxPages: 8, pdfTextStrategy: undefined }))
  })

  it('requests hybrid text and OCR extraction for PDFs so tables and visual stamps remain available', async () => {
    extractDocumentText.mockResolvedValue({ text: '合同正文\n印章日期 2026-03-25\n含税单价 148.45'.repeat(2), method: 'hybrid', pagesProcessed: 4, pagesTotal: 4, truncated: false })
    const extractor = createContractTextExtractor()

    await expect(extractor.extract({ data: Buffer.from('%PDF-test'), mimeType: 'application/pdf', fileName: '补充协议.pdf' }))
      .resolves.toMatchObject({ method: 'hybrid', pagesProcessed: 4 })
    expect(extractDocumentText).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'application/pdf', pdfTextStrategy: 'hybrid' }))
  })

  it('rejects truncated, unreadable, and excessive extraction before calling DeepSeek', async () => {
    extractDocumentText.mockResolvedValueOnce({ text: '合同'.repeat(100), method: 'ocr', pagesProcessed: 8, pagesTotal: 9, truncated: true })
    await expect(createContractTextExtractor().extract({ data: Buffer.from('pdf'), mimeType: 'application/pdf', fileName: '长合同.pdf' })).rejects.toMatchObject({ status: 422 })

    extractDocumentText.mockResolvedValueOnce({ text: '无法识别', method: 'none', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    await expect(createContractTextExtractor().extract({ data: Buffer.from('image'), mimeType: 'image/jpeg', fileName: '模糊.jpg' })).rejects.toMatchObject({ status: 422 })

    extractDocumentText.mockResolvedValueOnce({ text: '合'.repeat(60_001), method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    await expect(createContractTextExtractor().extract({ data: Buffer.from('pdf'), mimeType: 'application/pdf', fileName: '超长.pdf' })).rejects.toMatchObject({ status: 413 })
  })
})
