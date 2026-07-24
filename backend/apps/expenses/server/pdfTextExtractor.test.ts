import { readFile } from 'node:fs/promises'
import fontkit from '@pdf-lib/fontkit'
import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { extractDirectUnicodeOverlayText, extractPdfText, hasUsablePdfText, normalizeOcrText, PdfOcrError } from './pdfTextExtractor.js'

async function pdf(text = '') {
  const document = await PDFDocument.create()
  const page = document.addPage()
  if (text) page.drawText(text, { x: 30, y: 700, size: 8, font: await document.embedFont(StandardFonts.Helvetica) })
  return Buffer.from(await document.save())
}

async function directOverlayPdf(text: string) {
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const page = document.addPage()
  const font = await document.embedFont(await readFile(new URL('./assets/NotoSansCJKsc-Regular.otf', import.meta.url)), { subset: true })
  page.drawText('电子发票 项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额', { x: 30, y: 700, font })
  const utf16 = Buffer.alloc(text.length * 2)
  Array.from(text).forEach((character, index) => utf16.writeUInt16BE(character.charCodeAt(0), index * 2))
  const stream = document.context.flateStream(Buffer.concat([Buffer.from('BT ('), utf16, Buffer.from(') Tj ET')]))
  page.node.addContentStream(document.context.register(stream))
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

  it('runs OCR for railway invoices whose long embedded layer omits the visible Chinese labels', async () => {
    const embedded = [
      '12306 95306',
      ':26449123471000331072',
      'Guangzhoubei G6102 Chenzhouxi',
      '2026 07 21 11:41 02 04D',
      ': 261.00',
      '3702851995****0415',
      ':2347173086071697756502026',
      ':91310112MACXFTQ993',
      ':2026 07 24',
    ].join(' ')
    const ocrPage = vi.fn(async () => '电子发票（铁路电子客票） 发票号码 26449123471000331072 票价 ¥261.00 广州北站 郴州西站')

    const extracted = await extractPdfText(
      await pdf(embedded),
      ocrPage,
      '26449123471000331072-电子发票.pdf',
    )

    expect(ocrPage).toHaveBeenCalledOnce()
    expect(extracted).toMatchObject({ method: 'ocr', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(extracted.text).toContain('票价 ¥261.00')
  })

  it('keeps a railway invoice in manual OCR review when forced OCR returns no text', async () => {
    const embedded = '12306 26449123471000331072 Guangzhoubei G6102 Chenzhouxi 2026 07 21 11:41 02 04D 261.00 2347173086071697756502026 91310112MACXFTQ993'

    const extracted = await extractPdfText(
      await pdf(embedded),
      async () => '',
      '26449123471000331072-电子发票.pdf',
    )

    expect(extracted.method).toBe('ocr')
    expect(extracted.text).toContain('G6102')
  })

  it('rejects header-only invoice text when the item row and amounts are missing', () => {
    const headerOnly = [
      '电子发票（普通发票）',
      '项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额',
      '发票号码：',
      '开票日期：',
      '购买方 统一社会信用代码/纳税人识别号：',
      '销售方 统一社会信用代码/纳税人识别号：',
      '合计',
      '价税合计（大写）（小写）',
      '开票人：',
    ].join('\n')

    expect(hasUsablePdfText(headerOnly)).toBe(false)
    expect(hasUsablePdfText(`${headerOnly}\n价税合计 ￥702.00`)).toBe(false)
    expect(hasUsablePdfText('电子发票 项目名称 餐饮服务')).toBe(true)
    expect(hasUsablePdfText(`${headerOnly}\n*餐饮服务*餐费 662.26 ￥702.00`)).toBe(true)
  })

  it('rejects toll-invoice headers when only buyer and seller identifiers were extracted', () => {
    const headerOnly = [
      '电子发票（普通发票） 发票号码：',
      '开票日期：',
      '购买方 统一社会信用代码/纳税人识别号：',
      '销售方 统一社会信用代码/纳税人识别号：',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '合计',
      '价税合计（大写）（小写）',
      '91310112MACXFTQ993 91150104328966618J',
      '伍拾陆圆整',
    ].join('\n')

    expect(hasUsablePdfText(headerOnly)).toBe(false)
  })

  it('recovers direct UTF-16BE item text from a PDF overlay stream', async () => {
    const overlayText = '*餐饮服务*餐费 662.26 ￥702.00'
    await expect(extractDirectUnicodeOverlayText(await directOverlayPdf(overlayText)))
      .resolves.toContain('*餐饮服务*餐费 662.26 ￥702.00')
  })

  it('merges a direct Unicode invoice overlay without calling OCR', async () => {
    const ocrPage = vi.fn(async () => 'OCR should not run')
    const extracted = await extractPdfText(await directOverlayPdf('电子发票 项目名称 *餐饮服务*餐费 662.26 价税合计 ￥702.00'), ocrPage)

    expect(ocrPage).not.toHaveBeenCalled()
    expect(extracted).toMatchObject({ method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(extracted.text).toContain('*餐饮服务*餐费')
  })

  it('bounds recovered overlay text from highly compressible content streams', async () => {
    const recovered = await extractDirectUnicodeOverlayText(await directOverlayPdf('餐'.repeat(140 * 1024)))
    expect(recovered.length).toBeLessThanOrEqual(128 * 1024)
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
