import { invoiceGroupLabel, type InvoiceApprovalGroup } from './invoiceApprovalGroups.js'
import fontkit from '@pdf-lib/fontkit'
import ExcelJS from 'exceljs'
import express from 'express'
import multer from 'multer'
import { createHash,randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat,mkdir,realpath,rm } from 'node:fs/promises'
import { basename,extname,isAbsolute,join,relative,resolve } from 'node:path'
import { PDFDocument,rgb,type PDFFont,type PDFPage } from 'pdf-lib'
import sharp from 'sharp'

import { hasValidInternalPlatformToken,INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'

import { HttpError } from './httpError.js'
import { sortInvoicesByIssueDate } from './invoiceDate.js'
import { assemblePdfSegmentsLossless, buildLosslessPdfSegment, computeA4FitLayout, countPdfPagesLossless, embedSubsettedAnnotationFont, type PdfMergeEngineOptions } from './pdfLosslessMerge.js'
import { captureImageSourceBaseline, capturePdfSourceBaseline, inMemoryPlaceholderBaselines, verifyFinalMergedExpensePdf, type ExpectedMergedPage } from './pdfMergeFinalGate.js'
import { InvalidPdfError } from './pdfTextExtractor.js'
import { PDF_SAFE_FONT_FEATURES } from './pdfTextUtils.js'
import { isRailwayElectronicTicketText } from './railwayTicket.js'
import { type AttachmentMediaType,type BatchAttachmentForExport,type BatchException,type BatchItem,type BatchItemForExport,type InvoiceMediaType,type PdfExportField,type PdfExportSettings } from './repository.js'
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
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
function isZipContainer(data: Buffer) {
  return data.length >= 4
    && data[0] === 0x50
    && data[1] === 0x4b
    && ((data[2] === 0x03 && data[3] === 0x04) || (data[2] === 0x05 && data[3] === 0x06) || (data[2] === 0x07 && data[3] === 0x08))
}
function isPlainTextBuffer(data: Buffer) {
  return !data.includes(0x00)
}
export function storedMediaType(data: Buffer, filename: string): InvoiceMediaType {
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (/\.pdf$/iu.test(filename)) throw new InvalidPdfError(filename)
  throw new HttpError(400, `仅支持 PDF、JPG 或 PNG 文件：${filename}`)
}
export function storedAttachmentMediaType(data: Buffer, filename: string): AttachmentMediaType {
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  const extension = extname(filename).toLowerCase()
  if (extension === '.pdf') throw new InvalidPdfError(filename)
  if (extension === '.jpg' || extension === '.jpeg' || extension === '.png') {
    throw new HttpError(400, `文件内容与图片格式不匹配：${filename}`)
  }
  if (extension === '.docx') {
    if (!isZipContainer(data)) throw new HttpError(400, `文件内容不是有效的 DOCX 文档：${filename}`)
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (extension === '.xlsx') {
    if (!isZipContainer(data)) throw new HttpError(400, `文件内容不是有效的 XLSX 表格：${filename}`)
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  if (extension === '.zip') {
    if (!isZipContainer(data)) throw new HttpError(400, `文件内容不是有效的 ZIP 压缩包：${filename}`)
    return 'application/zip'
  }
  if (extension === '.doc') {
    if (data.length < OLE2_MAGIC.length || !data.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) {
      throw new HttpError(400, `文件内容不是有效的 DOC 文档：${filename}`)
    }
    return 'application/msword'
  }
  if (extension === '.xls') {
    if (data.length < OLE2_MAGIC.length || !data.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) {
      throw new HttpError(400, `文件内容不是有效的 XLS 表格：${filename}`)
    }
    return 'application/vnd.ms-excel'
  }
  if (extension === '.csv') {
    if (!isPlainTextBuffer(data)) throw new HttpError(400, `文件内容不是有效的 CSV 文本：${filename}`)
    return 'text/csv'
  }
  if (extension === '.txt') {
    if (!isPlainTextBuffer(data)) throw new HttpError(400, `文件内容不是有效的 TXT 文本：${filename}`)
    return 'text/plain'
  }
  throw new HttpError(400, `仅支持 JPG、PNG、PDF、DOCX、DOC、XLSX、XLS、CSV、TXT、ZIP 文件：${filename}`)
}
export function isPdfMergeableMediaType(mediaType: AttachmentMediaType): mediaType is InvoiceMediaType {
  return mediaType === 'application/pdf' || mediaType === 'image/jpeg' || mediaType === 'image/png'
}
export function standaloneInvoiceAttachmentFilename(invoiceIndex: number, originalFilename: string, usedNames: Set<string>) {
  const prefix = `序号${String(invoiceIndex + 1).padStart(2, '0')}-`
  const baseCandidate = storedFilename(`${prefix}${originalFilename}`)
  if (!usedNames.has(baseCandidate)) {
    usedNames.add(baseCandidate)
    return baseCandidate
  }
  const dot = baseCandidate.lastIndexOf('.')
  const stem = dot > 0 ? baseCandidate.slice(0, dot) : baseCandidate
  const extension = dot > 0 ? baseCandidate.slice(dot) : ''
  for (let suffix = 2; ; suffix += 1) {
    const candidate = storedFilename(`${stem}(${suffix})${extension}`)
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate)
      return candidate
    }
  }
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
export const PDF_INFO_BAND_MARGIN_X_PT = 20

export function pdfInfoLayout(font: PDFFont, config: PdfExportSettings, exportDate: string, item: BatchItem, index: number, pageWidth: number) {
  const margin = PDF_INFO_BAND_MARGIN_X_PT
  const text = config.fields.map((field) => cornerText(field, item, exportDate, index)).join(` ${config.separator} `)
  const lines = text ? wrapPdfText(font, text, 8, Math.max(40, pageWidth - margin * 2)) : ['未配置信息项']
  return { height: Math.max(64, 38 + lines.length * 11), lines }
}
export function attachmentPdfInfoLayout(font: PDFFont, config: PdfExportSettings, item: BatchItem, index: number, attachment: Pick<BatchAttachmentForExport, 'original_filename'>, pageWidth: number) {
  const margin = PDF_INFO_BAND_MARGIN_X_PT
  const parts = [
    `序号 ${index + 1}`,
    `类目 ${compactLabel(item.classification_category ?? '待确认')}`,
    `对应发票 ${compactLabel(item.original_filename, PDF_INFO_DEFAULT_MAX_CHARS)}`,
    `附件 ${compactLabel(attachment.original_filename, PDF_INFO_DEFAULT_MAX_CHARS)}`,
  ]
  const lines = wrapPdfText(font, parts.join(` ${config.separator} `), 8, Math.max(40, pageWidth - margin * 2))
  return { height: Math.max(64, 38 + lines.length * 11), lines }
}
export function drawPdfInfoBand(
  page: PDFPage,
  font: PDFFont,
  height: number,
  lines: string[],
  options: { title?: string; pageNumber?: number; totalPages?: number; pageWidth?: number } = {},
) {
  const margin = PDF_INFO_BAND_MARGIN_X_PT
  const width = options.pageWidth ?? page.getWidth()
  const title = options.title ?? '发票信息'
  const pageLabel = options.pageNumber && options.totalPages ? `第 ${options.pageNumber} / ${options.totalPages} 页` : ''
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(0.965, 0.976, 0.972) })
  page.drawLine({ start: { x: 0, y: height }, end: { x: width, y: height }, thickness: 0.7, color: rgb(0.72, 0.78, 0.75) })
  if (pageLabel) {
    const titleWidth = font.widthOfTextAtSize(title, 8)
    const labelWidth = font.widthOfTextAtSize(pageLabel, 8)
    const rightX = width - margin - labelWidth
    if (rightX >= margin + titleWidth + 8) {
      page.drawText(title, { x: margin, y: height - 18, size: 8, font, color: rgb(0.18, 0.34, 0.28) })
      page.drawText(pageLabel, { x: rightX, y: height - 18, size: 8, font, color: rgb(0.18, 0.34, 0.28) })
    } else {
      page.drawText(`${title} · ${pageLabel}`, { x: margin, y: height - 18, size: 7, font, color: rgb(0.18, 0.34, 0.28) })
    }
  } else {
    page.drawText(title, { x: margin, y: height - 18, size: 8, font, color: rgb(0.18, 0.34, 0.28) })
  }
  lines.forEach((line, lineIndex) => page.drawText(line, { x: margin, y: height - 34 - lineIndex * 11, size: 8, font, color: rgb(0.08, 0.16, 0.13) }))
}

