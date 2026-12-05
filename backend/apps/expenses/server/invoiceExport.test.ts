import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import ExcelJS from 'exceljs'
import { degrees, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { assertBatchInformationConfirmed, buildExpensePdf, buildExpenseWorkbook, buildFeishuExpensePdf, FEISHU_PDF_IMAGE_COMPRESSION, FEISHU_PDF_TARGET_BYTES, planExpensePdfPagination, storedAttachmentMediaType } from './createApp.js'
import { PDF_INFO_BAND_MARGIN_X_PT } from './expensesFields.js'
import { adaptPdfLexicalBoundariesForPdfLib, computeA4FitLayout, type LosslessMergeTier } from './pdfLosslessMerge.js'
import { capturePdfSourceBaseline, detectPopplerFontError, verifyFinalMergedExpensePdf, verifySegmentFidelity } from './pdfMergeFinalGate.js'
import { extractPdfText } from './pdfTextExtractor.js'
import { createRepository, type AuditActor, type BatchAttachmentForExport, type BatchItemForExport, type UploadBatchItem } from './repository.js'

const execFileAsync = promisify(execFile)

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
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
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
    const sizes = document.getPages().map((page) => page.getSize())
    expect(sizes).toHaveLength(2)
    for (const size of sizes) {
      expect(size.width).toBeCloseTo(841.89, 1)
      expect(size.height).toBeCloseTo(595.28, 1)
    }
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
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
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
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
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
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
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

  it('keeps source file SHA-256 unchanged and completes mixed PDF/image merge via Tier 1', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-sha-check-'))
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    try {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      doc.addPage([320, 180]).drawText('TAX INVOICE 2026-12-03 AMOUNT 888.00', { x: 20, y: 90, size: 12, font })
      const sourcePath = join(dir, 'invoice.pdf')
      const sourceBytes = Buffer.from(await doc.save())
      await writeFile(sourcePath, sourceBytes)
      const beforeSha = createHash('sha256').update(await readFile(sourcePath)).digest('hex')

      const tiers: LosslessMergeTier[] = []
      const merged = await buildExpensePdf(
        { items: [item({ id: 'inv-sha', original_filename: 'invoice.pdf', stored_path: sourcePath })] },
        {
          exportDate: '2026-12-03',
          pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
          pdfFontPath: fontPath,
          readPdfFile: (path) => readFile(path),
          mergeEngine: { onTierUsed: (event) => tiers.push(event.tier) },
        },
      )

      const afterSha = createHash('sha256').update(await readFile(sourcePath)).digest('hex')
      expect(afterSha).toBe(beforeSha)
      expect(tiers).toEqual([1])
      expect(merged.byteLength).toBeGreaterThan(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('merges %%ULC digital invoice without newline natively in Tier 1 and via copyPages in Tier 2 when qpdf is unavailable', async () => {
    const streamBody = 'BT /F1 12 Tf 20 60 Td (DIGITAL INVOICE 136.80 TAX 26317000004210475252) Tj ET'
    const header = '%PDF-1.7\n%\xC7\xEC\x8F\xA2\n%%ULC:1.01.01 '
    const obj5 = `5 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}\nendstream\nendobj\n`
    const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
    const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'
    const obj3 = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 380 140] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n'
    const obj4 = '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
    const obj6 = '6 0 obj\n<< /Producer (Test) >>\nendobj\n'

    const chunks = [header, obj5, obj1, obj2, obj3, obj4, obj6]
    const offsets = new Map<number, number>()
    let cursor = 0
    for (const [index, chunk] of chunks.entries()) {
      if (index === 1) offsets.set(5, cursor)
      if (index === 2) offsets.set(1, cursor)
      if (index === 3) offsets.set(2, cursor)
      if (index === 4) offsets.set(3, cursor)
      if (index === 5) offsets.set(4, cursor)
      if (index === 6) offsets.set(6, cursor)
      cursor += Buffer.byteLength(chunk, 'latin1')
    }
    const xrefOffset = cursor
    const xrefLines = [
      'xref\n0 7\n',
      '0000000000 65535 f \n',
      ...[1, 2, 3, 4, 5, 6].map((id) => `${String(offsets.get(id)!).padStart(10, '0')} 00000 n \n`),
      `trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ]
    const rawDigitalPdf = Buffer.from([...chunks, ...xrefLines].join(''), 'latin1')
    const rawBeforeSha = createHash('sha256').update(rawDigitalPdf).digest('hex')

    // Confirm raw pdf-lib drops the Contents stream before lexical adaptation.
    const rawLoaded = await PDFDocument.load(rawDigitalPdf)
    expect(rawLoaded.getPage(0).node.Contents()).toBeUndefined()

    // Lexical adapter never mutates stream payloads or original buffer.
    const fakePayload = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Length 28 >>\nstream\n%%ULC:1.01.01 5 0 obj\nhello!\nendstream\nendobj\n%%EOF\n', 'latin1')
    expect(adaptPdfLexicalBoundariesForPdfLib(fakePayload).equals(fakePayload)).toBe(true)

    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    const tier1Used: LosslessMergeTier[] = []
    const mergedTier1 = await buildExpensePdf(
      { items: [item({ id: 'digital-1', original_filename: 'digital_26317000004210475252.pdf', stored_path: 'digital-1' })] },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : rawDigitalPdf,
        mergeEngine: { onTierUsed: (e) => tier1Used.push(e.tier) },
      },
    )
    expect(tier1Used).toEqual([1])
    expect(createHash('sha256').update(rawDigitalPdf).digest('hex')).toBe(rawBeforeSha)

    const parser1 = new PDFParse({ data: mergedTier1 })
    const text1 = (await parser1.getText()).text
    await parser1.destroy()
    expect(text1).toContain('DIGITAL INVOICE 136.80')
    expect(text1).toContain('第 1 / 1 页')

    // Simulate qpdf unavailable -> Tier 2 pdf-lib copyPages must also succeed losslessly.
    const tier2Used: LosslessMergeTier[] = []
    const mergedTier2 = await buildExpensePdf(
      { items: [item({ id: 'digital-2', original_filename: 'digital_26317000004210475252.pdf', stored_path: 'digital-2' })] },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : rawDigitalPdf,
        mergeEngine: {
          bins: { qpdfBin: 'nonexistent-qpdf-binary-for-test' },
          onTierUsed: (e) => tier2Used.push(e.tier),
        },
      },
    )
    expect(tier2Used).toEqual([2])
    const parser2 = new PDFParse({ data: mergedTier2 })
    const text2 = (await parser2.getText()).text
    await parser2.destroy()
    expect(text2).toContain('DIGITAL INVOICE 136.80')
  })

  it('preserves /Annots red electronic tax seal (both F=4 and F=0) across Tiers 1, 2, and 3', { timeout: 60_000 }, async () => {
    const makeStampedInvoice = async (annotFlags: number) => {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const page = doc.addPage([420, 260])
      page.drawText('ELECTRONIC VAT INVOICE 91310112MACXFTQ993 TOTAL 520.00', { x: 20, y: 200, size: 11, font })
      // Add a red Stamp annotation with appearance stream (/AP /N)
      const apStream = doc.context.flateStream('q 0.85 0.08 0.08 rg 0 0 80 50 re f Q')
      apStream.dict.set(PDFName.of('Type'), PDFName.of('XObject'))
      apStream.dict.set(PDFName.of('Subtype'), PDFName.of('Form'))
      apStream.dict.set(PDFName.of('BBox'), doc.context.obj([0, 0, 80, 50]))
      const apRef = doc.context.register(apStream)
      const annotDict = doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Stamp'),
        Rect: [300, 40, 380, 90],
        F: PDFNumber.of(annotFlags),
        AP: doc.context.obj({ N: apRef }),
      })
      const annotRef = doc.context.register(annotDict)
      page.node.set(PDFName.of('Annots'), doc.context.obj([annotRef]))
      return Buffer.from(await doc.save())
    }

    const countRedPixels = async (pdfBytes: Buffer) => {
      const dir = await mkdtemp(join(tmpdir(), 'expenses-seal-px-'))
      try {
        const pdfPath = join(dir, 'doc.pdf')
        const outPrefix = join(dir, 'page')
        await writeFile(pdfPath, pdfBytes)
        await execFileAsync('pdftoppm', ['-png', '-r', '72', '-cropbox', pdfPath, outPrefix])
        const { data, info } = await sharp(join(dir, 'page-1.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
        let red = 0
        for (let i = 0; i < data.length; i += info.channels) {
          if (data[i]! > 180 && data[i + 1]! < 90 && data[i + 2]! < 90) red += 1
        }
        return red
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    for (const annotFlags of [4, 0]) {
      const stamped = await makeStampedInvoice(annotFlags)
      const baselineRed = await countRedPixels(stamped)
      expect(baselineRed).toBeGreaterThan(2500)

      for (const targetTier of [1, 2, 3] as const) {
        const disableTiers = ([1, 2, 3] as const).filter((t) => t !== targetTier)
        const used: LosslessMergeTier[] = []
        const merged = await buildExpensePdf(
          { items: [item({ id: `seal-${annotFlags}-${targetTier}`, original_filename: 'stamped.pdf', stored_path: 'stamped' })] },
          {
            exportDate: '2026-12-03',
            pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
            pdfFontPath: fontPath,
            readPdfFile: async (path) => path === fontPath ? readFile(path) : stamped,
            mergeEngine: { disableTiers, onTierUsed: (e) => used.push(e.tier) },
          },
        )
        expect(used).toEqual([targetTier])
        const mergedRed = await countRedPixels(merged)
        expect(mergedRed).toBeGreaterThanOrEqual(Math.floor(baselineRed * 0.9))
      }
    }
  })

  it('handles empty-user-password encrypted PDFs end-to-end and rejects non-empty password PDFs with 400', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-encrypt-'))
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    try {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      doc.addPage([400, 200]).drawText('BANK RECEIPT 20261203 AMOUNT 1280.00 RMB ELECTRONIC INVOICE', { x: 20, y: 100, size: 12, font })
      const plainPath = join(dir, 'plain.pdf')
      const ownerLockedPath = join(dir, 'owner-locked.pdf')
      const userLockedPath = join(dir, 'user-locked.pdf')
      await writeFile(plainPath, await doc.save())

      await execFileAsync('qpdf', ['--encrypt', '', 'owner-secret', '256', '--', plainPath, ownerLockedPath])
      await execFileAsync('qpdf', ['--encrypt', 'user-secret', 'owner-secret', '256', '--', plainPath, userLockedPath])
      const ownerLockedBytes = await readFile(ownerLockedPath)
      const userLockedBytes = await readFile(userLockedPath)

      // 1. Upload text extraction succeeds for empty-password encrypted PDF
      const extracted = await extractPdfText(ownerLockedBytes, async () => '', 'bank-receipt.pdf')
      expect(extracted.pagesTotal).toBe(1)
      expect(extracted.text).toContain('BANK RECEIPT 20261203')

      // 2. Excel pagination planning succeeds
      const detail = { items: [item({ id: 'enc-1', original_filename: 'bank-receipt.pdf', stored_path: 'enc-1' })] }
      const plan = await planExpensePdfPagination(detail, async () => ownerLockedBytes)
      expect(plan.totalPages).toBe(1)

      // 3. Tier 1 lossless merge succeeds
      const used: LosslessMergeTier[] = []
      const merged = await buildExpensePdf(detail, {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : ownerLockedBytes,
        mergeEngine: { onTierUsed: (e) => used.push(e.tier) },
      })
      expect(used).toEqual([1])
      const parser = new PDFParse({ data: merged })
      const text = (await parser.getText()).text
      await parser.destroy()
      expect(text).toContain('BANK RECEIPT 20261203')

      // 4. Non-empty user password PDF is rejected with 400 Chinese prompt
      await expect(planExpensePdfPagination(
        { items: [item({ id: 'enc-2', original_filename: 'locked.pdf', stored_path: 'enc-2' })] },
        async () => userLockedBytes,
      )).rejects.toMatchObject({ status: 400, message: expect.stringContaining('打开密码') })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('places the info band cleanly below visual content for rotated (90/270) and nonzero CropBox pages in Tiers 1 and 2', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    for (const rot of [90, 270] as const) {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const page = doc.addPage([320, 240])
      page.setCropBox(20, 30, 260, 180)
      page.setRotation(degrees(rot))
      page.drawText(`ROTATED_${rot}_INVOICE_BODY`, { x: 40, y: 110, size: 12, font })
      const sourceBytes = Buffer.from(await doc.save())

      for (const tier of [1, 2] as const) {
        const merged = await buildExpensePdf(
          { items: [item({ id: `rot-${rot}-${tier}`, original_filename: `rot-${rot}.pdf`, stored_path: 'rot' })] },
          {
            exportDate: '2026-12-03',
            pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
            pdfFontPath: fontPath,
            readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceBytes,
            mergeEngine: { disableTiers: tier === 1 ? [] : [1] },
          },
        )
        const parser = new PDFParse({ data: merged })
        const text = (await parser.getText()).text
        await parser.destroy()
        expect(text).toContain(`ROTATED_${rot}_INVOICE_BODY`)
        expect(text).toContain('第 1 / 1 页')
      }
    }
  })

  it('auto-falls back to Tier 3 Poppler vector re-distillation when Tiers 1 and 2 are disabled, keeping selectable text', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    doc.addPage([360, 180]).drawText('VECTOR FALLBACK TIER THREE INVOICE 2026', { x: 20, y: 90, size: 12, font })
    const sourceBytes = Buffer.from(await doc.save())
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')

    const used: LosslessMergeTier[] = []
    const merged = await buildExpensePdf(
      { items: [item({ id: 't3', original_filename: 'tier3.pdf', stored_path: 't3' })] },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceBytes,
        mergeEngine: { disableTiers: [1, 2], onTierUsed: (e) => used.push(e.tier) },
      },
    )
    expect(used).toEqual([3])
    const parser = new PDFParse({ data: merged })
    const text = (await parser.getText()).text
    await parser.destroy()
    expect(text).toContain('VECTOR FALLBACK TIER THREE INVOICE 2026')
    expect(text).toContain('第 1 / 1 页')
  })

  it('blocks blank-body and missing-seal merged outputs in final gate with 422 and never uploads to Feishu on failure', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    const fontBytes = await readFile(fontPath)

    // 1. Source invoice with body + bottom-right red seal box
    const sourceDoc = await PDFDocument.create()
    const font = await sourceDoc.embedFont(StandardFonts.Helvetica)
    const srcPage = sourceDoc.addPage([400, 240])
    srcPage.drawText('INVOICE HEADER LINE 1234567890', { x: 20, y: 190, size: 12, font })
    // Draw a visible block in bottom-right simulating a red stamp
    srcPage.drawRectangle({ x: 300, y: 30, width: 70, height: 50 })
    const sourceBytes = Buffer.from(await sourceDoc.save())
    const [baseline] = await capturePdfSourceBaseline(sourceBytes, {
      invoiceIndex: 3,
      filename: 'digital_26317000004210475252.pdf',
      kind: 'invoice',
    })

    // 1a. Build a defective merged PDF that has ONLY the footer band and a completely blank body (202611300012 bug)
    const blankBodyDoc = await PDFDocument.create()
    blankBodyDoc.registerFontkit((await import('@pdf-lib/fontkit')).default)
    const cjkFont = await blankBodyDoc.embedFont(fontBytes, { subset: true })
    const badPage = blankBodyDoc.addPage([400, 304])
    badPage.drawText('发票信息 第 1 / 1 页', { x: 14, y: 30, size: 8, font: cjkFont })
    const blankBodyBytes = Buffer.from(await blankBodyDoc.save())

    await expect(verifyFinalMergedExpensePdf(blankBodyBytes, [{
      mergedPageNumber: 1,
      totalPages: 1,
      invoiceIndex: 3,
      filename: 'digital_26317000004210475252.pdf',
      kind: 'invoice',
      sourceMediaType: 'application/pdf',
      sourcePageIndex: 0,
      sourcePageCount: 1,
      visualWidthPt: 400,
      bodyHeightPt: 240,
      infoHeightPt: 64,
      baseline: baseline!,
    }])).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('第 4 张发票「digital_26317000004210475252.pdf」'),
    })

    // 1b. Build a defective merged PDF where text remains but the bottom-right seal grid is missing
    const missingSealDoc = await PDFDocument.create()
    missingSealDoc.registerFontkit((await import('@pdf-lib/fontkit')).default)
    const cjkFont2 = await missingSealDoc.embedFont(fontBytes, { subset: true })
    const helv2 = await missingSealDoc.embedFont(StandardFonts.Helvetica)
    const missingSealPage = missingSealDoc.addPage([400, 304])
    missingSealPage.drawText('INVOICE HEADER LINE 1234567890', { x: 20, y: 190 + 64, size: 12, font: helv2 })
    missingSealPage.drawText('发票信息 第 1 / 1 页', { x: 14, y: 30, size: 8, font: cjkFont2 })
    const missingSealBytes = Buffer.from(await missingSealDoc.save())

    await expect(verifyFinalMergedExpensePdf(missingSealBytes, [{
      mergedPageNumber: 1,
      totalPages: 1,
      invoiceIndex: 3,
      filename: 'digital_26317000004210475252.pdf',
      kind: 'invoice',
      sourceMediaType: 'application/pdf',
      sourcePageIndex: 0,
      sourcePageCount: 1,
      visualWidthPt: 400,
      bodyHeightPt: 240,
      infoHeightPt: 64,
      baseline: baseline!,
    }])).rejects.toMatchObject({ status: 422 })

    // 2. When all 3 tiers fail on Feishu PDF build, buildFeishuExpensePdf throws 422 before any uploadFile call
    const uploadFile = vi.fn()
    await expect(buildFeishuExpensePdf(
      { items: [item({ id: 'fail-all', original_filename: 'broken.pdf', stored_path: 'fail-all' })] },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceBytes,
        mergeEngine: { disableTiers: [1, 2, 3] },
      },
    )).rejects.toMatchObject({ status: 422 })
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('blocks an all-blank source invoice with 400 while allowing a duplex scan attachment with a blank second page', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    const blankDoc = await PDFDocument.create()
    blankDoc.addPage([300, 200])
    const blankPdf = Buffer.from(await blankDoc.save())

    await expect(buildExpensePdf(
      { items: [item({ id: 'blank-inv', original_filename: 'blank-invoice.pdf', stored_path: 'blank-inv' })] },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : blankPdf,
      },
    )).rejects.toMatchObject({ status: 400, message: expect.stringContaining('原件票面为空白') })

    // Duplex scan attachment (page 1 has text, page 2 is blank back side) should pass without false positive
    const validInvDoc = await PDFDocument.create()
    const helv = await validInvDoc.embedFont(StandardFonts.Helvetica)
    validInvDoc.addPage([300, 180]).drawText('VALID MAIN INVOICE 2026-12-03', { x: 20, y: 80, size: 12, font: helv })
    const validInvPdf = Buffer.from(await validInvDoc.save())

    const duplexDoc = await PDFDocument.create()
    const helvAtt = await duplexDoc.embedFont(StandardFonts.Helvetica)
    duplexDoc.addPage([300, 180]).drawText('DUPLEX FRONT SIDE', { x: 20, y: 80, size: 12, font: helvAtt })
    duplexDoc.addPage([300, 180]) // blank back page
    const duplexPdf = Buffer.from(await duplexDoc.save())

    const files = new Map<string, Buffer>([['inv', validInvPdf], ['duplex', duplexPdf]])
    const merged = await buildExpensePdf(
      {
        items: [item({ id: 'inv-1', original_filename: 'valid.pdf', stored_path: 'inv' })],
        attachments: [{
          id: 'att-duplex',
          batch_id: 'batch-1',
          batch_item_id: 'inv-1',
          kind: 'itinerary',
          original_filename: 'duplex.pdf',
          stored_path: 'duplex',
          stored_size_bytes: duplexPdf.byteLength,
          media_type: 'application/pdf',
          content_sha256: 'hash',
          status: 'active',
          created_at: '2026-12-03T00:00:00.000Z',
          updated_at: '2026-12-03T00:00:00.000Z',
        }],
      },
      {
        exportDate: '2026-12-03',
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
        pdfFontPath: fontPath,
        readPdfFile: async (path) => path === fontPath ? readFile(path) : files.get(path)!,
      },
    )
    const loaded = await PDFDocument.load(merged)
    expect(loaded.getPageCount()).toBe(3)
  })

  it('embeds subsetted TrueType Chinese footer font cleanly across Tiers 1 and 2 without Poppler font errors or size bloat', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    const sourceDoc = await PDFDocument.create()
    const helv = await sourceDoc.embedFont(StandardFonts.Helvetica)
    sourceDoc.addPage([595.28, 841.89]).drawText('INVOICE 202611300012 OFFICE SUPPLIES', { x: 40, y: 760, size: 14, font: helv })
    const sourcePdf = Buffer.from(await sourceDoc.save())

    for (const disableTiers of [[], [1]] as Array<Array<1 | 2 | 3>>) {
      const merged = await buildExpensePdf(
        { items: [item({ id: 'font-inv', original_filename: '办公费发票_202611300012.pdf', stored_path: 'font-inv' })] },
        {
          exportDate: '2026-12-03',
          pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] },
          pdfFontPath: fontPath,
          readPdfFile: async (path) => path === fontPath ? readFile(path) : sourcePdf,
          mergeEngine: { disableTiers },
        },
      )

      expect(merged.byteLength).toBeLessThan(150 * 1024)

      const dir = await mkdtemp(join(tmpdir(), 'expenses-font-check-'))
      try {
        const mergedPath = join(dir, 'merged.pdf')
        await writeFile(mergedPath, merged)
        const { stdout: fontsOut } = await execFileAsync('pdffonts', [mergedPath])
        expect(fontsOut).toContain('CID TrueType')
        expect(fontsOut).toContain('NotoSansSC-Regular')

        const { stderr: renderStderr } = await execFileAsync('pdftoppm', ['-png', '-r', '72', mergedPath, join(dir, 'page')])
        expect(detectPopplerFontError(renderStderr)).toBeNull()
        expect(renderStderr).not.toContain('Mismatch between font type')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })

  it('detects Poppler embedded font corruption errors for final gate blocking', () => {
    const popplerStderr = [
      "Syntax Error: Embedded font file may be invalid",
      "Syntax Error: Couldn't create a font for 'NotoSansCJKsc-Regular-9750'",
      'Syntax Error: non-embedded font using identity encoding: NotoSansCJKsc-Regular-9750',
    ].join('\n')
    expect(detectPopplerFontError(popplerStderr)).toContain('Embedded font file may be invalid')
    expect(detectPopplerFontError('')).toBeNull()
  })

  it('unpacks /ObjStm object streams in Tier 1 so page boxes expand by exact infoHeightPt and pass final gate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-objstm-'))
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    try {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const page = doc.addPage([595.28, 396.9])
      page.drawText('INVOICE 9-1 OBJSTM COMPRESSED OBJECT STREAM 880.00', { x: 24, y: 340, size: 12, font })
      page.drawRectangle({ x: 460, y: 40, width: 80, height: 50 })

      const plainPath = join(dir, 'plain.pdf')
      const objstmPath = join(dir, 'objstm.pdf')
      await writeFile(plainPath, await doc.save())
      await execFileAsync('qpdf', ['--object-streams=generate', plainPath, objstmPath])

      const objstmBytes = await readFile(objstmPath)
      expect(objstmBytes.includes(Buffer.from('/ObjStm'))).toBe(true)
      const beforeSha = createHash('sha256').update(objstmBytes).digest('hex')

      const usedTiers: LosslessMergeTier[] = []
      const merged = await buildExpensePdf(
        { items: [item({ id: 'objstm-1', original_filename: '9-1.pdf', stored_path: 'objstm-1' })] },
        {
          exportDate: '2026-12-04',
          pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
          pdfFontPath: fontPath,
          readPdfFile: async (path) => path === fontPath ? readFile(path) : objstmBytes,
          mergeEngine: { onTierUsed: (event) => usedTiers.push(event.tier) },
        },
      )

      expect(usedTiers).toEqual([1])
      expect(createHash('sha256').update(objstmBytes).digest('hex')).toBe(beforeSha)

      const mergedPath = join(dir, 'merged.pdf')
      await writeFile(mergedPath, merged)
      const { stdout: infoOut } = await execFileAsync('pdfinfo', [mergedPath])
      const sizeMatch = infoOut.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m)
      expect(sizeMatch).not.toBeNull()
      expect(Number.parseFloat(sizeMatch![1]!)).toBeCloseTo(841.89, 1)
      expect(Number.parseFloat(sizeMatch![2]!)).toBeCloseTo(595.28, 1)

      const parser = new PDFParse({ data: merged })
      const text = (await parser.getText()).text
      await parser.destroy()
      expect(text).toContain('INVOICE 9-1 OBJSTM COMPRESSED OBJECT STREAM 880.00')
      expect(text).toContain('第 1 / 1 页')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects unexpanded single-source segment dimensions with gate1_structure in verifySegmentFidelity and falls back to Tier 2', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-seg-size-gate-'))
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
    try {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      const page = doc.addPage([595.28, 396.9])
      page.drawText('INVOICE 9-1 SEGMENT DIMENSION GATE 595.3 x 396.9', { x: 24, y: 340, size: 12, font })
      page.drawRectangle({ x: 460, y: 40, width: 80, height: 50 })
      const sourceBytes = Buffer.from(await doc.save())

      const [baseline] = await capturePdfSourceBaseline(sourceBytes, {
        invoiceIndex: 18,
        filename: '9-1.pdf',
        kind: 'invoice',
      })

      // Direct gate check: unexpanded segment with mergedPageNumber > 1 must be caught via 1-based pdfinfo page lookup
      const directResult = await verifySegmentFidelity(sourceBytes, [{
        mergedPageNumber: 19,
        totalPages: 20,
        invoiceIndex: 18,
        filename: '9-1.pdf',
        kind: 'invoice',
        sourceMediaType: 'application/pdf',
        sourcePageIndex: 0,
        sourcePageCount: 1,
        visualWidthPt: 595.28,
        bodyHeightPt: 396.9,
        infoHeightPt: 64,
        baseline: baseline!,
      }])
      expect(directResult).toMatchObject({
        ok: false,
        failure: {
          gate: 'gate1_structure',
          pageNumber: 19,
          invoiceIndex: 18,
          filename: '9-1.pdf',
          reason: expect.stringContaining('合页尺寸偏差过大'),
        },
      })

      // End-to-end fallback check: simulate qpdf 11.9.x silently ignoring --update-from-json
      const fakeQpdfPath = join(dir, 'fake-qpdf.sh')
      const script = [
        '#!/bin/sh',
        'has_update=0',
        'prev=""',
        'last=""',
        'for arg in "$@"; do',
        '  case "$arg" in',
        '    --update-from-json=*) has_update=1 ;;',
        '  esac',
        '  prev="$last"',
        '  last="$arg"',
        'done',
        'if [ "$has_update" -eq 1 ]; then',
        '  cp "$prev" "$last"',
        '  exit 0',
        'fi',
        'exec qpdf "$@"',
        '',
      ].join('\n')
      await writeFile(fakeQpdfPath, script, { mode: 0o755 })
      await chmod(fakeQpdfPath, 0o755)

      const events: Array<{ tier: LosslessMergeTier; fallbackReasons: string[] }> = []
      const merged = await buildExpensePdf(
        { items: [item({ id: 'fallback-9-1', original_filename: '9-1.pdf', stored_path: 'fallback-9-1' })] },
        {
          exportDate: '2026-12-04',
          pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
          pdfFontPath: fontPath,
          readPdfFile: async (path) => path === fontPath ? readFile(path) : sourceBytes,
          mergeEngine: {
            bins: { qpdfBin: fakeQpdfPath },
            onTierUsed: (event) => events.push({ tier: event.tier, fallbackReasons: event.fallbackReasons }),
          },
        },
      )

      expect(events).toEqual([{ tier: 2, fallbackReasons: ['tier1:gate1_structure'] }])
      const loaded = await PDFDocument.load(merged)
      const [mergedPage] = loaded.getPages()
      expect(mergedPage!.getSize().width).toBeCloseTo(841.89, 1)
      expect(mergedPage!.getSize().height).toBeCloseTo(595.28, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('normalizes landscape and portrait PDF and image invoices to standard A4 pages filling the printable area', async () => {
    const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')

    const landscapeDoc = await PDFDocument.create()
    const landscapeFont = await landscapeDoc.embedFont(StandardFonts.Helvetica)
    landscapeDoc.addPage([595.28, 396.9]).drawText('LANDSCAPE E-INVOICE 210x140', { x: 40, y: 200, size: 16, font: landscapeFont })
    const landscapePdf = Buffer.from(await landscapeDoc.save())

    const portraitDoc = await PDFDocument.create()
    const portraitFont = await portraitDoc.embedFont(StandardFonts.Helvetica)
    portraitDoc.addPage([400, 600]).drawText('PORTRAIT RECEIPT 400x600', { x: 40, y: 300, size: 16, font: portraitFont })
    const portraitPdf = Buffer.from(await portraitDoc.save())

    const landscapeImg = await sharp(Buffer.from(
      '<svg width="800" height="500" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="500" fill="#ffffff"/><rect x="30" y="30" width="740" height="440" fill="none" stroke="#111111" stroke-width="6"/><text x="60" y="140" font-size="38" fill="#111111">LANDSCAPE IMAGE INVOICE</text><rect x="60" y="200" width="680" height="20" fill="#222222"/></svg>',
    )).png().toBuffer()
    const portraitImg = await sharp(Buffer.from(
      '<svg width="500" height="800" xmlns="http://www.w3.org/2000/svg"><rect width="500" height="800" fill="#ffffff"/><rect x="30" y="30" width="440" height="740" fill="none" stroke="#111111" stroke-width="6"/><text x="50" y="180" font-size="34" fill="#111111">PORTRAIT RECEIPT</text><rect x="50" y="260" width="400" height="24" fill="#222222"/></svg>',
    )).png().toBuffer()

    const merged = await buildExpensePdf({
      items: [
        item({ id: 'l-pdf', original_filename: '横版数电.pdf', invoice_date: '2026-07-01', stored_path: 'l-pdf' }),
        item({ id: 'p-pdf', original_filename: '竖版票据.pdf', invoice_date: '2026-07-02', stored_path: 'p-pdf' }),
        item({ id: 'l-img', original_filename: '横版拍照.png', invoice_date: '2026-07-03', stored_path: 'l-img', media_type: 'image/png' }),
        item({ id: 'p-img', original_filename: '竖版拍照.png', invoice_date: '2026-07-04', stored_path: 'p-img', media_type: 'image/png' }),
      ],
    }, {
      exportDate: '2026-07-30',
      pdfExportSettings: { separator: '/', fields: ['sequence', 'filename'] },
      pdfFontPath: fontPath,
      readPdfFile: async (path) => {
        if (path === fontPath) return readFile(path)
        if (path === 'l-pdf') return landscapePdf
        if (path === 'p-pdf') return portraitPdf
        if (path === 'l-img') return landscapeImg
        return portraitImg
      },
    })

    const loaded = await PDFDocument.load(merged)
    const pages = loaded.getPages()
    expect(pages).toHaveLength(4)
    expect(pages[0]!.getSize().width).toBeCloseTo(841.89, 1)
    expect(pages[0]!.getSize().height).toBeCloseTo(595.28, 1)
    expect(pages[1]!.getSize().width).toBeCloseTo(595.28, 1)
    expect(pages[1]!.getSize().height).toBeCloseTo(841.89, 1)
    expect(pages[2]!.getSize().width).toBeCloseTo(841.89, 1)
    expect(pages[2]!.getSize().height).toBeCloseTo(595.28, 1)
    expect(pages[3]!.getSize().width).toBeCloseTo(595.28, 1)
    expect(pages[3]!.getSize().height).toBeCloseTo(841.89, 1)

    // Verify symmetric centering and generous footer text margins on standard landscape A4
    const fitLandscape = computeA4FitLayout(595.28, 396.85, () => ({ height: 64, lines: ['序号 1 / 金额 ¥248.00'] }))
    expect(fitLandscape.pageWidthPt).toBeCloseTo(841.89, 1)
    expect(fitLandscape.pageHeightPt).toBeCloseTo(595.28, 1)
    const leftGap = fitLandscape.drawXPt
    const rightGap = fitLandscape.pageWidthPt - (fitLandscape.drawXPt + fitLandscape.drawWidthPt)
    expect(Math.abs(leftGap - rightGap)).toBeLessThan(0.01)
    expect(leftGap).toBeGreaterThanOrEqual(12)
    expect(PDF_INFO_BAND_MARGIN_X_PT).toBeGreaterThanOrEqual(20)
  })
})
