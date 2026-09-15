import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { assertBatchInformationConfirmed, buildExpensePdf, buildExpenseWorkbook, buildFeishuExpensePdf, FEISHU_PDF_IMAGE_COMPRESSION, FEISHU_PDF_TARGET_BYTES } from './createApp.js'
import { createRepository, type AuditActor, type BatchItemForExport, type UploadBatchItem } from './repository.js'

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

    expect(sheet.getRow(1).values).toEqual([undefined, '序号', '开票日期', '发票名称', '归属的报销类目', '金额', '发票类型', '税额', '备注'])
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
})