export interface PlannedPdfAttachment {
  attachment: BatchAttachmentForExport
  startPage: number
  endPage: number
  pageCount: number
}
export interface PlannedStandaloneAttachment {
  attachment: BatchAttachmentForExport
  invoiceIndex: number
  uploadFilename: string
}
export interface PlannedInvoicePdfLayout {
  itemId: string
  invoiceIndex: number
  invoiceStartPage: number
  invoiceEndPage: number
  mergedAttachments: PlannedPdfAttachment[]
  standaloneAttachments: PlannedStandaloneAttachment[]
}
export interface ExpensePdfPlan {
  totalPages: number
  byItemId: Map<string, PlannedInvoicePdfLayout>
  standaloneAttachments: PlannedStandaloneAttachment[]
}

function activeItemAttachmentsByItemId(attachments: BatchAttachmentForExport[] = []) {
  const map = new Map<string, BatchAttachmentForExport[]>()
  for (const attachment of attachments) {
    if (attachment.status !== 'active' || !attachment.batch_item_id) continue
    const list = map.get(attachment.batch_item_id) ?? []
    list.push(attachment)
    map.set(attachment.batch_item_id, list)
  }
  return map
}

function pairedItinerariesByItemId(items: BatchItemForExport[]) {
  const map = new Map<string, BatchItemForExport[]>()
  for (const itinerary of items.filter((item) => item.paired_item_id)) {
    const entries = map.get(itinerary.paired_item_id!) ?? []
    entries.push(itinerary)
    map.set(itinerary.paired_item_id!, entries)
  }
  return map
}

