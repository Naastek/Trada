import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'

import { extractDocumentEvidence, extractDocumentText, hasUsableDocumentText, normalizeDocumentText, recognizeDocumentRegion } from './index.js'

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

  it('returns an unmodified page raster and native text regions in that raster coordinate system', async () => {
    const document = await PDFDocument.create()
    const page = document.addPage([600, 800])
    const font = await document.embedFont(StandardFonts.Helvetica)
    page.drawText('PURCHASE CONTRACT COMMERCIAL TERMS '.repeat(4), { x: 30, y: 740, size: 10, font, maxWidth: 540, lineHeight: 14 })

    const extraction = await extractDocumentEvidence({ data: Buffer.from(await document.save()), mimeType: 'application/pdf' })
    const evidence = extraction.pages[0]!
    const region = evidence.regions.find((candidate) => candidate.text.includes('PURCHASE CONTRACT'))

    expect(extraction).toMatchObject({ method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(evidence.image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(evidence.width).toBeGreaterThan(2_000)
    expect(evidence.height).toBeGreaterThan(2_500)
    expect(region).toEqual(expect.objectContaining({ x: expect.closeTo(evidence.width * 0.05, 2), y: expect.any(Number), width: expect.any(Number), height: expect.any(Number), confidence: 1 }))
    expect(region!.y).toBeGreaterThanOrEqual(0)
    expect(region!.y + region!.height).toBeLessThanOrEqual(evidence.height)
  })

  it('checks the evidence page limit before rendering or starting OCR', async () => {
    const document = await PDFDocument.create()
    document.addPage()
    document.addPage()
    await expect(extractDocumentEvidence({ data: Buffer.from(await document.save()), mimeType: 'application/pdf', maxPages: 1 }))
      .rejects.toMatchObject({ code: 'limit_exceeded', message: expect.stringContaining('2 页') })
  })

  it('rejects a caller-selected OCR rectangle outside the original image', async () => {
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL0PwAAAABJRU5ErkJggg==', 'base64')
    await expect(recognizeDocumentRegion(image, { region: { x: -1, y: 0, width: 1, height: 1 }, mode: 'numeric' }))
      .rejects.toMatchObject({ code: 'invalid_document' })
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
