import { createHash, randomUUID } from 'node:crypto'
import { SharedIdentityError, type IdentityBridge } from '@trada/feishu-identity'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import fontkit from '@pdf-lib/fontkit'
import ExcelJS from 'exceljs'
import express from 'express'
import multer from 'multer'
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import sharp from 'sharp'

import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { TRADA_INTERNAL_PLATFORM_PATH, tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import { sortInvoicesByIssueDate } from './invoiceDate.js'
import { recognizeInvoiceTax } from './invoiceTax.js'
import { extractInvoiceIdentity } from './invoiceIdentity.js'
import type { InvoiceLayoutEvidence } from './pdfLayoutText.js'
export { extractInvoiceIdentity } from './invoiceIdentity.js'
import type { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { extractImageText, extractPdfText, hasTollInvoiceTable, InvalidPdfError, isTollInvoiceText, PdfOcrError, type OcrPage } from './pdfTextExtractor.js'
import { PdfPreviewError, renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'
import { extractRailwayTicketFareCents, isRailwayElectronicTicketText } from './railwayTicket.js'
import { builtInItemTypeSet, builtInRuleSet, classify, LEGACY_CATEGORY_MAP, MAX_CLASSIFICATION_TEXT_CHARS, REVIEW_DIR, UNREADABLE_DIR, type ClassificationResult } from './ruleEngine.js'
import { DELETED_ITEM_TYPE_NOTE, type AmountVerificationStatus, type AuditActor, type BatchException, type BatchItem, type BatchItemForExport, type PdfExportField, type PdfExportSettings, type Repository, type UploadBatchAttachment, type UploadBatchItem } from './repository.js'

export interface CreateAppOptions extends AuthOptions { identityBridge?: IdentityBridge; feishuIntegration?: ExpensesFeishuIntegration; validateFeishuMappingTarget?: (authUserId: string) => Promise<void>; internalPlatformToken?: string; storageDir?: string; pdfFontPath?: string; removeStoredBatchFiles?: (paths: string[], storageDir: string) => Promise<void>; readPdfFile?: (path: string) => Promise<Buffer>; renderPdfPreview?: (path: string, pageNumber: number) => Promise<Buffer>; ocrPage?: OcrPage; now?: () => Date }
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } })
/** Keep below the deployed 50m proxy limit, including multipart framing. */
export const MAX_REQUEST_UPLOAD_BYTES = 48 * 1024 * 1024
export const FEISHU_PDF_IMAGE_COMPRESSION = { maxDimension: 2000, jpegQuality: 78 } as const
export const FEISHU_PDF_TARGET_BYTES = 24 * 1024 * 1024
const FEISHU_PDF_COMPRESSION_PROFILES = [
  FEISHU_PDF_IMAGE_COMPRESSION,
  { maxDimension: 1600, jpegQuality: 68 },
  { maxDimension: 1200, jpegQuality: 58 },
] as const
const sharedAuditActions = new Set([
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

function requireInternalToken(request: express.Request, token: string) { if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), token)) throw new HttpError(401, '内部接口认证失败') }
function requireRuleAdministrator(request: AuthenticatedRequest) {
  const actor = requireActor(request)
  if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以管理共享规则')
  return actor
}
function stringParam(request: express.Request, key: string) { const value = request.params[key]; return Array.isArray(value) ? value[0] ?? '' : value ?? '' }
function isPlainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function explicitConnectionId(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, '请选择飞书连接')
  return value.trim()
}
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
function shouldRecover(request: express.Request, status: number) { return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({ method: request.method, accept: request.get('accept'), secFetchDest: request.get('sec-fetch-dest'), requestedWith: request.get('x-requested-with') }) }
function download(response: express.Response, filename: string, payload: unknown) { response.type('application/json; charset=utf-8'); response.attachment(filename); response.send(`${JSON.stringify(payload, null, 2)}\n`) }
function sanitizeFilename(filename: string) {
  const decoded = Buffer.from(filename, 'latin1').toString('utf8')
  const clean = basename((decoded.includes('�') ? filename : decoded).replace(/[\\/\0]/g, '')).trim()
  return clean || 'upload.pdf'
}
function requireReviewForTruncatedScan(classified: ClassificationResult, extraction: { truncated: boolean; pagesTotal: number; pagesProcessed: number }) {
  if (!extraction.truncated) return classified
  return { ...classified, category: REVIEW_DIR, status: '待确认', confidence: '低', candidates: [...new Set([...classified.candidates, classified.category].filter((category) => category !== REVIEW_DIR && category !== UNREADABLE_DIR))], reason: `扫描 PDF 共 ${extraction.pagesTotal} 页，仅识别前 ${extraction.pagesProcessed} 页，需要人工确认` }
}
const MAX_STORED_FILENAME_BYTES = 200
function truncateUtf8(value: string, maxBytes: number) {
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
function isPathInside(root: string, target: string) {
  const path = relative(root, target)
  return Boolean(path) && !path.startsWith('..') && !isAbsolute(path)
}
async function removeStoredBatchFiles(paths: string[], storageDir: string) {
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
function isItineraryResult(result: { matched_keywords: string[] }, text = '') {
  const evidence = text.normalize('NFKC').replace(/\s+/gu, '')
  if (isRailwayElectronicTicketText(text)) return false
  return result.matched_keywords.includes('行程单') || evidence.includes('行程单')
}
export function assertBatchUploadTotalSize(files: ReadonlyArray<{ size: number }>) {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_REQUEST_UPLOAD_BYTES) throw new HttpError(400, '本次上传总大小超过 48 MiB，请拆分为多次上传。')
}
function batchUploadFiles(request: express.Request): Express.Multer.File[] { return Array.isArray(request.files) ? request.files : [] }
async function removeBatchUploadFiles(files: ReadonlyArray<Express.Multer.File | { path: string }>) { await Promise.all(files.map((file) => rm(file.path, { force: true }))) }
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
export interface InvoiceAmountRecognition { amountCents: number | null; status: Exclude<AmountVerificationStatus, 'manual'> }
const FINANCIAL_DIGITS: Record<string, number> = { 零: 0, 〇: 0, 壹: 1, 一: 1, 贰: 2, 貳: 2, 二: 2, 叁: 3, 參: 3, 三: 3, 肆: 4, 四: 4, 伍: 5, 五: 5, 陆: 6, 陸: 6, 六: 6, 柒: 7, 七: 7, 捌: 8, 八: 8, 玖: 9, 九: 9 }
const SMALL_FINANCIAL_UNITS: Record<string, number> = { 拾: 10, 十: 10, 佰: 100, 百: 100, 仟: 1000, 千: 1000 }
const LARGE_FINANCIAL_UNITS: Record<string, number> = { 万: 10_000, 萬: 10_000, 亿: 100_000_000, 億: 100_000_000 }
function parseFinancialInteger(text: string) {
  let total = 0; let section = 0; let digit = 0; let found = false
  for (const character of text) {
    if (character in FINANCIAL_DIGITS) { digit = FINANCIAL_DIGITS[character]!; found = true; continue }
    if (character in SMALL_FINANCIAL_UNITS) { section += (digit || 1) * SMALL_FINANCIAL_UNITS[character]!; digit = 0; found = true; continue }
    if (character in LARGE_FINANCIAL_UNITS) { section += digit; total += section * LARGE_FINANCIAL_UNITS[character]!; section = 0; digit = 0; found = true }
  }
  return found ? total + section + digit : null
}
function parseFinancialAmountCents(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '')
  const unitIndex = normalized.search(/[元圆圓]/u)
  if (unitIndex < 0) {
    const fractional = normalized.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])角(?:([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分)?/u)
    if (fractional) return FINANCIAL_DIGITS[fractional[1]!]! * 10 + (fractional[2] ? FINANCIAL_DIGITS[fractional[2]!]! : 0)
    const fenOnly = normalized.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分/u)
    return fenOnly ? FINANCIAL_DIGITS[fenOnly[1]!]! : null
  }
  const integer = parseFinancialInteger(normalized.slice(0, unitIndex))
  if (integer === null) return null
  const remainder = normalized.slice(unitIndex + 1)
  const jiao = remainder.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])角/u)
  const fen = remainder.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分/u)
  return integer * 100 + (jiao ? FINANCIAL_DIGITS[jiao[1]!]! * 10 : 0) + (fen ? FINANCIAL_DIGITS[fen[1]!]! : 0)
}
const MAX_INVOICE_AMOUNT_CENTS = 100_000_000 * 100
const uppercaseAmountPattern = /([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九拾十佰百仟千万萬亿億]+[元圆圓](?:[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]*(?:角|分)|整|正)*|[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]角(?:[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]分)?(?:整|正)?|[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]分(?:整|正)?)/gu
function uppercaseAmountCandidates(text: string) {
  return [...text.matchAll(uppercaseAmountPattern)]
    .map((match) => parseFinancialAmountCents(match[1]!))
    .filter((value): value is number => value !== null && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS)
}
function recognizeCrossCheckedCurrencyAmount(text: string): InvoiceAmountRecognition {
  const lowercaseCandidates = [
    ...text.matchAll(/[¥￥](\d+(?:\.\d{1,2})?|\.\d{1,2})/gu),
    ...text.matchAll(/(\d+(?:\.\d{1,2})?|\.\d{1,2})[¥￥]/gu),
  ]
    .map((candidate) => Number(candidate[1]))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100_000_000)
    .map((value) => Math.round(value * 100))
  const uppercaseCandidates = uppercaseAmountCandidates(text)
  const verifiedCandidates = [...new Set(uppercaseCandidates.filter((value) => lowercaseCandidates.includes(value)))]
  if (verifiedCandidates.length === 1) return { amountCents: verifiedCandidates[0]!, status: 'verified' }
  return { amountCents: null, status: uppercaseCandidates.length > 0 && lowercaseCandidates.length > 0 ? 'mismatch' : 'missing' }
}
function tollOcrDecimalCandidates(line: string) {
  const normalized = line.normalize('NFKC').replace(/(\d)\s*[.．]\s*(\d{1,2})(?!\d)/gu, '$1.$2')
  return [...new Set([...normalized.matchAll(/(?:^|[^\d])(\d{1,8}\.\d{1,2})(?!\d)/gu)]
    .map((match) => Math.round(Number(match[1]) * 100))
    .filter((value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS))]
}
function recognizeTollOcrAmountCents(text: string) {
  if (!isTollInvoiceText(text)) return null
  const lines = text.split(/\r?\n/gu)
  const taxExemptDetails = lines.filter((line) => line.includes('通行费') && /不\s*征\s*税/u.test(line) && !line.includes('项目名称'))
  if (taxExemptDetails.length > 0) {
    if (taxExemptDetails.length !== 1) return null
    const candidates = tollOcrDecimalCandidates(taxExemptDetails[0]!)
    return candidates.length === 1 ? candidates[0]! : null
  }
  const totalCandidates = lines
    .filter((line) => /合\s*计/u.test(line) && !line.includes('价税合计'))
    .map(tollOcrDecimalCandidates)
    .filter((candidates) => candidates.length > 0)
  if (totalCandidates.length !== 1) return null
  const candidates = totalCandidates[0]!
  if (candidates.length !== 2) return null
  const [subtotal, tax] = candidates
  if (tax! <= 0 || tax! > subtotal! * 0.2 + 1) return null
  const total = subtotal! + tax!
  return total <= MAX_INVOICE_AMOUNT_CENTS ? total : null
}
function recognizeTextInvoiceAmount(text: string): InvoiceAmountRecognition {
  const normalized = text.normalize('NFKC').replace(/[，,]/gu, '').replace(/\s+/gu, '')
  const railwayFareCents = extractRailwayTicketFareCents(text)
  if (railwayFareCents !== null) return { amountCents: railwayFareCents, status: 'verified' }
  const totalIndex = normalized.indexOf('价税合计')
  if (totalIndex < 0) {
    const tollOcrAmountCents = recognizeTollOcrAmountCents(text)
    if (tollOcrAmountCents !== null) return { amountCents: tollOcrAmountCents, status: 'verified' }
    return normalized.includes('chinatax.gov.cn/') ? recognizeCrossCheckedCurrencyAmount(normalized) : { amountCents: null, status: 'missing' }
  }
  const totalLine = normalized.slice(totalIndex, totalIndex + 600)
  const uppercaseLabel = totalLine.indexOf('大写')
  const lowercaseLabel = totalLine.indexOf('小写', Math.max(uppercaseLabel + 2, 0))
  if (uppercaseLabel < 0 || lowercaseLabel < 0 || lowercaseLabel <= uppercaseLabel) return { amountCents: null, status: 'missing' }
  const uppercaseText = totalLine.slice(uppercaseLabel + 2, lowercaseLabel)
  const uppercaseCents = parseFinancialAmountCents(uppercaseText)
  const lowercaseRegion = totalLine.slice(lowercaseLabel + 2).split(/税额|备注|销售方|购买方|开票人|收款人|复核人/u)[0]!
  const lowercaseMatch = lowercaseRegion.match(/^[)）:：]*[¥￥]?([\d.]+)/u)
  // Consume the entire numeric token before validating cents; never accept a valid prefix.
  const validLowercase = lowercaseMatch && /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(lowercaseMatch[1]!)
  if (uppercaseCents !== null && lowercaseMatch && (!validLowercase || /\d/u.test(lowercaseRegion.slice(lowercaseMatch[0].length).split(/\p{L}/u)[0]!))) {
    return { amountCents: null, status: 'mismatch' }
  }
  const lowercaseValue = validLowercase ? Number(lowercaseMatch[1]) : Number.NaN
  if (uppercaseCents !== null && Number.isFinite(lowercaseValue) && lowercaseValue >= 0 && lowercaseValue <= 100_000_000) {
    const lowercaseCents = Math.round(lowercaseValue * 100)
    return uppercaseCents === lowercaseCents ? { amountCents: lowercaseCents, status: 'verified' } : { amountCents: null, status: 'mismatch' }
  }

  // Some electronic invoices expose both labels first, then emit the visible
  // values later in PDF object order. The currency value can appear before or
  // after its uppercase counterpart, so compare only currency-marked candidates
  // against complete financial-uppercase amounts from the same total region.
  const valuesAfterLabels = totalLine.slice(lowercaseLabel + 2)
  const crossChecked = recognizeCrossCheckedCurrencyAmount(valuesAfterLabels)
  if (crossChecked.amountCents !== null || crossChecked.status === 'mismatch') return crossChecked
  const tollInvoiceStructure = hasTollInvoiceTable(normalized)
  const uppercaseCandidates = uppercaseAmountCandidates(valuesAfterLabels)
  if (tollInvoiceStructure && uppercaseCandidates.length === 1) return { amountCents: uppercaseCandidates[0]!, status: 'uppercase_verified' }
  const tollOcrAmountCents = recognizeTollOcrAmountCents(text)
  if (tollOcrAmountCents !== null) return { amountCents: tollOcrAmountCents, status: 'verified' }
  return crossChecked
}
export function extractInvoiceAmountCents(text: string): number | null { return recognizeInvoiceAmount(text).amountCents }
export function recognizeInvoiceAmount(text: string, layout?: InvoiceLayoutEvidence): InvoiceAmountRecognition {
  if (layout?.multipleTotals || layout?.conflictingInvoiceNumbers) return { amountCents: null, status: 'mismatch' }
  const fromText = recognizeTextInvoiceAmount(text)
  if (!layout?.totalText) return fromText
  const fromPosition = recognizeTextInvoiceAmount(layout.totalText)
  // Coordinates locate evidence; they never override a conflict or manufacture a total.
  if (fromText.status === 'mismatch' || fromPosition.status === 'mismatch'
    || (fromText.amountCents !== null && fromPosition.amountCents !== null && fromText.amountCents !== fromPosition.amountCents)) {
    return { amountCents: null, status: 'mismatch' }
  }
  return fromText.amountCents !== null ? fromText : fromPosition
}
type StoredMediaType = 'application/pdf' | 'image/jpeg' | 'image/png'
function storedMediaType(data: Buffer, filename: string): StoredMediaType {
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
    const originalId = item.duplicate_warning!.duplicate_of_item_id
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
function compactLabel(value: string, max = 28) { const clean = value.replace(/\s+/g, ' ').trim(); return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean }
function wrapPdfText(font: PDFFont, text: string, fontSize: number, maxWidth: number) {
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
function pdfExportSettingsRevision(settings: PdfExportSettings) {
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex')
}
function cornerText(field: PdfExportField, item: BatchItem, exportDate: string, index: number) {
  const values: Record<PdfExportField, string> = {
    sequence: `序号 ${index + 1}`,
    reimbursement_date: `报销日期 ${exportDate}`,
    category: `类目 ${compactLabel(item.classification_category ?? '待确认')}`,
    amount: item.amount_cents === null ? '金额 待补充' : `金额 ¥${(item.amount_cents / 100).toFixed(2)}`,
    filename: `文件 ${compactLabel(item.original_filename)}`,
    note: `备注 ${compactLabel(item.note || '无')}`,
  }
  return values[field]
}
function pdfInfoLayout(font: PDFFont, config: PdfExportSettings, exportDate: string, item: BatchItem, index: number, pageWidth: number) {
  const margin = 14
  const text = config.fields.map((field) => cornerText(field, item, exportDate, index)).join(` ${config.separator} `)
  const lines = text ? wrapPdfText(font, text, 8, Math.max(40, pageWidth - margin * 2)) : ['未配置信息项']
  return { height: Math.max(64, 38 + lines.length * 11), lines }
}
function drawPdfInfoBand(page: PDFPage, font: PDFFont, height: number, lines: string[]) {
  const margin = 14
  page.drawRectangle({ x: 0, y: 0, width: page.getWidth(), height, color: rgb(0.965, 0.976, 0.972) })
  page.drawLine({ start: { x: 0, y: height }, end: { x: page.getWidth(), y: height }, thickness: 0.7, color: rgb(0.72, 0.78, 0.75) })
  page.drawText('发票信息', { x: margin, y: height - 18, size: 8, font, color: rgb(0.18, 0.34, 0.28) })
  lines.forEach((line, lineIndex) => page.drawText(line, { x: margin, y: height - 34 - lineIndex * 11, size: 8, font, color: rgb(0.08, 0.16, 0.13) }))
}

export async function buildExpenseWorkbook(detail: { items: BatchItemForExport[] }) {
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
  }))
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: 'A1', to: 'H1' }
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

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  const internalToken = options.internalPlatformToken ?? 'dev-internal-token'
  const storageDir = options.storageDir ?? resolve(process.cwd(), 'data/uploads')
  const pdfFontPath = options.pdfFontPath ?? resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
  const now = options.now ?? (() => new Date())
  const batchUpload = createBatchUpload(storageDir)
  const attachmentUpload = createBatchUpload(storageDir, MAX_REQUEST_UPLOAD_BYTES, 20)
  const ruleTestUpload = multer({ dest: join(storageDir, '.rule-tests'), limits: { fileSize: 15 * 1024 * 1024, files: 1 } })
  const deleteStoredBatchFiles = options.removeStoredBatchFiles ?? removeStoredBatchFiles
  const readPdfFile = options.readPdfFile ?? readFile
  const renderPdfPreview = options.renderPdfPreview ?? renderPdfPageWithPoppler
  const readablePreviewCache = new Map<string, Promise<Buffer>>()
  app.use(express.json({ limit: '1mb' }))
  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => { requireInternalToken(request, internalToken); repository.checkHealth(); response.json({ ok: true }) })
  const handleFeishuEvent = (connectionId: string): express.RequestHandler => (request, response, next) => {
    try {
      if (!options.feishuIntegration) throw new HttpError(404, '飞书集成未配置')
      const resolvedConnectionId = connectionId || stringParam(request, 'connectionId')
      const payload = options.feishuIntegration.verifyEvent(request.body, resolvedConnectionId)
      const challenge = typeof payload.challenge === 'string' ? payload.challenge.trim() : ''
      if (challenge) { response.json({ challenge }); return }
      const queued = options.feishuIntegration.queueEvent(request.body, resolvedConnectionId)
      response.json({ code: 0 })
      if (queued) void options.feishuIntegration.processQueuedEvent(queued).catch((error: unknown) => { console.error('expenses.feishu_event_processing_failed', { message: error instanceof Error ? error.message : '未知错误' }) })
    } catch (error) { next(error) }
  }
  app.post('/api/integrations/feishu/events/:connectionId', handleFeishuEvent(''))
  app.post('/api/integrations/feishu/events', handleFeishuEvent('primary'))
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })

  app.use('/api', async (request,_response,next) => {
    if (!options.identityBridge || !options.feishuIntegration || !(request.path.startsWith('/feishu') || request.path.includes('/feishu/') || request.path==='/identity-connections')) {next();return}
    try {
      if ((request as AuthenticatedRequest).readonlyPreview) {next();return}
      await options.feishuIntegration.synchronizeSharedIdentity(requireActor(request as AuthenticatedRequest),request.headers.cookie??'',options.identityBridge)
      next()
    } catch(error) {next(error instanceof SharedIdentityError?new HttpError(error.status,error.message):error)}
  })
  app.get('/api/identity-connections', (request,response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能管理飞书身份')
    response.set('Cache-Control','no-store').json({enabled:Boolean(options.identityBridge),connections:(options.feishuIntegration?.sharedIdentityConnections()??[]).map(connection=>({
      ...connection,
      ...options.feishuIntegration!.selfBindingCapability(actor.authUserId,connection.connectionId),
    }))})
  })
  app.get('/api/feishu/status', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    response.json(options.feishuIntegration.getStatus(actor))
  })
  app.get('/api/feishu/setup-status', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    response.json(options.feishuIntegration.setupStatus(actor))
  })
  app.patch('/api/feishu/default-connection', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(options.feishuIntegration.setDefaultConnection(payload.connectionId, actor))
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/connection', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ connection: options.feishuIntegration.saveConnection(request.body, actor) })
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/connection-draft', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ draft: options.feishuIntegration.saveConnectionDraft(request.body, actor) })
    } catch (error) { next(error) }
  })
  app.delete('/api/feishu/connection-draft/:connectionId', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(options.feishuIntegration.deleteConnectionDraft(request.params.connectionId, actor))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/connection/verify', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.verifyConnection(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/events/subscribe', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.subscribeApproval(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/definition/read', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.readDefinition(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/options', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.availableOptions(actor, explicitConnectionId(request.query.connectionId)))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/oauth/authorize', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.redirect(options.feishuIntegration.authorizeUrl(actor, explicitConnectionId(request.query.connectionId)))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/oauth/callback', async (request, response, next) => {
    // This public callback remains registered because existing Feishu OAuth
    // configurations use it as their redirect URI.
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      await options.feishuIntegration.completeBinding(request.query.code, request.query.state, actor, options.identityBridge?{bridge:options.identityBridge,cookie:request.headers.cookie??''}:undefined)
      response.redirect(options.identityBridge?'/trada/passauth/?view=account&feishuSettings=1':'/trada/expenses/?feishu=bound')
    } catch (error) { next(error) }
  })
  app.patch('/api/feishu/identity/account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json({ identity: options.feishuIntegration.updateAccountOption(payload.accountOptionId, actor, explicitConnectionId(payload.connectionId)) })
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/receipt-account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ setting: options.feishuIntegration.receiptAccountSetting(actor) })
    } catch (error) { next(error) }
  })
  app.patch('/api/feishu/receipt-account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json({ setting: options.feishuIntegration.updateReceiptAccountSetting(payload.value, actor) })
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/identity/native-account/sync', async (request, response, next) => {
    try {
      void response
      requireActor(request as AuthenticatedRequest)
      throw new HttpError(410, '飞书原生收款账户同步已退役。请把审批控件改为“报销款收款账户”多行文本，并在报销工作台维护收款账户。')
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/identity-links', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ identityLinks: options.feishuIntegration.listIdentityLinks(actor, request.query.connectionId) })
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/inbox', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      await options.feishuIntegration.refreshSubmittedStatuses()
      response.json({ approvals: options.feishuIntegration.listInbox(actor) })
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/approvals/:id/revision', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.createRevision(stringParam(request, 'id'), actor))
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/identity-links/:authUserId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      const authUserId = stringParam(request, 'authUserId')
      if (options.validateFeishuMappingTarget) await options.validateFeishuMappingTarget(authUserId)
      else if (!options.authOverride) await validateFeishuMappingTarget(authUserId, { platformAuthBaseUrl: options.platformAuthVerifyUrl, cookieHeader: request.headers.cookie })
      response.json({ identity: await options.feishuIntegration.upsertIdentityLink({
        connectionId: typeof payload.connectionId === 'string' ? payload.connectionId : 'primary',
        authUserId,
        feishuUserId: typeof payload.feishuUserId === 'string' ? payload.feishuUserId : '',
        feishuUserName: typeof payload.feishuUserName === 'string' ? payload.feishuUserName : '',
        accountOptionId: typeof payload.accountOptionId === 'string' ? payload.accountOptionId : '',
      }, actor) })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id/feishu/preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const pdfExportSettings = repository.getPdfExportSettings()
      response.json({
        ...await options.feishuIntegration.preview(stringParam(request, 'id'), actor, explicitConnectionId(request.query.connectionId)),
        pdfExportSettings,
        pdfExportSettingsRevision: pdfExportSettingsRevision(pdfExportSettings),
        exportDate: reimbursementDate(now()),
      })
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/feishu/reconcile', async (request, response, next) => {
    try {
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.reconcileSubmission(stringParam(request, 'id'), requireActor(request as AuthenticatedRequest)))
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/feishu/submit', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      const rawConnectSelections = isPlainObject(payload.connectSelections) ? payload.connectSelections : {}
      const rawWorkflowValues = isPlainObject(payload.workflowValues) ? payload.workflowValues : {}
      const pdfExportSettings = repository.getPdfExportSettings()
      if (typeof payload.pdfExportSettingsRevision !== 'string' || payload.pdfExportSettingsRevision !== pdfExportSettingsRevision(pdfExportSettings)) {
        throw new HttpError(409, 'PDF 信息栏设置已变化，请重新预览后提交')
      }
      const exportDate = typeof payload.exportDate === 'string' ? payload.exportDate : ''
      if (exportDate !== reimbursementDate(now())) throw new HttpError(409, '报销导出日期已变化，请重新预览后提交')
      const reviewedItemIds = Array.isArray(payload.reviewedItemIds)
        ? payload.reviewedItemIds.filter((value): value is string => typeof value === 'string' && value.length > 0)
        : []
      if (reviewedItemIds.length > 500) throw new HttpError(400, '复核发票数量过多')
      const detail = repository.getBatchExportDetail(stringParam(request, 'id'), actor.authUserId)
      if (!detail) throw new HttpError(404, '未找到该报销批次')
      const requiredReviewIds = exportRows(detail.items).map((item) => item.id)
      const reviewedIdSet = new Set(reviewedItemIds)
      if (requiredReviewIds.length === 0 || reviewedIdSet.size !== requiredReviewIds.length || requiredReviewIds.some((itemId) => !reviewedIdSet.has(itemId))) {
        throw new HttpError(400, '提交前必须逐张目视复核当前批次的全部发票')
      }
      const connectEntries = Object.entries(rawConnectSelections)
      if (connectEntries.length > 50) throw new HttpError(400, '关联审批选择项过多')
      const connectSelections = Object.fromEntries(connectEntries.flatMap(([widgetId, instanceCode]) => {
        if (widgetId.length > 500 || typeof instanceCode !== 'string' || instanceCode.length > 500) return []
        return [[widgetId, instanceCode]]
      }))
      const workflowEntries = Object.entries(rawWorkflowValues)
      if (workflowEntries.length > 100) throw new HttpError(400, '审批流程字段过多')
      const workflowValues = Object.fromEntries(workflowEntries.flatMap(([selectionKey, value]) => {
        if (selectionKey.length > 1_000 || typeof value !== 'string' || value.length > 2_000) return []
        return [[selectionKey, value]]
      }))
      if (typeof payload.reimbursementPurpose === 'string' && payload.reimbursementPurpose.length > 500) throw new HttpError(400, '报销用途说明不能超过 500 字')
      const reimbursementPurpose = typeof payload.reimbursementPurpose === 'string' ? payload.reimbursementPurpose.trim() : ''
      const result = await options.feishuIntegration.submit(stringParam(request, 'id'), actor, {
        connectionId: typeof payload.connectionId === 'string' ? payload.connectionId : '',
        batchUpdatedAt: typeof payload.batchUpdatedAt === 'string' ? payload.batchUpdatedAt : '',
        connectionRevision: typeof payload.connectionRevision === 'number' ? payload.connectionRevision : Number.NaN,
        definitionFingerprint: typeof payload.definitionFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(payload.definitionFingerprint) ? payload.definitionFingerprint : '',
        feishuUserId: typeof payload.feishuUserId === 'string' ? payload.feishuUserId : '',
        accountOptionId: typeof payload.accountOptionId === 'string' ? payload.accountOptionId : '',
        accountBindingKey: typeof payload.accountBindingKey === 'string' ? payload.accountBindingKey : '',
        companyOptionId: typeof payload.companyOptionId === 'string' && payload.companyOptionId.length <= 500 ? payload.companyOptionId : '',
        exportDate,
        pdfExportSettings,
        reimbursementPurpose,
        connectSelections,
        workflowValues,
      })
      response.json(result)
    } catch (error) { next(error) }
  })

  const ruleState = () => {
    const customCategories = repository.customCategories()
    const categories = repository.effectiveRules()
    const customItemTypes = repository.itemTypes()
    const itemTypes = categories.item_types.filter((itemType) => itemType.note !== DELETED_ITEM_TYPE_NOTE)
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    const baseKeys = new Set(builtInItemTypeSet().map((itemType) => itemType.key))
    const overriddenNames = new Set(customCategories.filter((entry) => Boolean(entry.original_name && baseNames.has(entry.original_name))).map((entry) => entry.name))
    const overriddenKeys = new Set(customItemTypes.map((entry) => entry.original_key || entry.key).filter((key) => baseKeys.has(key)))
    return { policy: categories.policy, categories: categories.categories.map((category) => ({ ...category, is_custom: !baseNames.has(category.name) && !overriddenNames.has(category.name), overridden: overriddenNames.has(category.name) })), item_types: itemTypes.map((itemType) => ({ ...itemType, is_custom: !baseKeys.has(itemType.key), overridden: overriddenKeys.has(itemType.key) })), context_resolvers: categories.context_resolvers }
  }
  const userCategoryFolders = () => {
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    return repository.customCategories().filter((category) => !baseNames.has(category.original_name ?? category.name) && !(category.original_name && LEGACY_CATEGORY_MAP.has(category.original_name))).map((category) => category.name)
  }
  const reclassifyAfterRuleChange = (actor: AuditActor) => {
    try { return repository.reclassifyRuleAffectedInvoices(actor) }
    catch { throw new HttpError(503, '规则已保存，但待确认项目自动重算失败；请稍后再次保存任一规则以重试。') }
  }
  const finalizeRuleChange = (actor: AuditActor) => ({ reclassified_items: reclassifyAfterRuleChange(actor) })

  app.get('/api/rules/state', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    response.json(ruleState())
  })
  app.put('/api/rules/categories', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const category = repository.saveCategory(request.body, actor); response.json({ category, ...finalizeRuleChange(actor) }) })
  app.delete('/api/rules/categories/:name', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const name = stringParam(request, 'name'); repository.deleteCategory(name, actor); finalizeRuleChange(actor); response.json({ deleted: name }) })
  app.put('/api/rules/item-types', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const itemType = repository.saveItemType(request.body, actor); response.json({ item_type: itemType, ...finalizeRuleChange(actor) }) })
  app.patch('/api/rules/item-types/:key/category', (request, response) => {
    void response
    requireRuleAdministrator(request as AuthenticatedRequest)
    throw new HttpError(410, '开票项目拖拽移动已退役，请在规则工作区编辑并保存默认分类。')
  })
  app.delete('/api/rules/item-types/:key', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const key = stringParam(request, 'key'); repository.deleteItemType(key, actor); finalizeRuleChange(actor); response.json({ deleted: key }) })
  app.get('/api/rules/backups', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); response.json({ backups: repository.listRuleBackups() }) })
  app.get('/api/rules/backups/:id/download', (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    const backup = repository.getRuleBackup(stringParam(request, 'id'))
    if (!backup) throw new HttpError(404, '未找到该规则备份')
    const timestamp = backup.createdAt.replace(/[:.]/gu, '-')
    download(response, `规则备份-${timestamp}.json`, { version: 1, created_at: backup.createdAt, reason: backup.reason, ...backup.snapshot })
  })
  app.get('/api/rules/export/current', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); download(response, '当前规则备份.json', { categories: repository.customCategories(), item_types: repository.itemTypes() }) })
  app.get('/api/rules/export/effective', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); download(response, '当前有效规则.json', repository.effectiveRules()) })
  const ruleAdminOnly: express.RequestHandler = (request, _response, next) => {
    try { requireRuleAdministrator(request as AuthenticatedRequest); next() }
    catch (error) { next(error) }
  }
  app.post('/api/rules/import', ruleAdminOnly, upload.single('file'), (request, response) => {
    const actor = requireRuleAdministrator(request as AuthenticatedRequest)
    let payload: unknown = request.body
    if (request.file) { try { payload = JSON.parse(request.file.buffer.toString('utf8')) } catch { throw new HttpError(400, '规则备份文件不是有效 JSON') } }
    const imported = repository.replaceCustomRules(payload, actor)
    response.json({ ...imported, ...finalizeRuleChange(actor) })
  })
  app.post('/api/rules/test', ruleAdminOnly, ruleTestUpload.single('file'), async (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    if (!request.file) throw new HttpError(400, '请选择一个 PDF 文件')
    const filename = sanitizeFilename(request.file.originalname)
    try {
      const extraction = await extractPdfText(request.file.path, options.ocrPage, filename)
      const classified = classify(extraction.text, filename, filename, repository.effectiveRules(), userCategoryFolders())
      response.json({
        extraction: { method: extraction.method, text_chars: extraction.text.length, pages_processed: extraction.pagesProcessed, pages_total: extraction.pagesTotal, truncated: extraction.truncated },
        extracted_text_preview: extraction.text.slice(0, 2_000),
        result: requireReviewForTruncatedScan(classified, extraction),
      })
    } finally { await rm(request.file.path, { force: true }) }
  })
  app.get('/api/audit', (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    response.json({ audit: repository.listAudit(sharedAuditActions).map((entry) => ({ ...entry, who: { authUserId: entry.actorAuthUserId, displayName: entry.actorDisplayName }, when: entry.createdAt })) })
  })
  app.get('/api/settings/pdf-export', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以查看 PDF 导出设置')
    response.json({ config: repository.getPdfExportSettings(), can_manage: true })
  })
  app.patch('/api/settings/pdf-export', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以修改 PDF 导出设置')
    response.json({ config: repository.updatePdfExportSettings(request.body, actor), can_manage: true })
  })
  app.use('/api/batches', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) { next(); return }
      options.feishuIntegration.assertUserSetupReady(actor)
      next()
    } catch (error) { next(error) }
  })
  app.post('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.status(201).json({ batch: repository.createBatch(payload.title, actor) })
  })
  app.patch('/api/batches/:id/pdf-corners', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    response.status(410).json({ message: 'PDF 信息栏已改为系统级导出设置' })
  })
  app.get('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json({ batches: repository.listBatches(actor.authUserId) })
  })
  app.delete('/api/batches', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      // Mark every draft before touching files so a retry can safely resume the
      // same all-or-nothing workbench replacement after storage cleanup fails.
      const deletion = repository.beginWorkbenchDeletion(actor)
      await deleteStoredBatchFiles(deletion.storedPaths, storageDir)
      repository.deleteMarkedWorkbench(deletion.batchIds, actor)
      response.json({ deleted: deletion.batchIds })
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/items', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!repository.getBatch(stringParam(request, 'id'), actor.authUserId)) throw new HttpError(404, '未找到该批次')
      next()
    } catch (error) { next(error) }
  }, (request, response, next) => {
    batchUpload.array('files', 100)(request, response, (error) => {
      if (!error) { next(); return }
      removeBatchUploadFiles(batchUploadFiles(request)).then(() => next(error), next)
    })
  }, async (request, response, next) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const files = batchUploadFiles(request)
    const writtenPaths: string[] = []
    const committedPaths = new Set<string>()
    try {
      if (!files.length) throw new HttpError(400, '请至少上传一个 PDF、JPG 或 PNG 文件')
      assertBatchUploadTotalSize(files)
      const batch = repository.getBatch(batchId, actor.authUserId)
      if (!batch) throw new HttpError(404, '未找到该批次')
      const batchDir = join(storageDir, batchId)
      await mkdir(batchDir, { recursive: true })
      const prepared: UploadBatchItem[] = []
      const preparedAttachments: UploadBatchAttachment[] = []
      const effectiveRules = repository.effectiveRules()
      const rawRequestedCategory = isPlainObject(request.body) ? request.body.category : undefined
      if (rawRequestedCategory !== undefined && typeof rawRequestedCategory !== 'string') throw new HttpError(400, '所选本次文件分类无效')
      const requestedCategory = rawRequestedCategory?.trim() ?? ''
      if (requestedCategory && !effectiveRules.categories.some((category) => category.name === requestedCategory)) throw new HttpError(400, '所选本次文件分类不存在，请刷新后重新选择')
      const categoryFolders = userCategoryFolders()
      for (const file of files) {
        const id = randomUUID()
        const originalFilename = sanitizeFilename(file.originalname)
        const storedPath = join(batchDir, `${id}-${storedFilename(originalFilename)}`)
        await rename(file.path, storedPath)
        writtenPaths.push(storedPath)
        const fileData = await readFile(storedPath)
        const mediaType = storedMediaType(fileData, originalFilename)
        const extraction = mediaType === 'application/pdf'
          ? await extractPdfText(fileData, options.ocrPage, originalFilename)
          : await extractImageText(fileData, options.ocrPage)
        const text = extraction.text
        const classified = classify(text, originalFilename, originalFilename, effectiveRules, categoryFolders)
        const result = requireReviewForTruncatedScan(classified, extraction)
        if (isItineraryResult(result, text)) {
          preparedAttachments.push({
            id,
            kind: 'itinerary',
            originalFilename,
            storedPath,
            storedSizeBytes: file.size,
            mediaType,
            contentSha256: createHash('sha256').update(fileData).digest('hex'),
          })
          continue
        }
        const classificationCategory = requestedCategory || result.category
        const isException = !requestedCategory && (result.category === REVIEW_DIR || result.category === UNREADABLE_DIR)
        const matchedItemTypeKeys = repository.effectiveItemTypes().filter((itemType) => itemType.keywords.some((keyword) => result.matched_keywords.includes(keyword))).map((itemType) => itemType.key)
        const amount = recognizeInvoiceAmount(text, 'layout' in extraction ? extraction.layout : undefined)
        const tax = recognizeInvoiceTax(text, amount.amountCents)
        prepared.push({
          id,
          kind: 'invoice',
          originalFilename,
          storedPath,
          storedSizeBytes: file.size,
          mediaType,
          recognitionMethod: extraction.method,
          contentSha256: createHash('sha256').update(fileData).digest('hex'),
          invoiceIdentity: extractInvoiceIdentity(text, 'layout' in extraction ? extraction.layout : undefined),
          extractedText: text.slice(0, MAX_CLASSIFICATION_TEXT_CHARS),
          extractedTextExcerpt: text.trim().slice(0, 2_000),
          matchedItemTypeKeys,
          classificationCategory,
          classificationStatus: requestedCategory ? 'confirmed' : isException ? 'exception' : 'auto',
          amountCents: amount.amountCents,
          amountVerificationStatus: amount.status,
          invoiceType: tax.invoiceType,
          taxAmountCents: tax.taxAmountCents,
          ...(isException ? { exception: { reason: result.reason, candidates: result.candidates, matchedKeywords: result.matched_keywords } } : {}),
        })
      }
      const added = repository.addBatchUpload(batchId, actor.authUserId, prepared, preparedAttachments, actor)
      for (const item of prepared) committedPaths.add(item.storedPath)
      for (const attachment of preparedAttachments) committedPaths.add(attachment.storedPath)
      response.status(201).json({ ...added, excluded_itineraries: [] })
    } catch (error) {
      await Promise.all([removeBatchUploadFiles(files), ...writtenPaths.filter((path) => !committedPaths.has(path)).map((path) => rm(path, { force: true }))])
      next(error)
    }
  })
  app.post('/api/batches/:id/attachments', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!repository.getBatch(stringParam(request, 'id'), actor.authUserId)) throw new HttpError(404, '未找到该批次')
      next()
    } catch (error) { next(error) }
  }, (request, response, next) => {
    attachmentUpload.array('files', 20)(request, response, (error) => {
      if (!error) { next(); return }
      removeBatchUploadFiles(batchUploadFiles(request)).then(() => next(error), next)
    })
  }, async (request, response, next) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const files = batchUploadFiles(request)
    const writtenPaths: string[] = []
    try {
      if (!files.length) throw new HttpError(400, '请至少上传一个出租车票行程单')
      assertBatchUploadTotalSize(files)
      const batchDir = join(storageDir, batchId)
      await mkdir(batchDir, { recursive: true })
      const attachments: UploadBatchAttachment[] = []
      for (const file of files) {
        const id = randomUUID()
        const originalFilename = sanitizeFilename(file.originalname)
        const storedPath = join(batchDir, `${id}-${storedFilename(originalFilename)}`)
        await rename(file.path, storedPath)
        writtenPaths.push(storedPath)
        const fileData = await readFile(storedPath)
        attachments.push({
          id,
          kind: 'itinerary',
          originalFilename,
          storedPath,
          storedSizeBytes: file.size,
          mediaType: storedMediaType(fileData, originalFilename),
          contentSha256: createHash('sha256').update(fileData).digest('hex'),
        })
      }
      const saved = repository.addBatchAttachments(batchId, actor.authUserId, attachments, actor)
      response.status(201).json({ attachments: saved })
    } catch (error) {
      await Promise.all([removeBatchUploadFiles(files), ...writtenPaths.map((path) => rm(path, { force: true }))])
      next(error)
    }
  })
  app.get('/api/batches/:id/attachments/:attachmentId/file', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const detail = repository.getBatchExportDetail(stringParam(request, 'id'), actor.authUserId)
      const attachment = detail?.attachments.find((entry) => entry.id === stringParam(request, 'attachmentId') && entry.status === 'active')
      if (!attachment) throw new HttpError(404, '未找到该行程单附件')
      response.type(attachment.media_type)
      response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(attachment.original_filename)}`)
      response.sendFile(resolve(attachment.stored_path), (error) => { if (error) next(error) })
    } catch (error) { next(error) }
  })
  app.delete('/api/batches/:id/attachments/:attachmentId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      const attachmentId = stringParam(request, 'attachmentId')
      const attachment = repository.beginBatchAttachmentDeletion(batchId, attachmentId, actor)
      await deleteStoredBatchFiles([attachment.stored_path], storageDir)
      repository.deleteMarkedBatchAttachment(batchId, attachmentId, actor)
      response.json({ deleted: attachmentId })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const detail = repository.getBatchDetail(stringParam(request, 'id'), actor.authUserId)
    if (!detail) throw new HttpError(404, '未找到该批次')
    response.json(detail)
  })
  app.post('/api/batches/:id/recognize-missing', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      const detail = repository.getBatchExportDetail(batchId, actor.authUserId)
      if (!detail) throw new HttpError(404, '未找到该批次')
      for (const item of detail.items.filter((entry) => entry.media_type === 'application/pdf' && entry.recognition_method === 'none')) {
        const data = await readPdfFile(item.stored_path)
        const extraction = await extractPdfText(data, options.ocrPage, item.original_filename)
        const amount = recognizeInvoiceAmount(extraction.text, 'layout' in extraction ? extraction.layout : undefined)
        const tax = recognizeInvoiceTax(extraction.text, amount.amountCents)
        repository.refreshBatchItemRecognition(batchId, item.id, {
          recognitionMethod: extraction.method,
          extractedText: extraction.text.slice(0, MAX_CLASSIFICATION_TEXT_CHARS),
          invoiceIdentity: extractInvoiceIdentity(extraction.text, 'layout' in extraction ? extraction.layout : undefined),
          amountCents: amount.amountCents,
          amountVerificationStatus: amount.status,
          invoiceType: tax.invoiceType,
          taxAmountCents: tax.taxAmountCents,
        }, actor)
      }
      const refreshed = repository.getBatchDetail(batchId, actor.authUserId)
      if (!refreshed) throw new HttpError(404, '未找到该批次')
      response.json(refreshed)
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/items/:itemId/recognize', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      const itemId = stringParam(request, 'itemId')
      const payload = isPlainObject(request.body) ? request.body : {}
      const category = typeof payload.category === 'string' ? payload.category.trim() : ''
      const effectiveRules = repository.effectiveRules()
      if (!category || !effectiveRules.categories.some((entry) => entry.name === category)) throw new HttpError(400, '请选择有效的识别模块')
      const detail = repository.getBatchExportDetail(batchId, actor.authUserId)
      const item = detail?.items.find((entry) => entry.id === itemId)
      if (!item) throw new HttpError(404, '未找到该发票')
      if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以重新识别')
      const fileData = await readFile(item.stored_path)
      const extraction = item.media_type === 'application/pdf'
        ? await extractPdfText(fileData, options.ocrPage, item.original_filename)
        : await extractImageText(fileData, options.ocrPage)
      const classified = classify(extraction.text, item.original_filename, item.original_filename, effectiveRules, userCategoryFolders())
      const matchedItemTypeKeys = repository.effectiveItemTypes()
        .filter((itemType) => itemType.keywords.some((keyword) => classified.matched_keywords.includes(keyword)))
        .map((itemType) => itemType.key)
      const amount = recognizeInvoiceAmount(extraction.text, 'layout' in extraction ? extraction.layout : undefined)
      const tax = recognizeInvoiceTax(extraction.text, amount.amountCents)
      response.json({ item: repository.rerecognizeBatchItem(batchId, itemId, {
        recognitionMethod: extraction.method,
        extractedText: extraction.text.slice(0, MAX_CLASSIFICATION_TEXT_CHARS),
        invoiceIdentity: extractInvoiceIdentity(extraction.text, 'layout' in extraction ? extraction.layout : undefined),
        matchedItemTypeKeys,
        classificationCategory: category,
        amountCents: amount.amountCents,
        amountVerificationStatus: amount.status,
        invoiceType: tax.invoiceType,
        taxAmountCents: tax.taxAmountCents,
      }, actor) })
    } catch (error) { next(error) }
  })
  app.delete('/api/batches/:id/items/:itemId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      const itemId = stringParam(request, 'itemId')
      // Mark first so uploads, reclassification, reorder, and export cannot race the
      // file cleanup. A failed cleanup remains safely retryable through this route.
      const deletion = repository.beginBatchItemDeletion(batchId, itemId, actor)
      await deleteStoredBatchFiles(deletion.storedPaths, storageDir)
      repository.deleteMarkedBatchItem(batchId, itemId, actor)
      response.json({ deleted: itemId })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id/items/:itemId/file', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const detail = repository.getBatchExportDetail(stringParam(request, 'id'), actor.authUserId)
      const item = detail?.items.find((entry) => entry.id === stringParam(request, 'itemId'))
      if (!item) throw new HttpError(404, '未找到该发票文件')
      response.type(item.media_type)
      response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(item.original_filename)}`)
      response.sendFile(resolve(item.stored_path), (error) => { if (error) next(error) })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id/items/:itemId/readable-preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const detail = repository.getBatchExportDetail(stringParam(request, 'id'), actor.authUserId)
      const item = detail?.items.find((entry) => entry.id === stringParam(request, 'itemId'))
      if (!item) throw new HttpError(404, '未找到该发票文件')
      if (item.media_type !== 'application/pdf') throw new HttpError(400, '该文件不是 PDF，无法生成高清预览')
      const rawPageNumber = typeof request.query.page === 'string' ? Number(request.query.page) : 1
      if (!Number.isInteger(rawPageNumber) || rawPageNumber < 1 || rawPageNumber > 20) throw new HttpError(400, 'PDF 预览页码必须是 1 到 20 的整数')
      const cacheKey = `${item.id}:${rawPageNumber}`
      let previewPromise = readablePreviewCache.get(cacheKey)
      if (!previewPromise) {
        previewPromise = renderPdfPreview(resolve(item.stored_path), rawPageNumber)
        readablePreviewCache.set(cacheKey, previewPromise)
        previewPromise.catch(() => { if (readablePreviewCache.get(cacheKey) === previewPromise) readablePreviewCache.delete(cacheKey) })
        if (readablePreviewCache.size > 4) readablePreviewCache.delete(readablePreviewCache.keys().next().value!)
      }
      const preview = await previewPromise
      response.type('image/png')
      response.setHeader('Cache-Control', 'private, max-age=3600')
      response.send(preview)
    } catch (error) {
      next(error instanceof PdfPreviewError ? new HttpError(503, error.message) : error)
    }
  })
  app.delete('/api/batches/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      // Persist the deletion lock before snapshotting paths.  Concurrent uploads and
      // other batch mutations then fail instead of committing after this snapshot.
      const deletion = repository.beginBatchDeletion(batchId, actor)
      // A failed cleanup deliberately leaves the persisted deletion lock in place.
      // Retrying this endpoint reuses the same metadata and idempotently finishes it.
      await deleteStoredBatchFiles(deletion.storedPaths, storageDir)
      repository.deleteMarkedBatch(batchId, actor)
      response.json({ deleted: batchId })
    } catch (error) { next(error) }
  })
  app.patch('/api/batches/:id/items/reorder', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json({ items: repository.reorderBatchItems(stringParam(request, 'id'), payload.order, actor) })
  })
  app.patch('/api/batches/:id/items/category', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json(repository.reclassifyBatchItems(stringParam(request, 'id'), request.body, actor))
  })
  app.patch('/api/batches/:id/items/:itemId', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json(repository.updateBatchItem(stringParam(request, 'id'), stringParam(request, 'itemId'), request.body, actor))
  })
  app.post('/api/batches/:id/exceptions/:exceptionId/resolve', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const result = repository.resolveBatchException(stringParam(request, 'id'), stringParam(request, 'exceptionId'), request.body, actor)
    if (isPlainObject(request.body) && request.body.applyAsDefault === true) finalizeRuleChange(actor)
    response.json(result)
  })
  app.get('/api/batches/:id/export.xlsx', async (request, response, next) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    let releaseExport: (() => void) | undefined
    try {
      const detail = repository.beginBatchExport(batchId, actor.authUserId)
      let released = false
      releaseExport = () => { if (released) return; released = true; repository.releaseBatchExport(batchId, actor.authUserId) }
      response.once('finish', releaseExport)
      response.once('close', releaseExport)
      assertNoOpenBatchExceptions(detail.exceptions)
      assertNoDuplicateInvoices(detail.items)
      assertBatchInformationConfirmed(detail.items)
      const payload = await buildExpenseWorkbook(detail)
      repository.recordBatchExport(batchId, actor.authUserId, 'xlsx', actor)
      response.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      response.attachment('报销台账.xlsx')
      releaseExport()
      response.send(payload)
    } catch (error) { releaseExport?.(); next(error) }
  })
  app.get('/api/batches/:id/export.pdf', async (request, response, next) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    let releaseExport: (() => void) | undefined
    try {
      const detail = repository.beginBatchExport(batchId, actor.authUserId)
      let released = false
      releaseExport = () => { if (released) return; released = true; repository.releaseBatchExport(batchId, actor.authUserId) }
      response.once('finish', releaseExport)
      response.once('close', releaseExport)
      assertNoOpenBatchExceptions(detail.exceptions)
      assertNoDuplicateInvoices(detail.items)
      assertBatchInformationConfirmed(detail.items)
      const pdfExportSettings = repository.getPdfExportSettings()
      const exportDate = reimbursementDate(now())
      const payload = await buildExpensePdf(detail, { exportDate, pdfExportSettings, pdfFontPath, readPdfFile })
      repository.recordBatchExport(batchId, actor.authUserId, 'pdf', actor)
      response.type('application/pdf')
      response.attachment('报销材料合并.pdf')
      releaseExport()
      response.send(payload)
    } catch (error) { releaseExport?.(); next(error) }
  })
  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) { next(error); return }
    if (error instanceof multer.MulterError) { response.status(400).json({ message: '上传文件超过限制或格式无效' }); return }
    if (error instanceof InvalidPdfError) { response.status(400).json({ message: error.message }); return }
    if (error instanceof PdfOcrError) { response.status(503).json({ message: error.message }); return }
    if (error instanceof HttpError) { if (shouldRecover(request, error.status)) { response.redirect(tradaAuthRecoveryPath('expenses', error.status)); return }; response.status(error.status).json({ message: error.message }); return }
    console.error('expenses.unhandled_error', error instanceof Error ? error.message : 'unknown error')
    response.status(500).json({ message: '服务器内部错误' })
  })
  return app
}