export function planStandaloneInvoiceAttachments(
  detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] },
): PlannedStandaloneAttachment[] {
  const sortedInvoices = sortInvoicesByIssueDate(exportRows(detail.items))
  const itemAttachments = activeItemAttachmentsByItemId(detail.attachments)
  const batchAttachments = (detail.attachments ?? []).filter((attachment) => attachment.status === 'active' && !attachment.batch_item_id)
  const usedNames = new Set<string>(['报销明细.xlsx', '报销附件.pdf', ...batchAttachments.map((attachment) => attachment.original_filename)])
  const standalone: PlannedStandaloneAttachment[] = []
  for (const [index, item] of sortedInvoices.entries()) {
    for (const attachment of itemAttachments.get(item.id) ?? []) {
      if (isPdfMergeableMediaType(attachment.media_type)) continue
      standalone.push({
        attachment,
        invoiceIndex: index,
        uploadFilename: standaloneInvoiceAttachmentFilename(index, attachment.original_filename, usedNames),
      })
    }
  }
  return standalone
}

export async function planExpensePdfPagination(
  detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] },
  readPdfFile: (path: string) => Promise<Buffer>,
  options: { bins?: PdfMergeEngineOptions['bins']; inMemoryOnly?: boolean } = {},
): Promise<ExpensePdfPlan> {
  const sortedInvoices = sortInvoicesByIssueDate(exportRows(detail.items))
  const pairedItineraries = pairedItinerariesByItemId(detail.items)
  const itemAttachments = activeItemAttachmentsByItemId(detail.attachments)
  const batchAttachments = (detail.attachments ?? []).filter((attachment) => attachment.status === 'active' && !attachment.batch_item_id)
  const usedNames = new Set<string>(['报销明细.xlsx', '报销附件.pdf', ...batchAttachments.map((attachment) => attachment.original_filename)])
  const byItemId = new Map<string, PlannedInvoicePdfLayout>()
  const allStandalone: PlannedStandaloneAttachment[] = []
  let currentPage = 1

  const countPages = async (source: { stored_path: string; original_filename: string; media_type: InvoiceMediaType }) => {
    if (source.media_type !== 'application/pdf') return 1
    const data = await readPdfFile(source.stored_path)
    return countPdfPagesLossless(data, source.original_filename, { bins: options.bins, inMemoryOnly: options.inMemoryOnly })
  }

  for (const [index, item] of sortedInvoices.entries()) {
    const invoiceStartPage = currentPage
    let invoicePageCount = 0
    for (const source of [item, ...(pairedItineraries.get(item.id) ?? [])]) {
      invoicePageCount += await countPages(source)
    }
    const invoiceEndPage = invoicePageCount > 0 ? invoiceStartPage + invoicePageCount - 1 : invoiceStartPage
    currentPage += invoicePageCount

    const mergedAttachments: PlannedPdfAttachment[] = []
    const standaloneAttachments: PlannedStandaloneAttachment[] = []
    for (const attachment of itemAttachments.get(item.id) ?? []) {
      if (isPdfMergeableMediaType(attachment.media_type)) {
        const pageCount = await countPages({ stored_path: attachment.stored_path, original_filename: attachment.original_filename, media_type: attachment.media_type })
        if (pageCount > 0) {
          const startPage = currentPage
          const endPage = currentPage + pageCount - 1
          currentPage += pageCount
          mergedAttachments.push({ attachment, startPage, endPage, pageCount })
        }
      } else {
        const entry: PlannedStandaloneAttachment = {
          attachment,
          invoiceIndex: index,
          uploadFilename: standaloneInvoiceAttachmentFilename(index, attachment.original_filename, usedNames),
        }
        standaloneAttachments.push(entry)
        allStandalone.push(entry)
      }
    }
    byItemId.set(item.id, { itemId: item.id, invoiceIndex: index, invoiceStartPage, invoiceEndPage, mergedAttachments, standaloneAttachments })
  }

  return { totalPages: currentPage - 1, byItemId, standaloneAttachments: allStandalone }
}

