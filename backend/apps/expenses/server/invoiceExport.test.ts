import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { assertBatchInformationConfirmed, buildExpensePdf, buildExpenseWorkbook, buildFeishuExpensePdf, FEISHU_PDF_IMAGE_COMPRESSION, FEISHU_PDF_TARGET_BYTES, planExpensePdfPagination, storedAttachmentMediaType } from './createApp.js'
import { createRepository, type AuditActor, type BatchAttachmentForExport, type BatchItemForExport, type UploadBatchItem } from './repository.js'

function item(overrides: Partial<BatchItemForExport> = {}): BatchItemForExport {
  return {
    id: 'invoice-1',
    batch_id: 'batch-1',
    kind: 'invoice',
    original_filename: '小程序认证.pdf',
    stored_path: '/tmp/special.pdf',
    stored_size_bytes: 100,
    extracted_text_excerpt: '',
    matched_item_type_keys: [],
    classification_category: '通讯费',
    classification_status: 'confirmed',
    amount_cents: 30_000,
    amount_verification_status: 'verified',
    invoice_type: '增值税专用发票',
    tax_amount_cents: 1_698,
    information_confirmed: true,
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    reimbursement_person: 'Operator',
    note: '',
    paired_item_id: null,
    sort_order: 0,
    upload_sequence: 1,
    duplicate_warning: null,
    created_at: '2026-07-29T00:00:00.000Z',
    updated_at: '2026-07-29T00:00:00.000Z',
    ...overrides,
  }
}

