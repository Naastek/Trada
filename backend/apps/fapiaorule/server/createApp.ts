import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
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

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import { extractImageText, extractPdfText, InvalidPdfError, PdfOcrError, type OcrPage } from './pdfTextExtractor.js'
import { builtInItemTypeSet, builtInRuleSet, classify, LEGACY_CATEGORY_MAP, MAX_CLASSIFICATION_TEXT_CHARS, REVIEW_DIR, UNREADABLE_DIR, type ClassificationResult } from './ruleEngine.js'
import { DELETED_ITEM_TYPE_NOTE, type AuditActor, type BatchException, type BatchItem, type BatchItemForExport, type Repository, type UploadBatchItem } from './repository.js'

export interface CreateAppOptions extends AuthOptions { internalPlatformToken?: string; storageDir?: string; pdfFontPath?: string; removeStoredBatchFiles?: (paths: string[], storageDir: string) => Promise<void>; readPdfFile?: (path: string) => Promise<Buffer>; ocrPage?: OcrPage }
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } })
/** Keep below the deployed 50m proxy limit, including multipart framing. */
export const MAX_REQUEST_UPLOAD_BYTES = 48 * 1024 * 1024
const sharedAuditActions = new Set([
  'category_saved',
  'category_deleted',
  'category_override_reset',
  'item_type_saved',
  'item_type_moved',
  'item_type_deleted',
  'item_type_override_reset',
  'custom_rules_imported',
  'pending_items_reclassified',
])

function constantTimeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }
function requireInternalToken(request: express.Request, token: string) { if (!token || !constantTimeEqual(request.get('x-trada-internal-token') ?? '', token)) throw new HttpError(401, '内部接口认证失败') }
function stringParam(request: express.Request, key: string) { const value = request.params[key]; return Array.isArray(value) ? value[0] ?? '' : value ?? '' }
function isPlainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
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
function isItineraryResult(result: { matched_keywords: string[] }, filename = '', text = '') {
  const evidence = `${filename}\n${text}`.normalize('NFKC').replace(/\s+/gu, '')
  return result.matched_keywords.includes('行程单') || evidence.includes('行程单')
}
export function assertBatchUploadTotalSize(files: ReadonlyArray<{ size: number }>) {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_REQUEST_UPLOAD_BYTES) throw new HttpError(400, '本次上传总大小超过 48 MiB，请拆分为多次上传。')
}
function batchUploadFiles(request: express.Request): Express.Multer.File[] { return Array.isArray(request.files) ? request.files : [] }
async function removeBatchUploadFiles(files: ReadonlyArray<Express.Multer.File | { path: string }>) { await Promise.all(files.map((file) => rm(file.path, { force: true }))) }
export function createBatchUpload(storageDir: string, maxTotalBytes = MAX_REQUEST_UPLOAD_BYTES) {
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
              const total = ((request as express.Request & { fapiaoruleUploadBytes?: number }).fapiaoruleUploadBytes ?? 0) + chunk.length
              ;(request as express.Request & { fapiaoruleUploadBytes?: number }).fapiaoruleUploadBytes = total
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
    limits: { fileSize: 15 * 1024 * 1024, files: 100 },
  })
}
export function extractInvoiceAmountCents(text: string): number | null {
  const normalized = text.replace(/[,，]/g, '').replace(/\s+/g, ' ')
  const patterns = [
    /(?:价税合计|小写|合计金额|合\s*计|总额)[^\d¥￥]{0,24}[¥￥]\s*(\d+(?:\.\d{1,2})?)/giu,
    /(?:价税合计|小写|合计金额|合\s*计|总额)[^\d]{0,24}(\d+\.\d{1,2})/giu,
    /金额[^\d¥￥]{0,16}[¥￥]\s*(\d+(?:\.\d{1,2})?)/giu,
    /金额[^\d]{0,16}(\d+\.\d{1,2})/giu,
    /[¥￥]\s*(\d+(?:\.\d{1,2})?)/gu,
  ]
  for (const pattern of patterns) {
    const matches = [...normalized.matchAll(pattern)]
      .map((match) => Number(match[1]))
      .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100_000_000)
    if (matches.length) return Math.round(matches.at(-1)! * 100)
  }
  return null
}
export function extractInvoiceIdentity(text: string): string | null {
  const lines = text.normalize('NFKC').split(/\r?\n/u).map((line) => line.replace(/[ \t]/gu, ''))
  const labeledDigits = (matchesLabel: (line: string) => boolean, allowedLengths: ReadonlySet<number>) => {
    for (let index = 0; index < lines.length; index += 1) {
      if (!matchesLabel(lines[index]!)) continue
      const candidates = [lines[index]!, lines[index + 1] ?? '']
      for (const candidate of candidates) {
        const digits = candidate.match(/\d+/gu)?.join('') ?? ''
        if (allowedLengths.has(digits.length)) return digits
      }
    }
    return null
  }
  const code = labeledDigits((line) => line.includes('发票代码'), new Set([10, 12]))
    ?? labeledDigits((line) => line.includes('发') && line.includes('代'), new Set([10, 12]))
  const number = labeledDigits((line) => line.includes('发票号码'), new Set([8, 20]))
    ?? labeledDigits((line) => line.includes('发') && line.includes('号'), new Set([8, 20]))
  return code && number ? `${code}:${number}` : null
}
type StoredMediaType = 'application/pdf' | 'image/jpeg' | 'image/png'
function storedMediaType(data: Buffer, filename: string): StoredMediaType {
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (/\.pdf$/iu.test(filename)) throw new InvalidPdfError(filename)
  throw new HttpError(400, `仅支持 PDF、JPG 或 PNG 文件：${filename}`)
}
function exportRows<T extends BatchItem>(items: T[]) { return items.filter((item) => !item.paired_item_id) }
function assertNoOpenBatchExceptions(exceptions: BatchException[]) {
  const openExceptionCount = exceptions.filter((exception) => exception.status === 'open').length
  if (openExceptionCount) throw new HttpError(400, `还有 ${openExceptionCount} 项未处理，请先在分类审核中处理完所有异常再导出。`)
}
function compactLabel(value: string, max = 28) { const clean = value.replace(/\s+/g, ' ').trim(); return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean }
function drawCornerLabel(page: PDFPage, font: PDFFont, text: string, corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') {
  const margin = 12
  const paddingX = 5
  const paddingY = 3
  const fontSize = 8
  const width = Math.min(font.widthOfTextAtSize(text, fontSize), page.getWidth() - margin * 2) + paddingX * 2
  const height = fontSize + paddingY * 2
  const x = corner.endsWith('right') ? page.getWidth() - margin - width : margin
  const y = corner.startsWith('top') ? page.getHeight() - margin - height : margin
  page.drawRectangle({ x, y, width, height, color: rgb(1, 1, 1), opacity: 0.9, borderColor: rgb(0.12, 0.28, 0.22), borderWidth: 0.5, borderOpacity: 0.45 })
  page.drawText(text, { x: x + paddingX, y: y + paddingY + 0.5, size: fontSize, font, color: rgb(0.08, 0.16, 0.13) })
}

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  const internalToken = options.internalPlatformToken ?? 'dev-internal-token'
  const storageDir = options.storageDir ?? resolve(process.cwd(), 'data/uploads')
  const pdfFontPath = options.pdfFontPath ?? resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf')
  const batchUpload = createBatchUpload(storageDir)
  const ruleTestUpload = multer({ dest: join(storageDir, '.rule-tests'), limits: { fileSize: 15 * 1024 * 1024, files: 1 } })
  const deleteStoredBatchFiles = options.removeStoredBatchFiles ?? removeStoredBatchFiles
  const readPdfFile = options.readPdfFile ?? readFile
  app.use(express.json({ limit: '1mb' }))
  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => { requireInternalToken(request, internalToken); repository.checkHealth(); response.json({ ok: true }) })
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })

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
    try { return repository.reclassifyOpenInvoiceExceptions(actor) }
    catch { throw new HttpError(503, '规则已保存，但待确认项目自动重算失败；请稍后再次保存任一规则以重试。') }
  }

  app.get('/api/rules/state', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    response.json(ruleState())
  })
  app.put('/api/rules/categories', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); const category = repository.saveCategory(request.body, actor); response.json({ category, reclassified_items: reclassifyAfterRuleChange(actor) }) })
  app.delete('/api/rules/categories/:name', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); const name = stringParam(request, 'name'); repository.deleteCategory(name, actor); reclassifyAfterRuleChange(actor); response.json({ deleted: name }) })
  app.post('/api/rules/categories/:name/reset', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    repository.resetBuiltInOverride(stringParam(request, 'name'), actor)
    response.json({ ...ruleState(), reclassified_items: reclassifyAfterRuleChange(actor) })
  })
  app.put('/api/rules/item-types', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); const itemType = repository.saveItemType(request.body, actor); response.json({ item_type: itemType, reclassified_items: reclassifyAfterRuleChange(actor) }) })
  app.patch('/api/rules/item-types/:key/category', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (typeof payload.default_category !== 'string') throw new HttpError(400, 'default_category 必须是文本')
    const itemType = repository.moveItemTypeCategory(stringParam(request, 'key'), payload.default_category, actor)
    response.json({ item_type: itemType, reclassified_items: reclassifyAfterRuleChange(actor) })
  })
  app.delete('/api/rules/item-types/:key', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); const key = stringParam(request, 'key'); repository.deleteItemType(key, actor); reclassifyAfterRuleChange(actor); response.json({ deleted: key }) })
  app.post('/api/rules/item-types/:key/reset', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); repository.resetItemTypeOverride(stringParam(request, 'key'), actor); response.json({ ...ruleState(), reclassified_items: reclassifyAfterRuleChange(actor) }) })
  app.get('/api/rules/export/custom', (request, response) => { requireActor(request as AuthenticatedRequest); download(response, '自定义规则.json', { categories: repository.customCategories(), item_types: repository.itemTypes() }) })
  app.get('/api/rules/export/effective', (request, response) => { requireActor(request as AuthenticatedRequest); download(response, '当前有效规则.json', repository.effectiveRules()) })
  app.post('/api/rules/import', upload.single('file'), (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    let payload: unknown = request.body
    if (request.file) { try { payload = JSON.parse(request.file.buffer.toString('utf8')) } catch { throw new HttpError(400, '自定义规则.json 不是有效 JSON') } }
    response.json({ ...repository.replaceCustomRules(payload, actor), reclassified_items: reclassifyAfterRuleChange(actor) })
  })
  app.post('/api/rules/test', ruleTestUpload.single('file'), async (request, response) => {
    requireActor(request as AuthenticatedRequest)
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
    requireActor(request as AuthenticatedRequest)
    response.json({ audit: repository.listAudit(sharedAuditActions).map((entry) => ({ ...entry, who: { authUserId: entry.actorAuthUserId, displayName: entry.actorDisplayName }, when: entry.createdAt })) })
  })
  app.post('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.status(201).json({ batch: repository.createBatch(payload.title, actor) })
  })
  app.get('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json({ batches: repository.listBatches(actor.authUserId) })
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
    try {
      if (!files.length) throw new HttpError(400, '请至少上传一个 PDF、JPG 或 PNG 文件')
      assertBatchUploadTotalSize(files)
      const batch = repository.getBatch(batchId, actor.authUserId)
      if (!batch) throw new HttpError(404, '未找到该批次')
      const batchDir = join(storageDir, batchId)
      await mkdir(batchDir, { recursive: true })
      const prepared: UploadBatchItem[] = []
      const excludedItineraries: string[] = []
      const effectiveRules = repository.effectiveRules()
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
        if (isItineraryResult(result, originalFilename, text)) {
          await rm(storedPath, { force: true })
          excludedItineraries.push(originalFilename)
          continue
        }
        const isException = result.category === REVIEW_DIR || result.category === UNREADABLE_DIR
        const matchedItemTypeKeys = repository.effectiveItemTypes().filter((itemType) => itemType.keywords.some((keyword) => result.matched_keywords.includes(keyword))).map((itemType) => itemType.key)
        prepared.push({
          id,
          kind: 'invoice',
          originalFilename,
          storedPath,
          storedSizeBytes: file.size,
          mediaType,
          contentSha256: createHash('sha256').update(fileData).digest('hex'),
          invoiceIdentity: extractInvoiceIdentity(text),
          extractedText: text.slice(0, MAX_CLASSIFICATION_TEXT_CHARS),
          extractedTextExcerpt: text.trim().slice(0, 2_000),
          matchedItemTypeKeys,
          classificationCategory: result.category,
          classificationStatus: isException ? 'exception' : 'auto',
          amountCents: extractInvoiceAmountCents(text),
          reimbursementPerson: actor.displayName,
          ...(isException ? { exception: { reason: result.reason, candidates: result.candidates, matchedKeywords: result.matched_keywords } } : {}),
        })
      }
      const added = prepared.length ? repository.addBatchItems(batchId, actor.authUserId, prepared, actor) : (repository.checkMutableBatch(batchId, actor.authUserId), { items: [], exceptions: [] })
      response.status(201).json({ ...added, excluded_itineraries: excludedItineraries })
    } catch (error) {
      await Promise.all([removeBatchUploadFiles(files), ...writtenPaths.map((path) => rm(path, { force: true }))])
      next(error)
    }
  })
  app.get('/api/batches/:id', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const detail = repository.getBatchDetail(stringParam(request, 'id'), actor.authUserId)
    if (!detail) throw new HttpError(404, '未找到该批次')
    response.json(detail)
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
  app.patch('/api/batches/:id/items/:itemId', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json(repository.updateBatchItem(stringParam(request, 'id'), stringParam(request, 'itemId'), request.body, actor))
  })
  app.post('/api/batches/:id/exceptions/:exceptionId/resolve', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const result = repository.resolveBatchException(stringParam(request, 'id'), stringParam(request, 'exceptionId'), request.body, actor)
    if (isPlainObject(request.body) && request.body.applyAsDefault === true) reclassifyAfterRuleChange(actor)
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
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('报销台账')
      sheet.columns = [
        { header: '序号', key: 'number', width: 10 },
        { header: '发票名称', key: 'filename', width: 42 },
        { header: '归属的报销类目', key: 'category', width: 24 },
        { header: '金额', key: 'amount', width: 16, style: { numFmt: '¥#,##0.00' } },
        { header: '备注', key: 'note', width: 42 },
        { header: '报销人', key: 'person', width: 18 },
      ]
      exportRows(detail.items).forEach((item, index) => sheet.addRow({ number: index + 1, filename: item.original_filename, category: item.classification_category ?? '', amount: item.amount_cents === null ? null : item.amount_cents / 100, note: item.note, person: item.reimbursement_person }))
      sheet.getRow(1).font = { bold: true }
      sheet.views = [{ state: 'frozen', ySplit: 1 }]
      sheet.autoFilter = { from: 'A1', to: 'F1' }
      repository.recordBatchExport(batchId, actor.authUserId, 'xlsx', actor)
      response.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      response.attachment('报销台账.xlsx')
      const payload = Buffer.from(await workbook.xlsx.writeBuffer())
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
      const output = await PDFDocument.create()
      output.registerFontkit(fontkit)
      let annotationFont: PDFFont
      try { annotationFont = await output.embedFont(await readPdfFile(pdfFontPath), { subset: false }) }
      catch { throw new HttpError(503, 'PDF 中文标注字体不可用，请检查 Fapiao 字体资源。') }
      const pairedItineraries = new Map<string, BatchItemForExport[]>()
      for (const itinerary of detail.items.filter((item) => item.paired_item_id)) {
        const entries = pairedItineraries.get(itinerary.paired_item_id!) ?? []
        entries.push(itinerary)
        pairedItineraries.set(itinerary.paired_item_id!, entries)
      }
      for (const [index, item] of exportRows(detail.items).entries()) {
        const sourceItems = [item, ...(pairedItineraries.get(item.id) ?? [])]
        for (const source of sourceItems) {
          const sourceData = await readPdfFile(source.stored_path)
          let pages: PDFPage[]
          if (source.media_type === 'application/pdf') {
            let pdf: PDFDocument
            try { pdf = await PDFDocument.load(sourceData) } catch { throw new HttpError(400, `文件不是有效 PDF：${source.original_filename}`) }
            pages = await output.copyPages(pdf, pdf.getPageIndices())
          } else {
            const normalizedImage = source.media_type === 'image/png'
              ? await sharp(sourceData, { limitInputPixels: 40_000_000 }).rotate().png().toBuffer()
              : await sharp(sourceData, { limitInputPixels: 40_000_000 }).rotate().jpeg({ quality: 92 }).toBuffer()
            const image = source.media_type === 'image/png' ? await output.embedPng(normalizedImage) : await output.embedJpg(normalizedImage)
            const maxWidth = 595.28; const maxHeight = 841.89
            const scale = Math.min(maxWidth / image.width, maxHeight / image.height)
            const page = output.addPage([image.width * scale, image.height * scale])
            page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() })
            pages = [page]
          }
          for (const page of pages) {
            drawCornerLabel(page, annotationFont, `序号 ${index + 1}`, 'top-left')
            drawCornerLabel(page, annotationFont, `用户 ${compactLabel(item.reimbursement_person)}`, 'top-right')
            drawCornerLabel(page, annotationFont, `类目 ${compactLabel(item.classification_category ?? '待确认')}`, 'bottom-left')
            drawCornerLabel(page, annotationFont, item.amount_cents === null ? '金额 待补充' : `金额 ¥${(item.amount_cents / 100).toFixed(2)}`, 'bottom-right')
            if (source.media_type === 'application/pdf') output.addPage(page)
          }
        }
      }
      repository.recordBatchExport(batchId, actor.authUserId, 'pdf', actor)
      response.type('application/pdf')
      response.attachment('报销材料合并.pdf')
      const payload = Buffer.from(await output.save())
      releaseExport()
      response.send(payload)
    } catch (error) { releaseExport?.(); next(error) }
  })
  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) { next(error); return }
    if (error instanceof multer.MulterError) { response.status(400).json({ message: '上传文件超过限制或格式无效' }); return }
    if (error instanceof InvalidPdfError) { response.status(400).json({ message: error.message }); return }
    if (error instanceof PdfOcrError) { response.status(503).json({ message: error.message }); return }
    if (error instanceof HttpError) { if (shouldRecover(request, error.status)) { response.redirect(tradaAuthRecoveryPath('fapiaorule', error.status)); return }; response.status(error.status).json({ message: error.message }); return }
    response.status(500).json({ message: '服务器内部错误' })
  })
  return app
}