export function formatInvoiceAttachmentsSummary(plan?: PlannedInvoicePdfLayout) {
  if (!plan) return ''
  const entries = [
    ...plan.mergedAttachments.map(({ attachment, startPage, endPage }) => (
      startPage === endPage
        ? `PDF第${startPage}页（${attachment.original_filename}）`
        : `PDF第${startPage}-${endPage}页（${attachment.original_filename}）`
    )),
    ...plan.standaloneAttachments.map(({ uploadFilename }) => `独立附件：${uploadFilename}`),
  ]
  return entries.join('；')
}

export async function buildExpenseWorkbook(
  detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[]; batch?: { invoiceApprovalGroups?: InvoiceApprovalGroup[] } },
  options: { pdfPlan?: ExpensePdfPlan; readPdfFile?: (path: string) => Promise<Buffer> } = {},
) {
  const hasActiveInvoiceAttachments = (detail.attachments ?? []).some((attachment) => attachment.status === 'active' && Boolean(attachment.batch_item_id))
  const pdfPlan = options.pdfPlan ?? (hasActiveInvoiceAttachments && options.readPdfFile
    ? await planExpensePdfPagination(detail, options.readPdfFile)
    : undefined)
  const activeGroups = (detail.batch?.invoiceApprovalGroups ?? []).filter((group) => group.itemIds.length > 0)
  const groupByItem = new Map(activeGroups.flatMap((group, index) => group.itemIds.map((id) => [id, {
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
    { header: '发票附件', key: 'attachments', width: 46, style: { alignment: { wrapText: true } } },
    ...(activeGroups.length ? [{ header: '发票组', key: 'group', width: 16 }, { header: '关联审批', key: 'approval', width: 36 }] : []),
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
    attachments: formatInvoiceAttachmentsSummary(pdfPlan?.byItemId.get(item.id)),
    ...groupByItem.get(item.id),
  }))
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: 'A1', to: activeGroups.length ? 'K1' : 'I1' }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

interface ExpensePdfBuildOptions {
  exportDate: string
  pdfExportSettings: PdfExportSettings
  pdfFontPath: string
  readPdfFile: (path: string) => Promise<Buffer>
  imageCompression?: { maxDimension: number; jpegQuality: number }
  mergeEngine?: PdfMergeEngineOptions
}

interface OrderedExportSource {
  stored_path: string
  original_filename: string
  media_type: InvoiceMediaType
  invoiceIndex: number
  kind: 'invoice' | 'attachment'
  title: string
  layoutForWidth: (pageWidth: number) => { height: number; lines: string[] }
  startPageNumber: number
  pageCount: number
  sourceData: Buffer
}

async function loadAnnotationFontBytes(options: Pick<ExpensePdfBuildOptions, 'pdfFontPath' | 'readPdfFile'>) {
  let fontBytes: Buffer
  try {
    fontBytes = await options.readPdfFile(options.pdfFontPath)
    const probe = await PDFDocument.create()
    probe.registerFontkit(fontkit)
    const font = await probe.embedFont(fontBytes, { subset: false, features: PDF_SAFE_FONT_FEATURES })
    return { fontBytes, measureFont: font }
  } catch {
    throw new HttpError(503, 'PDF 中文标注字体不可用，请检查 Expenses 字体资源。')
  }
}

async function prepareOrderedExportSources(
  detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] },
  options: ExpensePdfBuildOptions,
  measureFont: PDFFont,
): Promise<{ sources: OrderedExportSource[]; totalPages: number }> {
  const pairedItineraries = pairedItinerariesByItemId(detail.items)
  const itemAttachments = activeItemAttachmentsByItemId(detail.attachments)
  const rawSources: Array<Omit<OrderedExportSource, 'startPageNumber' | 'pageCount' | 'sourceData'>> = []

  for (const [index, item] of sortInvoicesByIssueDate(exportRows(detail.items)).entries()) {
    for (const source of [item, ...(pairedItineraries.get(item.id) ?? [])]) {
      rawSources.push({
        stored_path: source.stored_path,
        original_filename: source.original_filename,
        media_type: source.media_type,
        invoiceIndex: index,
        kind: 'invoice',
        title: '发票信息',
        layoutForWidth: (pageWidth) => pdfInfoLayout(measureFont, options.pdfExportSettings, options.exportDate, item, index, pageWidth),
      })
    }
    for (const attachment of itemAttachments.get(item.id) ?? []) {
      if (!isPdfMergeableMediaType(attachment.media_type)) continue
      rawSources.push({
        stored_path: attachment.stored_path,
        original_filename: attachment.original_filename,
        media_type: attachment.media_type,
        invoiceIndex: index,
        kind: 'attachment',
        title: '发票附件',
        layoutForWidth: (pageWidth) => attachmentPdfInfoLayout(measureFont, options.pdfExportSettings, item, index, attachment, pageWidth),
      })
    }
  }

  const sources: OrderedExportSource[] = []
  let currentPage = 1
  for (const entry of rawSources) {
    const sourceData = await options.readPdfFile(entry.stored_path)
    const pageCount = entry.media_type === 'application/pdf'
      ? await countPdfPagesLossless(sourceData, entry.original_filename, {
          bins: options.mergeEngine?.bins,
          inMemoryOnly: options.mergeEngine?.inMemoryOnly,
        })
      : 1
    sources.push({
      ...entry,
      startPageNumber: currentPage,
      pageCount,
      sourceData,
    })
    currentPage += pageCount
  }
  return { sources, totalPages: currentPage - 1 }
}