describe('invoice type and tax export', () => {
  it('exports separate invoice type and tax columns', async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await buildExpenseWorkbook({ items: [
      item({ id: 'newer', original_filename: '新发票.pdf', invoice_date: '2026-07-24', sort_order: 0 }),
      item({ id: 'older', original_filename: '旧发票.pdf', invoice_date: '2026-07-03', sort_order: 1 }),
    ] }))
    const sheet = workbook.getWorksheet('报销台账')!

    expect(sheet.getRow(1).values).toEqual([undefined, '序号', '开票日期', '发票名称', '归属的报销类目', '金额', '发票类型', '税额', '备注', '发票附件'])
    expect(sheet.getColumn(3).values.slice(2)).toEqual(['旧发票.pdf', '新发票.pdf'])
    expect(sheet.getRow(2).getCell(2).value).toEqual(new Date('2026-07-03T00:00:00.000Z'))
    expect(sheet.getRow(2).getCell(6).value).toBe('增值税专用发票')
    expect(sheet.getRow(2).getCell(7).value).toBe(16.98)
  })

  it('blocks a special VAT invoice with a missing tax amount but ignores tax for an ordinary invoice', () => {
    expect(() => assertBatchInformationConfirmed([item({ tax_amount_cents: null })])).toThrow('还有 1 张增值税专用发票未填写税额')
    expect(() => assertBatchInformationConfirmed([item({ invoice_type: '普通发票', tax_amount_cents: null })])).not.toThrow()
  })

  it('orders merged PDF invoice groups by issue date and adds one information band below the source page', async () => {
    const source = await PDFDocument.create()
    const font = await source.embedFont(StandardFonts.Helvetica)
    source.addPage([200, 100]).drawText('SOURCE INVOICE', { x: 20, y: 40, size: 12, font })
    const sourceBytes = Buffer.from(await source.save())
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
    const pdf = await buildExpensePdf({
      items: [
        item({ id: 'newer', original_filename: 'newer.pdf', invoice_date: '2026-07-24', stored_path: 'newer' }),
        item({ id: 'older', original_filename: 'older.pdf', invoice_date: '2026-07-03', stored_path: 'older' }),
      ],
    }, {
      exportDate: '2026-07-30',
      pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
      pdfFontPath: fontPath,
      readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceBytes,
    })

    const document = await PDFDocument.load(pdf)
    expect(document.getPages().map((page) => page.getSize())).toEqual([
      { width: 200, height: 164 },
      { width: 200, height: 164 },
    ])
    const parser = new PDFParse({ data: pdf })
    const text = (await parser.getText()).text
    await parser.destroy()
    expect(text.indexOf('older.pdf')).toBeLessThan(text.indexOf('newer.pdf'))
    expect(text).toContain('发票信息')
  })

  it('builds a smaller Feishu attachment PDF from large scanned invoice images without changing the page layout', { timeout: 60_000 }, async () => {
    const width = 2800
    const height = 3600
    const pixels = Buffer.alloc(width * height * 3)
    for (let offset = 0; offset < pixels.length; offset += 3) {
      const pixel = offset / 3
      const x = pixel % width
      const y = Math.floor(pixel / width)
      pixels[offset] = (x * 17 + y * 13) % 256
      pixels[offset + 1] = (x * 7 + y * 29) % 256
      pixels[offset + 2] = (x * 31 + y * 5) % 256
    }
    const sourceImage = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 96 }).toBuffer()
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
    const build = (imageCompression?: typeof FEISHU_PDF_IMAGE_COMPRESSION) => buildExpensePdf({
      items: [item({ original_filename: '高清扫描发票.jpg', stored_path: 'scan', media_type: 'image/jpeg' })],
    }, {
      exportDate: '2026-08-04',
      pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
      pdfFontPath: fontPath,
      readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceImage,
      imageCompression,
    })

    const original = await build()
    const optimized = await build(FEISHU_PDF_IMAGE_COMPRESSION)
    const originalDocument = await PDFDocument.load(original)
    const optimizedDocument = await PDFDocument.load(optimized)

    expect(optimized.byteLength).toBeLessThan(original.byteLength * 0.75)
    expect(optimized.byteLength).toBeLessThan(16 * 1024 * 1024)
    expect(optimizedDocument.getPageCount()).toBe(1)
    expect(optimizedDocument.getPage(0).getWidth()).toBe(originalDocument.getPage(0).getWidth())
    expect(optimizedDocument.getPage(0).getHeight()).toBeCloseTo(originalDocument.getPage(0).getHeight(), 0)
  })

  it('keeps a Toby-shaped 17-scan Feishu attachment within the aggregate upload budget', { timeout: 60_000 }, async () => {
    const width = 800
    const height = 1100
    const pixels = Buffer.alloc(width * height * 3)
    for (let offset = 0; offset < pixels.length; offset += 3) {
      const pixel = offset / 3
      const x = pixel % width
      const y = Math.floor(pixel / width)
      pixels[offset] = (x * 17 + y * 13) % 256
      pixels[offset + 1] = (x * 7 + y * 29) % 256
      pixels[offset + 2] = (x * 31 + y * 5) % 256
    }
    const sourceImage = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 96 }).toBuffer()
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
    const items = Array.from({ length: 17 }, (_, index) => item({
      id: `scan-${index + 1}`,
      original_filename: `高清扫描发票-${index + 1}.jpg`,
      stored_path: `scan-${index + 1}`,
      media_type: 'image/jpeg',
    }))

    const pdf = await buildFeishuExpensePdf({ items }, {
      exportDate: '2026-08-04',
      pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
      pdfFontPath: fontPath,
      readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceImage,
    })
    const document = await PDFDocument.load(pdf)

    expect(pdf.byteLength).toBeLessThanOrEqual(FEISHU_PDF_TARGET_BYTES)
    expect(document.getPageCount()).toBe(17)
  })

  it('carries recognized issue dates through the repository export boundary', async () => {
    const directory = await mkdtemp(resolve(tmpdir(), 'expenses-invoice-date-export-'))
    const repository = createRepository({ sqlitePath: resolve(directory, 'expenses.sqlite') })
    const actor: AuditActor = { authUserId: 'user-1', displayName: 'Operator' }
    const batch = repository.createBatch('按开票日期导出', actor)
    const upload = (id: string, filename: string, date: string): UploadBatchItem => ({
      id,
      kind: 'invoice',
      originalFilename: filename,
      storedPath: resolve(directory, `${id}.pdf`),
      storedSizeBytes: 100,
      mediaType: 'application/pdf',
      recognitionMethod: 'pdf_text',
      contentSha256: id.repeat(64).slice(0, 64),
      invoiceIdentity: null,
      extractedText: `发票号码：${id}\n开票日期：${date}\n价税合计（小写）：¥48.00`,
      extractedTextExcerpt: `开票日期：${date}`,
      classificationCategory: '交通费',
      classificationStatus: 'confirmed',
      amountCents: 4800,
      amountVerificationStatus: 'verified',
      invoiceType: '普通发票',
      taxAmountCents: null,
      reimbursementPerson: 'Operator',
    })

    try {
      repository.addBatchItems(batch.id, actor.authUserId, [
        upload('b', '新发票.pdf', '2026年07月24日'),
        upload('a', '旧发票.pdf', '2026年07月03日'),
      ], actor)
      const detail = repository.getBatchExportDetail(batch.id, actor.authUserId)!
      expect(detail.items.map((entry) => entry.invoice_date)).toEqual(['2026-07-24', '2026-07-03'])

      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(await buildExpenseWorkbook(detail))
      expect(workbook.getWorksheet('报销台账')!.getColumn(3).values.slice(2)).toEqual(['旧发票.pdf', '新发票.pdf'])
    } finally {
      repository.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('embeds per-invoice image and PDF attachments after each invoice with global footer page numbers matching the Excel index', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
    const makePdf = async (pageLabels: string[]) => {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      for (const label of pageLabels) {
        doc.addPage([260, 120]).drawText(label, { x: 20, y: 50, size: 12, font })
      }
      return Buffer.from(await doc.save())
    }
    const invoice1Bytes = await makePdf(['INVOICE_ONE'])
    const invoice2Bytes = await makePdf(['INVOICE_TWO'])
    const twoPageAttachmentBytes = await makePdf(['ATT_PDF_P1', 'ATT_PDF_P2'])
    const screenshotBytes = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 230, g: 242, b: 236 } },
    }).png().toBuffer()
    const docxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])

    const files = new Map<string, Buffer>([
      ['inv-1', invoice1Bytes],
      ['inv-2', invoice2Bytes],
      ['att-img', screenshotBytes],
      ['att-pdf', twoPageAttachmentBytes],
      ['att-docx', docxBytes],
      ['att-batch', invoice2Bytes],
    ])
    const readMock = async (path: string) => path === fontPath ? readFile(path) : files.get(path)!

    const makeAttachment = (overrides: Partial<BatchAttachmentForExport>): BatchAttachmentForExport => ({
      id: 'att-1',
      batch_id: 'batch-1',
      batch_item_id: null,
      kind: 'itinerary',
      original_filename: 'file.pdf',
      stored_path: 'att-pdf',
      stored_size_bytes: 100,
      media_type: 'application/pdf',
      content_sha256: 'hash',
      status: 'active',
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: '2026-07-01T00:00:00.000Z',
      ...overrides,
    })

    const detail = {
      items: [
        item({ id: 'inv-2', original_filename: '第二张.pdf', invoice_date: '2026-07-20', stored_path: 'inv-2', note: '出差打车' }),
        item({ id: 'inv-1', original_filename: '第一张.pdf', invoice_date: '2026-07-05', stored_path: 'inv-1', note: '团队采购' }),
      ],
      attachments: [
        makeAttachment({ id: 'att-img', batch_item_id: 'inv-1', original_filename: '付款截图.png', stored_path: 'att-img', media_type: 'image/png', created_at: '2026-07-01T00:01:00.000Z' }),
        makeAttachment({ id: 'att-pdf', batch_item_id: 'inv-1', original_filename: '明细单.pdf', stored_path: 'att-pdf', media_type: 'application/pdf', created_at: '2026-07-01T00:02:00.000Z' }),
        makeAttachment({ id: 'att-docx', batch_item_id: 'inv-1', original_filename: '说明.docx', stored_path: 'att-docx', media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', created_at: '2026-07-01T00:03:00.000Z' }),
        makeAttachment({ id: 'att-batch', batch_item_id: null, original_filename: '整单行程单.pdf', stored_path: 'att-batch', media_type: 'application/pdf', created_at: '2026-07-01T00:04:00.000Z' }),
      ],
    }

    const plan = await planExpensePdfPagination(detail, readMock)
    expect(plan.totalPages).toBe(5)
    expect(plan.byItemId.get('inv-1')?.mergedAttachments.map((entry) => [entry.attachment.original_filename, entry.startPage, entry.endPage])).toEqual([
      ['付款截图.png', 2, 2],
      ['明细单.pdf', 3, 4],
    ])
    expect(plan.standaloneAttachments.map((entry) => entry.uploadFilename)).toEqual(['序号01-说明.docx'])

    const pdf = await buildExpensePdf(detail, {
      exportDate: '2026-07-30',
      pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
      pdfFontPath: fontPath,
      readPdfFile: readMock,
    })
    const loadedPdf = await PDFDocument.load(pdf)
    expect(loadedPdf.getPageCount()).toBe(5)
    // Original PDF pages keep full original height plus bottom info band without overlaying invoice content.
    expect(loadedPdf.getPage(0).getSize().height).toBeGreaterThan(120)
    expect(loadedPdf.getPage(2).getSize().height).toBeGreaterThan(120)

    const parser = new PDFParse({ data: pdf })
    const pdfText = (await parser.getText()).text
    await parser.destroy()
    expect(pdfText).toContain('第 1 / 5 页')
    expect(pdfText).toContain('第 2 / 5 页')
    expect(pdfText).toContain('第 3 / 5 页')
    expect(pdfText).toContain('第 4 / 5 页')
    expect(pdfText).toContain('第 5 / 5 页')
    expect(pdfText).toContain('发票附件')
    expect(pdfText).toContain('付款截图.png')
    expect(pdfText).toContain('明细单.pdf')
    expect(pdfText).not.toContain('整单行程单.pdf')

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await buildExpenseWorkbook(detail, { readPdfFile: readMock }))
    const sheet = workbook.getWorksheet('报销台账')!
    expect(sheet.getRow(2).getCell(8).value).toBe('团队采购')
    expect(sheet.getRow(2).getCell(9).value).toBe('PDF第2页（付款截图.png）；PDF第3-4页（明细单.pdf）；独立附件：序号01-说明.docx')
    expect(sheet.getRow(3).getCell(8).value).toBe('出差打车')
    expect(sheet.getRow(3).getCell(9).value).toBe('')
  })

  it('validates all 10 supported attachment formats and rejects spoofed or unsupported files', () => {
    const zipHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const oleHeader = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])
    expect(storedAttachmentMediaType(Buffer.from('%PDF-1.7\n'), 'a.pdf')).toBe('application/pdf')
    expect(storedAttachmentMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'a.jpg')).toBe('image/jpeg')
    expect(storedAttachmentMediaType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'a.png')).toBe('image/png')
    expect(storedAttachmentMediaType(zipHeader, 'a.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(storedAttachmentMediaType(oleHeader, 'a.doc')).toBe('application/msword')
    expect(storedAttachmentMediaType(zipHeader, 'a.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(storedAttachmentMediaType(oleHeader, 'a.xls')).toBe('application/vnd.ms-excel')
    expect(storedAttachmentMediaType(Buffer.from('a,b\n1,2\n'), 'a.csv')).toBe('text/csv')
    expect(storedAttachmentMediaType(Buffer.from('说明文本'), 'a.txt')).toBe('text/plain')
    expect(storedAttachmentMediaType(zipHeader, 'a.zip')).toBe('application/zip')

    expect(() => storedAttachmentMediaType(Buffer.from('not a docx'), 'fake.docx')).toThrow('DOCX')
    expect(() => storedAttachmentMediaType(Buffer.from('not a doc'), 'fake.doc')).toThrow('DOC')
    expect(() => storedAttachmentMediaType(Buffer.from([0x41, 0x00, 0x42]), 'binary.txt')).toThrow('TXT')
    expect(() => storedAttachmentMediaType(Buffer.from('MZ...'), 'evil.exe')).toThrow('仅支持')
  })
})
