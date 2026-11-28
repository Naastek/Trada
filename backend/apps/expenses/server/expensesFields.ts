import { invoiceGroupLabel, type InvoiceApprovalGroup } from './invoiceApprovalGroups.js'
import fontkit from '@pdf-lib/fontkit'
import ExcelJS from 'exceljs'
import express from 'express'
import multer from 'multer'
import { createHash,randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat,mkdir,realpath,rm } from 'node:fs/promises'
import { basename,isAbsolute,join,relative,resolve } from 'node:path'
import { PDFDocument,rgb,type PDFFont,type PDFPage } from 'pdf-lib'
import sharp from 'sharp'

import { hasValidInternalPlatformToken,INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'

import { HttpError } from './httpError.js'
import { sortInvoicesByIssueDate } from './invoiceDate.js'
import { InvalidPdfError } from './pdfTextExtractor.js'
import { isRailwayElectronicTicketText } from './railwayTicket.js'
import { type BatchException,type BatchItem,type BatchItemForExport,type PdfExportField,type PdfExportSettings } from './repository.js'
import { REVIEW_DIR,UNREADABLE_DIR,type ClassificationResult } from './ruleEngine.js'

export const MAX_REQUEST_UPLOAD_BYTES = 48 * 1024 * 1024
export const FEISHU_PDF_IMAGE_COMPRESSION = { maxDimension: 2000, jpegQuality: 78 } as const
export const FEISHU_PDF_TARGET_BYTES = 24 * 1024 * 1024
export const FEISHU_PDF_COMPRESSION_PROFILES = [
  FEISHU_PDF_IMAGE_COMPRESSION,
  { maxDimension: 1600, jpegQuality: 68 },
  { maxDimension: 1200, jpegQuality: 58 },
] as const
export const sharedAuditActions = new Set([
  'category_saved',
  'category_deleted',
  'category_override_reset',
  'item_type_saved',
  'item_type_moved',
  'item_type_deleted',
  'item_type_override_reset',
  'custom_rules_imported',
  'rules_backup_imported',
  'pending_items_reclassified',
  'pending_amounts_recognized',
  'pdf_export_settings_updated',
])

export function requireInternalToken(request: express.Request, token: string) { if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), token)) throw new HttpError(401, '内部接口认证失败') }
export function stringParam(request: express.Request, key: string) { const value = request.params[key]; return Array.isArray(value) ? value[0] ?? '' : value ?? '' }
export function isPlainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
export async function validateFeishuMappingTarget(authUserId: string, input: { platformAuthBaseUrl?: string; cookieHeader?: string; fetchImpl?: typeof fetch }) {
  if (!input.platformAuthBaseUrl) throw new HttpError(503, 'PassAuth 目标账号校验未配置')
  let response: Response
  try {
    response = await (input.fetchImpl ?? fetch)(new URL('/api/passauth/accounts', input.platformAuthBaseUrl), { signal: AbortSignal.timeout(5_000), headers: { accept: 'application/json', cookie: input.cookieHeader ?? '' } })
  } catch { throw new HttpError(503, '暂时无法向 PassAuth 校验目标账号') }
  if (!response.ok) throw new HttpError(response.status === 401 || response.status === 403 ? response.status : 503, 'PassAuth 拒绝了目标账号校验')
  const body = await response.json().catch(() => null) as { accounts?: Array<{ id?: unknown; status?: unknown; isPlatformAdmin?: unknown; grants?: Array<{ moduleKey?: unknown; enabled?: unknown }> }> } | null
  const account = body?.accounts?.find((entry) => entry.id === authUserId)
  if (!account || account.status !== 'active') throw new HttpError(400, '请选择有效的 Trada 用户')
  const expensesEnabled = account.isPlatformAdmin === true || account.grants?.some((grant) => grant.moduleKey === 'expenses' && grant.enabled === true) === true
  if (!expensesEnabled) throw new HttpError(400, '目标 Trada 用户尚未开通 Expenses')
}
export function shouldRecover(request: express.Request, status: number) { return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({ method: request.method, accept: request.get('accept'), secFetchDest: request.get('sec-fetch-dest'), requestedWith: request.get('x-requested-with') }) }
export function download(response: express.Response, filename: string, payload: unknown) { response.type('application/json; charset=utf-8'); response.attachment(filename); response.send(`${JSON.stringify(payload, null, 2)}\n`) }
export function sanitizeFilename(filename: string) {
  const decoded = Buffer.from(filename, 'latin1').toString('utf8')
  const clean = basename((decoded.includes('�') ? filename : decoded).replace(/[\\/\0]/g, '')).trim()
  return clean || 'upload.pdf'
}
export function requireReviewForTruncatedScan(classified: ClassificationResult, extraction: { truncated: boolean; pagesTotal: number; pagesProcessed: number }) {
  if (!extraction.truncated) return classified
  return { ...classified, category: REVIEW_DIR, status: '待确认', confidence: '低', candidates: [...new Set([...classified.candidates, classified.category].filter((category) => category !== REVIEW_DIR && category !== UNREADABLE_DIR))], reason: `扫描 PDF 共 ${extraction.pagesTotal} 页，仅识别前 ${extraction.pagesProcessed} 页，需要人工确认` }
}
export const MAX_STORED_FILENAME_BYTES = 200
export function truncateUtf8(value: string, maxBytes: number) {
  let result = ''
  for (const character of value) {
    if (Buffer.byteLength(result + character) > maxBytes) break
    result += character
  }
  return result
}
export function storedFilename(filename: string) {
  if (Buffer.byteLength(filename) <= MAX_STORED_FILENAME_BYTES) return filename
  const dot = filename.lastIndexOf('.')
  const extension = dot > 0 ? filename.slice(dot) : ''
  const safeExtension = Buffer.byteLength(extension) < MAX_STORED_FILENAME_BYTES ? extension : truncateUtf8(extension, Math.floor(MAX_STORED_FILENAME_BYTES / 2))
  return `${truncateUtf8(dot > 0 ? filename.slice(0, dot) : filename, MAX_STORED_FILENAME_BYTES - Buffer.byteLength(safeExtension))}${safeExtension}` || 'upload.pdf'
}
export function isPathInside(root: string, target: string) {
  const path = relative(root, target)
  return Boolean(path) && !path.startsWith('..') && !isAbsolute(path)
}
export async function removeStoredBatchFiles(paths: string[], storageDir: string) {
  const root = resolve(storageDir)
  const resolvedRoot = await realpath(root).catch(() => root)
  const files = await Promise.all(paths.map(async (storedPath) => {
    const target = resolve(storedPath)
    const info = await lstat(target).catch(() => undefined)
    if (!info) return undefined
    if (!isPathInside(root, target)) throw new HttpError(409, '该报销批次包含当前存储目录外的文件，无法安全删除；请恢复原存储目录后重试。')
    const parent = await realpath(resolve(target, '..')).catch(() => undefined)
    if (!parent || !isPathInside(resolvedRoot, parent)) throw new HttpError(409, '该报销批次包含当前存储目录外的文件，无法安全删除；请恢复原存储目录后重试。')
    return { target, info }
  }))
  await Promise.all(files.flatMap((file) => file && (file.info.isFile() || file.info.isSymbolicLink()) ? [rm(file.target, { force: true })] : []))
}
export function isItineraryResult(result: { matched_keywords: string[] }, text = '') {
  const evidence = text.normalize('NFKC').replace(/\s+/gu, '')
  if (isRailwayElectronicTicketText(text)) return false
  return result.matched_keywords.includes('行程单') || evidence.includes('行程单')
}
export function assertBatchUploadTotalSize(files: ReadonlyArray<{ size: number }>) {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_REQUEST_UPLOAD_BYTES) throw new HttpError(400, '本次上传总大小超过 48 MiB，请拆分为多次上传。')
}
export function batchUploadFiles(request: express.Request): Express.Multer.File[] { return Array.isArray(request.files) ? request.files : [] }
export async function removeBatchUploadFiles(files: ReadonlyArray<Express.Multer.File | { path: string }>) { await Promise.all(files.map((file) => rm(file.path, { force: true }))) }
export function createBatchUpload(storageDir: string, maxTotalBytes = MAX_REQUEST_UPLOAD_BYTES, maxFiles = 100) {
  return multer({
    storage: {
      _handleFile(request, file, callback) {
        const incomingDir = join(storageDir, stringParam(request, 'id'), '.incoming')
        mkdir(incomingDir, { recursive: true }).then(
          () => {
            const path = join(incomingDir, randomUUID())
            const output = createWriteStream(path, { flags: 'wx' })
            let complete = false
            let size = 0
            const fail = (error: Error) => {
              if (complete) return
              complete = true
              file.stream.unpipe(output)
              output.destroy()
              rm(path, { force: true }).finally(() => callback(error))
            }
            output.on('error', (error) => fail(error))
            output.on('finish', () => {
              if (complete) return
              complete = true
              callback(null, { destination: incomingDir, filename: basename(path), path, size })
            })
            file.stream.on('data', (chunk: Buffer) => {
              size += chunk.length
              const total = ((request as express.Request & { expensesUploadBytes?: number }).expensesUploadBytes ?? 0) + chunk.length
              ;(request as express.Request & { expensesUploadBytes?: number }).expensesUploadBytes = total
              if (total > maxTotalBytes) {
                const error = new HttpError(400, '本次上传总大小超过 48 MiB，请拆分为多次上传。')
                file.stream.destroy(error)
                fail(error)
              }
            })
            file.stream.on('error', (error) => { if (!complete) fail(error) })
            file.stream.pipe(output)
          },
          (error: unknown) => callback(error instanceof Error ? error : new Error('无法创建上传临时目录')),
        )
      },
      _removeFile(_request, file, callback) { rm(file.path, { force: true }).then(() => callback(null), callback) },
    },
    limits: { fileSize: 15 * 1024 * 1024, files: maxFiles },
  })
}
type StoredMediaType = 'application/pdf' | 'image/jpeg' | 'image/png'
export function storedMediaType(data: Buffer, filename: string): StoredMediaType {
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (/\.pdf$/iu.test(filename)) throw new InvalidPdfError(filename)
  throw new HttpError(400, `仅支持 PDF、JPG 或 PNG 文件：${filename}`)
}
export function exportRows<T extends BatchItem>(items: T[]) { return items.filter((item) => item.kind === 'invoice' && !item.paired_item_id) }
export function assertNoOpenBatchExceptions(exceptions: BatchException[]) {
  const openExceptionCount = exceptions.filter((exception) => exception.status === 'open').length
  if (openExceptionCount) throw new HttpError(400, `还有 ${openExceptionCount} 项未处理，请先在分类审核中处理完所有异常再导出。`)
}
export function assertNoDuplicateInvoices(items: BatchItem[]) {
  const duplicateItems = exportRows(items).filter((item) => item.duplicate_warning)
  const parent = new Map<string, string>()
  const find = (id: string): string => { const next = parent.get(id) ?? id; if (next === id) return id; const root = find(next); parent.set(id, root); return root }
  const involved = new Set<string>()
  for (const item of duplicateItems) {
    const warning = item.duplicate_warning
    if (!warning) continue
    const originalId = warning.duplicate_of_item_id
    const itemRoot = find(item.id); const originalRoot = find(originalId)
    parent.set(item.id, itemRoot); parent.set(originalId, originalRoot)
    if (itemRoot !== originalRoot) parent.set(itemRoot, originalRoot)
    involved.add(item.id); involved.add(originalId)
  }
  const duplicateGroupCount = new Set([...involved].map(find)).size
  if (duplicateGroupCount) throw new HttpError(400, `还有 ${duplicateGroupCount} 组疑似重复票据，请在分类审核中每组只保留一张后再导出。`)
}
export function assertBatchInformationConfirmed(items: BatchItem[]) {
  const unconfirmed = exportRows(items).filter((item) => item.requires_manual_review && !item.information_confirmed)
  if (unconfirmed.length) throw new HttpError(400, `还有 ${unconfirmed.length} 张图片票据未人工确认，请核对分类和金额后再导出。`)
  const missingAmounts = exportRows(items).filter((item) => item.amount_cents === null)
  if (missingAmounts.length) throw new HttpError(400, `还有 ${missingAmounts.length} 张发票未填写金额，请补充后再导出。`)
  const missingTaxAmounts = exportRows(items).filter((item) => item.invoice_type === '增值税专用发票' && item.tax_amount_cents === null)
  if (missingTaxAmounts.length) throw new HttpError(400, `还有 ${missingTaxAmounts.length} 张增值税专用发票未填写税额，请核对后再导出。`)
}
export const PDF_INFO_DEFAULT_MAX_CHARS = 28
export const PDF_INFO_NOTE_MAX_CHARS = 100
export function compactLabel(value: string, max = PDF_INFO_DEFAULT_MAX_CHARS) { const clean = value.replace(/\s+/g, ' ').trim(); return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean }
export function wrapPdfText(font: PDFFont, text: string, fontSize: number, maxWidth: number) {
  const lines: string[] = []
  let current = ''
  for (const character of text.replace(/\s+/g, ' ').trim()) {
    const candidate = `${current}${character}`
    if (current && font.widthOfTextAtSize(candidate, fontSize) > maxWidth) {
      lines.push(current.trim())
      current = character
    } else {
      current = candidate
    }
  }
  if (current.trim()) lines.push(current.trim())
  return lines
}
export function reimbursementDate(now: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
export function pdfExportSettingsRevision(settings: PdfExportSettings) {
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex')
}
export function cornerText(field: PdfExportField, item: BatchItem, exportDate: string, index: number) {
  const values: Record<PdfExportField, string> = {
    sequence: `序号 ${index + 1}`,
    reimbursement_date: `报销日期 ${exportDate}`,
    category: `类目 ${compactLabel(item.classification_category ?? '待确认')}`,
    amount: item.amount_cents === null ? '金额 待补充' : `金额 ¥${(item.amount_cents / 100).toFixed(2)}`,
    filename: `文件 ${compactLabel(item.original_filename, PDF_INFO_DEFAULT_MAX_CHARS)}`,
    note: `备注 ${compactLabel(item.note || '无', PDF_INFO_NOTE_MAX_CHARS)}`,
  }
  return values[field]
}
export function pdfInfoLayout(font: PDFFont, config: PdfExportSettings, exportDate: string, item: BatchItem, index: number, pageWidth: number) {
  const margin = 14
  const text = config.fields.map((field) => cornerText(field, item, exportDate, index)).join(` ${config.separator} `)
  const lines = text ? wrapPdfText(font, text, 8, Math.max(40, pageWidth - margin * 2)) : ['未配置信息项']
  return { height: Math.max(64, 38 + lines.length * 11), lines }
}
export function drawPdfInfoBand(page: PDFPage, font: PDFFont, height: number, lines: string[]) {
  const margin = 14
  page.drawRectangle({ x: 0, y: 0, width: page.getWidth(), height, color: rgb(0.965, 0.976, 0.972) })
  page.drawLine({ start: { x: 0, y: height }, end: { x: page.getWidth(), y: height }, thickness: 0.7, color: rgb(0.72, 0.78, 0.75) })
  page.drawText('发票信息', { x: margin, y: height - 18, size: 8, font, color: rgb(0.18, 0.34, 0.28) })
  lines.forEach((line, lineIndex) => page.drawText(line, { x: margin, y: height - 34 - lineIndex * 11, size: 8, font, color: rgb(0.08, 0.16, 0.13) }))
}

export async function buildExpenseWorkbook(detail: { items: BatchItemForExport[]; batch?: { invoiceApprovalGroups?: InvoiceApprovalGroup[] } }) {
  const groups = detail.batch?.invoiceApprovalGroups ?? []
  const groupByItem = new Map(groups.flatMap((group, index) => group.itemIds.map((id) => [id, {
    group: invoiceGroupLabel(index), approval: Object.values(group.bindings).map((binding) => binding.label).join('、'),
  }] as const)))
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('报销台账')
  sheet.columns = [
    { header: '序号', key: 'number', width: 10 },
    { header: '开票日期', key: 'invoiceDate', width: 14, style: { numFmt: 'yyyy-mm-dd' } },
    { header: '发票名称', key: 'filename', width: 42 },
    { header: '归属的报销类目', key: 'category', width: 24 },
    { header: '金额', key: 'amount', width: 16, style: { numFmt: '¥#,##0.00' } },
    { header: '发票类型', key: 'invoiceType', width: 20 },
    { header: '税额', key: 'taxAmount', width: 16, style: { numFmt: '¥#,##0.00' } },
    { header: '备注', key: 'note', width: 42 },
    ...(groups.length ? [{ header: '发票组', key: 'group', width: 16 }, { header: '关联审批', key: 'approval', width: 36 }] : []),
  ]
  sortInvoicesByIssueDate(exportRows(detail.items)).forEach((item, index) => sheet.addRow({
    number: index + 1,
    invoiceDate: item.invoice_date ? new Date(`${item.invoice_date}T00:00:00.000Z`) : null,
    filename: item.original_filename,
    category: item.classification_category ?? '',
    amount: item.amount_cents === null ? null : item.amount_cents / 100,
    invoiceType: item.invoice_type,
    taxAmount: item.tax_amount_cents === null ? null : item.tax_amount_cents / 100,
    note: item.note,
    ...groupByItem.get(item.id),
  }))
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: 'A1', to: groups.length ? 'J1' : 'H1' }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

interface ExpensePdfBuildOptions {
  exportDate: string
  pdfExportSettings: PdfExportSettings
  pdfFontPath: string
  readPdfFile: (path: string) => Promise<Buffer>
  imageCompression?: { maxDimension: number; jpegQuality: number }
}

export async function buildExpensePdf(detail: { items: BatchItemForExport[] }, options: ExpensePdfBuildOptions) {
  const output = await PDFDocument.create()
  output.registerFontkit(fontkit)
  let annotationFont: PDFFont
  try { annotationFont = await output.embedFont(await options.readPdfFile(options.pdfFontPath), { subset: false }) }
  catch { throw new HttpError(503, 'PDF 中文标注字体不可用，请检查 Expenses 字体资源。') }
  const pairedItineraries = new Map<string, BatchItemForExport[]>()
  for (const itinerary of detail.items.filter((item) => item.paired_item_id)) {
    const entries = pairedItineraries.get(itinerary.paired_item_id!) ?? []
    entries.push(itinerary)
    pairedItineraries.set(itinerary.paired_item_id!, entries)
  }
  for (const [index, item] of sortInvoicesByIssueDate(exportRows(detail.items)).entries()) {
    for (const source of [item, ...(pairedItineraries.get(item.id) ?? [])]) {
      const sourceData = await options.readPdfFile(source.stored_path)
      let pages: Array<{ page: PDFPage; infoHeight: number; infoLines: string[] }>
      if (source.media_type === 'application/pdf') {
        let sourcePdf: PDFDocument
        try { sourcePdf = await PDFDocument.load(sourceData) } catch { throw new HttpError(400, `文件不是有效 PDF：${source.original_filename}`) }
        pages = []
        for (const sourcePage of sourcePdf.getPages()) {
          const { width, height } = sourcePage.getSize()
          const info = pdfInfoLayout(annotationFont, options.pdfExportSettings, options.exportDate, item, index, width)
          const page = output.addPage([width, height + info.height])
          if (sourcePage.node.Contents()) {
            const embeddedPage = await output.embedPage(sourcePage)
            page.drawPage(embeddedPage, { x: 0, y: info.height, width, height })
          }
          pages.push({ page, infoHeight: info.height, infoLines: info.lines })
        }
      } else {
        const imagePipeline = sharp(sourceData, { limitInputPixels: 40_000_000 }).rotate()
        const normalizedImage = options.imageCompression
          ? await imagePipeline
              .resize({ width: options.imageCompression.maxDimension, height: options.imageCompression.maxDimension, fit: 'inside', withoutEnlargement: true })
              .flatten({ background: '#ffffff' })
              .jpeg({ quality: options.imageCompression.jpegQuality, mozjpeg: true })
              .toBuffer()
          : source.media_type === 'image/png'
            ? await imagePipeline.png().toBuffer()
            : await imagePipeline.jpeg({ quality: 92 }).toBuffer()
        const image = options.imageCompression || source.media_type === 'image/jpeg'
          ? await output.embedJpg(normalizedImage)
          : await output.embedPng(normalizedImage)
        const maxWidth = 595.28; const maxHeight = 841.89
        const scale = Math.min(maxWidth / image.width, maxHeight / image.height)
        const contentWidth = image.width * scale; const contentHeight = image.height * scale
        const info = pdfInfoLayout(annotationFont, options.pdfExportSettings, options.exportDate, item, index, contentWidth)
        const page = output.addPage([contentWidth, contentHeight + info.height])
        page.drawImage(image, { x: 0, y: info.height, width: contentWidth, height: contentHeight })
        pages = [{ page, infoHeight: info.height, infoLines: info.lines }]
      }
      for (const { page, infoHeight, infoLines } of pages) drawPdfInfoBand(page, annotationFont, infoHeight, infoLines)
    }
  }
  return Buffer.from(await output.save())
}

export async function buildFeishuExpensePdf(detail: { items: BatchItemForExport[] }, options: Omit<ExpensePdfBuildOptions, 'imageCompression'>) {
  const hasCompressibleImages = detail.items.some((item) => item.media_type !== 'application/pdf')
  for (const imageCompression of FEISHU_PDF_COMPRESSION_PROFILES) {
    const pdf = await buildExpensePdf(detail, { ...options, imageCompression })
    if (pdf.byteLength <= FEISHU_PDF_TARGET_BYTES) return pdf
    if (!hasCompressibleImages) break
  }
  throw new HttpError(413, '报销附件压缩后仍然过大，请拆分报销批次或压缩原图后重试')
}