async function buildImagePdfSegment(
  source: OrderedExportSource,
  totalPages: number,
  fontBytes: Buffer,
  imageCompression?: { maxDimension: number; jpegQuality: number },
): Promise<{ segmentBytes: Buffer; expectedPage: ExpectedMergedPage }> {
  const imagePipeline = sharp(source.sourceData, { limitInputPixels: 40_000_000 }).rotate()
  const normalizedImage = imageCompression
    ? await imagePipeline
        .resize({ width: imageCompression.maxDimension, height: imageCompression.maxDimension, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: imageCompression.jpegQuality, mozjpeg: true })
        .toBuffer()
    : source.media_type === 'image/png'
      ? await imagePipeline.png().toBuffer()
      : await imagePipeline.jpeg({ quality: 92 }).toBuffer()

  const segmentDoc = await PDFDocument.create()
  const image = imageCompression || source.media_type === 'image/jpeg'
    ? await segmentDoc.embedJpg(normalizedImage)
    : await segmentDoc.embedPng(normalizedImage)

  const a4 = computeA4FitLayout(image.width, image.height, source.layoutForWidth)
  const annotationFont = await embedSubsettedAnnotationFont(segmentDoc, fontBytes, [
    source.title,
    ` · 第 ${source.startPageNumber} / ${totalPages} 页`,
    ...a4.lines,
  ])
  const page = segmentDoc.addPage([a4.pageWidthPt, a4.pageHeightPt])
  page.drawImage(image, {
    x: a4.drawXPt,
    y: a4.drawYPt,
    width: a4.drawWidthPt,
    height: a4.drawHeightPt,
  })
  drawPdfInfoBand(page, annotationFont, a4.infoHeightPt, a4.lines, {
    title: source.title,
    pageNumber: source.startPageNumber,
    totalPages,
    pageWidth: a4.pageWidthPt,
  })

  const baseline = await captureImageSourceBaseline(normalizedImage, a4.drawWidthPt, a4.drawHeightPt, {
    invoiceIndex: source.invoiceIndex,
    filename: source.original_filename,
    kind: source.kind,
  })

  return {
    segmentBytes: Buffer.from(await segmentDoc.save()),
    expectedPage: {
      mergedPageNumber: source.startPageNumber,
      totalPages,
      invoiceIndex: source.invoiceIndex,
      filename: source.original_filename,
      kind: source.kind,
      sourceMediaType: source.media_type,
      sourcePageIndex: 0,
      sourcePageCount: 1,
      visualWidthPt: a4.pageWidthPt,
      bodyHeightPt: a4.pageHeightPt - a4.infoHeightPt,
      infoHeightPt: a4.infoHeightPt,
      bodyRectPt: a4.bodyRectPt,
      contentScale: 1,
      baseline,
    },
  }
}

