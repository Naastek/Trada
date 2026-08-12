import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'

import { extractDocumentText, hasUsableDocumentText, normalizeDocumentText } from './index.js'

describe('shared document text module', () => {
  it('normalizes OCR-separated Chinese text and rejects sparse text', () => {
    expect(normalizeDocumentText('采 购 合 同\n编号 PO-1')).toBe('采购合同\n编号 PO-1')
    expect(hasUsableDocumentText('采购合同 PO-1')).toBe(false)
    expect(hasUsableDocumentText('采购合同'.repeat(12))).toBe(true)
  })

  it('keeps its interface independent from Expenses and Richer business rules', async () => {
    const source = await import('./index.js')
    expect(source).toEqual(expect.objectContaining({ extractDocumentText: expect.any(Function), recognizeChinesePage: expect.any(Function) }))
    expect(vi.isMockFunction(source.extractDocumentText)).toBe(false)
  })

  it('reads a text PDF directly before considering OCR', async () => {
    const document = await PDFDocument.create()
    const page = document.addPage([600, 800])
    const font = await document.embedFont(StandardFonts.Helvetica)
    page.drawText('PURCHASE CONTRACT COMMERCIAL TERMS '.repeat(4), { x: 30, y: 740, size: 10, font, maxWidth: 540, lineHeight: 14 })
    const extraction = await extractDocumentText({ data: Buffer.from(await document.save()), mimeType: 'application/pdf' })
    expect(extraction).toMatchObject({ method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(extraction.text).toContain('PURCHASE CONTRACT')
  })

  it('rejects an over-page PDF before parsing text or starting OCR', async () => {
    const document = await PDFDocument.create()
    document.addPage()
    document.addPage()
    document.addPage()
    await expect(extractDocumentText({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', maxPages: 2 }))
      .rejects.toMatchObject({ code: 'limit_exceeded', message: expect.stringContaining('3 页') })
  })

  it('rejects embedded PDF text above the caller character limit', async () => {
    const document = await PDFDocument.create()
    const page = document.addPage([600, 800])
    const font = await document.embedFont(StandardFonts.Helvetica)
    page.drawText('PURCHASE CONTRACT COMMERCIAL TERMS '.repeat(4), { x: 30, y: 740, size: 10, font })
    await expect(extractDocumentText({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', maxCharacters: 20 }))
      .rejects.toMatchObject({ code: 'limit_exceeded', message: expect.stringContaining('文字') })
  })
})
