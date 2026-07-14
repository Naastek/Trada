import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { extractPdfText, normalizeOcrText, PdfOcrError } from './pdfTextExtractor.js'

async function pdf(text = '') {
  const document = await PDFDocument.create()
  const page = document.addPage()
  if (text) page.drawText(text, { x: 30, y: 700, font: await document.embedFont(StandardFonts.Helvetica) })
  return Buffer.from(await document.save())
}

describe('PDF text extraction', () => {
  it('joins Chinese characters that OCR separates with whitespace', () => {
    expect(normalizeOcrText('项 目 名 称\n* 餐 饮 服 务 * 餐 饮 服 务')).toContain('餐饮服务')
  })

  it('runs OCR when sparse embedded text could only be a watermark', async () => {
    const extracted = await extractPdfText(await pdf('SCAN'), async () => '项 目 名 称 餐 饮 服 务')
    expect(extracted).toMatchObject({ method: 'ocr', truncated: false })
    expect(extracted.text).toContain('餐饮服务')
  })

  it('surfaces OCR infrastructure failures instead of reporting an unreadable invoice', async () => {
    await expect(extractPdfText(await pdf(), async () => { throw new Error('worker failed') })).rejects.toBeInstanceOf(PdfOcrError)
  })

  it('reports when OCR intentionally processes only the first three pages', async () => {
    const document = await PDFDocument.create()
    Array.from({ length: 4 }, () => document.addPage())
    const extracted = await extractPdfText(Buffer.from(await document.save()), async () => '餐 饮 服 务')
    expect(extracted).toMatchObject({ method: 'ocr', pagesProcessed: 3, pagesTotal: 4, truncated: true })
  })

  it('rejects excess PDF extraction work before it starts parsing', async () => {
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const ocrStarted = new Promise<void>((resolve) => { started = resolve })
    const ocrPage = async () => { started(); await gate; return '' }
    const input = await pdf()
    const active = extractPdfText(input, ocrPage)
    await ocrStarted
    const waiting = extractPdfText(input, ocrPage)

    await expect(extractPdfText(input, ocrPage)).rejects.toThrow('PDF 识别正在处理其他文件，请稍后重试。')
    release()
    await Promise.all([active, waiting])
  })
})