export async function buildExpensePdf(detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] }, options: ExpensePdfBuildOptions) {
  const { fontBytes, measureFont } = await loadAnnotationFontBytes(options)
  const { sources, totalPages } = await prepareOrderedExportSources(detail, options, measureFont)
  if (sources.length === 0) {
    return Buffer.from(await (await PDFDocument.create()).save())
  }

  const segments: Buffer[] = []
  const expectedPages: ExpectedMergedPage[] = []

  for (const source of sources) {
    if (source.media_type === 'application/pdf') {
      const baselines = options.mergeEngine?.inMemoryOnly
        ? inMemoryPlaceholderBaselines(source.pageCount)
        : await capturePdfSourceBaseline(
            source.sourceData,
            { invoiceIndex: source.invoiceIndex, filename: source.original_filename, kind: source.kind },
            { bins: options.mergeEngine?.bins },
          )
      const built = await buildLosslessPdfSegment(
        {
          sourceData: source.sourceData,
          annotationFontBytes: fontBytes,
          invoiceIndex: source.invoiceIndex,
          filename: source.original_filename,
          kind: source.kind,
          title: source.title,
          startPageNumber: source.startPageNumber,
          totalPages,
          baselines,
          layoutForWidth: source.layoutForWidth,
          drawFooterBand: drawPdfInfoBand,
        },
        options.mergeEngine,
      )
      segments.push(built.segmentBytes)
      expectedPages.push(...built.expectedPages)
    } else {
      const built = await buildImagePdfSegment(source, totalPages, fontBytes, options.imageCompression)
      segments.push(built.segmentBytes)
      expectedPages.push(built.expectedPage)
    }
  }

  const finalMergedPdf = await assemblePdfSegmentsLossless(segments, options.mergeEngine)
  if (!options.mergeEngine?.inMemoryOnly) {
    await verifyFinalMergedExpensePdf(finalMergedPdf, expectedPages, { bins: options.mergeEngine?.bins })
  }
  return finalMergedPdf
}

