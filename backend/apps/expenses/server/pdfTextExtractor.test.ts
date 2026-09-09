import { readFile } from 'node:fs/promises'
import fontkit from '@pdf-lib/fontkit'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import { renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'
import { extractDirectUnicodeOverlayText, extractPdfText, hasUsablePdfText, normalizeOcrText, PdfOcrError, shouldUsePopplerForInvoiceOcr } from './pdfTextExtractor.js'

async function pdf(text = '') {
  const document = await PDFDocument.create()
  const page = document.addPage()
  if (text) page.drawText(text, { x: 30, y: 700, size: 8, font: await document.embedFont(StandardFonts.Helvetica) })
  return Buffer.from(await document.save())
}

async function chinesePdf(text: string) {
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const page = document.addPage()
  const font = await document.embedFont(await readFile(new URL('./assets/NotoSansCJKsc-Regular.otf', import.meta.url)), { subset: true })
  page.drawText(text, { x: 30, y: 700, size: 8, lineHeight: 12, font })
  return Buffer.from(await document.save())
}

async function directOverlayPdf(text: string) {
  const source = await PDFDocument.create()
  source.registerFontkit(fontkit)
  const sourcePage = source.addPage()
  const font = await source.embedFont(await readFile(new URL('./assets/NotoSansCJKsc-Regular.otf', import.meta.url)), { subset: true })
  sourcePage.drawText('电子发票 项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额', { x: 30, y: 700, font })
  const document = await PDFDocument.load(await source.save())
  const page = document.getPages()[0]!
  const fonts = document.context.lookup(page.node.Resources().get(PDFName.of('Font')), PDFDict)
  const fontName = fonts.keys()[0]!.decodeText()
  const utf16 = Buffer.alloc(text.length * 2)
  Array.from(text).forEach((character, index) => utf16.writeUInt16BE(character.charCodeAt(0), index * 2))
  const stream = document.context.flateStream(Buffer.concat([Buffer.from(`BT /${fontName} 10 Tf (`), utf16, Buffer.from(') Tj ET')]))
  page.node.addContentStream(document.context.register(stream))
  return Buffer.from(await document.save())
}

async function gbkRailwayOverlayPdf(renderMode = 0) {
  const document = await PDFDocument.create()
  const page = document.addPage([595, 397])
  const descriptor = document.context.register(document.context.obj({ Type: PDFName.of('FontDescriptor'), FontName: PDFName.of('SimSun'), Flags: 4, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 859, Descent: -141, CapHeight: 859, StemV: 80 }))
  const cidSystemInfo = document.context.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 5 })
  const descendant = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('CIDFontType2'), BaseFont: PDFName.of('SimSun'), CIDSystemInfo: cidSystemInfo, FontDescriptor: descriptor, DW: 1000 }))
  const font = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type0'), BaseFont: PDFName.of('SimSun'), Encoding: PDFName.of('GBK-EUC-H'), DescendantFonts: [descendant] }))
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: document.context.obj({ FoxitGbk: font }) }))
  const lines = [
    [350, 'b5e7d7d3b7a2c6b1a3a8ccfac2b7b5e7d7d3bfcdc6b1a3a9'],
    [320, 'b7a2c6b1bac5c2eb3a3236343239313231303530303033343532333735'],
    [280, 'bababfda20473130343220b3a4c9b3c4cf203036b3b5313643bac520b6feb5c8d7f9'],
    [240, 'c6b1bcdb3a3231322e3030'],
    [180, 'b5e7d7d3bfcdc6b1bac53a32313035303734303836303732343932343735303932303236'],
    [120, 'c2f2c6b1c7ebb5bd313233303620b7a2bbf5c7ebb5bd3935333036'],
  ] as const
  const stream = document.context.flateStream(Buffer.concat(lines.flatMap(([y, hex]) => [Buffer.from(`BT /FoxitGbk 14 Tf ${renderMode} Tr 1 0 0 1 30 ${y} Tm [`), Buffer.from('('), Buffer.from(hex, 'hex'), Buffer.from(')] TJ ET\n')])) )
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

  it('keeps a strong sparse railway text layer when its unique fare is already recoverable', async () => {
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

    expect(ocrPage).not.toHaveBeenCalled()
    expect(extracted).toMatchObject({ method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(extracted.text).toContain('G6102')
    expect(extracted.text).toContain('261.00')
  })

  it('does not force railway OCR from a filename when content evidence is incomplete', async () => {
    const embedded = '12306 26449123471000331072 Guangzhoubei G6102 Chenzhouxi 2026 07 21 11:41 02 04D 261.00 2347173086071697756502026 91310112MACXFTQ993'

    const extracted = await extractPdfText(
      await pdf(embedded),
      async () => '',
      '26449123471000331072-电子发票.pdf',
    )

    expect(extracted.method).toBe('pdf_text')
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
      '通行费',
      '伍拾陆圆整',
    ].join('\n')

    expect(hasUsablePdfText(headerOnly)).toBe(false)
    expect(shouldUsePopplerForInvoiceOcr(headerOnly)).toBe(true)
    expect(shouldUsePopplerForInvoiceOcr('电子发票 项目名称 餐饮服务')).toBe(false)
  })

  it('routes incomplete toll PDFs through Poppler while sparse non-toll PDFs use the standard renderer', async () => {
    const standard = vi.fn(async () => Buffer.from('standard-render'))
    const poppler = vi.fn(async () => Buffer.from('poppler-render'))
    const ocrPage = vi.fn(async (image: Buffer) => image.toString())
    const tollHeader = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '合计 价税合计（大写）（小写）',
    ].join('\n')

    const toll = await extractPdfText(await chinesePdf(tollHeader), ocrPage, '', { standard, poppler })
    expect(toll.text).toContain('poppler-render')
    expect(poppler).toHaveBeenCalledOnce()
    expect(standard).not.toHaveBeenCalled()

    standard.mockClear(); poppler.mockClear(); ocrPage.mockClear()
    const sparse = await extractPdfText(await pdf('SCAN'), ocrPage, '', { standard, poppler })
    expect(sparse.text).toContain('standard-render')
    expect(standard).toHaveBeenCalledOnce()
    expect(poppler).not.toHaveBeenCalled()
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

  it('recovers a Foxit GBK railway invoice overlay without relying on its downloaded filename', async () => {
    const ocrPage = vi.fn(async () => 'OCR should not run')
    const extracted = await extractPdfText(await gbkRailwayOverlayPdf(), ocrPage, '26429121050003452375.pdf')

    expect(ocrPage).not.toHaveBeenCalled()
    expect(extracted).toMatchObject({ method: 'pdf_text', pagesProcessed: 1, pagesTotal: 1, truncated: false })
    expect(extracted.text).toContain('电子发票（铁路电子客票）')
    expect(extracted.text.normalize('NFKC')).toContain('票价:212.00')
  })

  it('does not recover an invisible Foxit GBK text layer', async () => {
    await expect(extractDirectUnicodeOverlayText(await gbkRailwayOverlayPdf(3))).resolves.toBe('')
  })

  it('renders the accepted Foxit GBK fixture as visible page content', async () => {
    const preview = await renderPdfPageWithPoppler(await gbkRailwayOverlayPdf())
    const { data } = await sharp(preview).grayscale().raw().toBuffer({ resolveWithObject: true })
    expect([...data].filter((value) => value < 180).length).toBeGreaterThan(1_000)
  })

  it('bounds recovered overlay text from highly compressible content streams', async () => {
    const recovered = await extractDirectUnicodeOverlayText(await directOverlayPdf('餐'.repeat(140 * 1024)))
    expect(recovered.length).toBeLessThanOrEqual(128 * 1024)
  })

  it.each(['unavailable', 'rejected'])('retains established text and OCR paths when optional layout recovery is %s', async (failure) => {
    const unavailable = vi.fn(async () => { if (failure === 'rejected') throw new Error('optional layout unavailable'); return null })
    const ocr = vi.fn(async () => '电子发票 项目名称 *餐饮服务*餐费')
    const extracted = await extractPdfText(await chinesePdf('电子发票 项目名称 *餐饮服务*餐费'), ocr, '', { layout: unavailable })
    expect(extracted.method).toBe('pdf_text')
    expect(ocr).not.toHaveBeenCalled()
    expect(unavailable).toHaveBeenCalledOnce()
    const scan = await extractPdfText(await pdf('SCAN'), ocr, '', { layout: unavailable })
    expect(scan.method).toBe('ocr')
    expect(ocr).toHaveBeenCalledOnce()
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