export async function buildFeishuExpensePdf(detail: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] }, options: Omit<ExpensePdfBuildOptions, 'imageCompression'>) {
  const { fontBytes, measureFont } = await loadAnnotationFontBytes(options)
  const { sources, totalPages } = await prepareOrderedExportSources(detail, options, measureFont)
  if (sources.length === 0) {
    return Buffer.from(await (await PDFDocument.create()).save())
  }

  // Build and cache all PDF segments once outside the image-compression loop.
  const cachedPdfSegments = new Map<number, { segmentBytes: Buffer; expectedPages: ExpectedMergedPage[] }>()
  for (let idx = 0; idx < sources.length; idx += 1) {
    const source = sources[idx]!
    if (source.media_type !== 'application/pdf') continue
    const baselines = options.mergeEngine?.inMemoryOnly
      ? inMemoryPlaceholderBaselines(source.pageCount)
      : await capturePdfSourceBaseline(
          source.sourceData,
          { invoiceIndex: source.invoiceIndex, filename: source.original_filename, kind: source.kind },
          { bins: options.mergeEngine?.bins },
        )
    const built = await buildLosslessPdfSegment(
      {
        sourceData: source.sourceData,
        annotationFontBytes: fontBytes,
        invoiceIndex: source.invoiceIndex,
        filename: source.original_filename,
        kind: source.kind,
        title: source.title,
        startPageNumber: source.startPageNumber,
        totalPages,
        baselines,
        layoutForWidth: source.layoutForWidth,
        drawFooterBand: drawPdfInfoBand,
      },
      options.mergeEngine,
    )
    cachedPdfSegments.set(idx, { segmentBytes: built.segmentBytes, expectedPages: built.expectedPages })
  }

  const hasCompressibleImages = sources.some((source) => source.media_type !== 'application/pdf')
  for (const imageCompression of FEISHU_PDF_COMPRESSION_PROFILES) {
    const segments: Buffer[] = []
    const expectedPages: ExpectedMergedPage[] = []
    for (let idx = 0; idx < sources.length; idx += 1) {
      const source = sources[idx]!
      if (source.media_type === 'application/pdf') {
        const cached = cachedPdfSegments.get(idx)!
        segments.push(cached.segmentBytes)
        expectedPages.push(...cached.expectedPages)
      } else {
        const built = await buildImagePdfSegment(source, totalPages, fontBytes, imageCompression)
        segments.push(built.segmentBytes)
        expectedPages.push(built.expectedPage)
      }
    }
    const pdf = await assemblePdfSegmentsLossless(segments, options.mergeEngine)
    if (pdf.byteLength <= FEISHU_PDF_TARGET_BYTES) {
      if (!options.mergeEngine?.inMemoryOnly) {
        await verifyFinalMergedExpensePdf(pdf, expectedPages, { bins: options.mergeEngine?.bins })
      }
      return pdf
    }
    if (!hasCompressibleImages) break
  }
  throw new HttpError(413, '报销附件压缩后仍然过大，请拆分报销批次或压缩原图后重试')
}
