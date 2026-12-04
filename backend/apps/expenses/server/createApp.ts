import { SharedIdentityError,type IdentityBridge } from '@trada/feishu-identity'
import express from 'express'
import multer from 'multer'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerCapabilityRoutes } from './capabilityPermissions.js'
import { registerCapabilityGuards } from './capabilityPolicy.js'

import { getTradaApp } from '@trada/shared/appManifest'
import { TRADA_INTERNAL_PLATFORM_PATH,tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'

import { attachActor,requireActor,requireRuleAdministrator,type AuthenticatedRequest,type AuthOptions } from './auth.js'
import type { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { registerFeishuOauthPopupScript } from './feishuOauthPopup.js'
import { registerFeishuIngressRoutes } from './feishuRoutes.js'
import { registerFeishuTargetRoutes } from './feishuTargetRoutes.js'
import { HttpError } from './httpError.js'
import { renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'
import { InvalidPdfError,PdfOcrError,type OcrPage } from './pdfTextExtractor.js'
import { type AuditActor,type Repository } from './repository.js'
import { builtInRuleSet,LEGACY_CATEGORY_MAP } from './ruleEngine.js'
export { extractInvoiceAmountCents,recognizeInvoiceAmount,type InvoiceAmountRecognition } from './invoiceAmount.js'
export { extractInvoiceIdentity } from './invoiceIdentity.js'

import { createBatchUpload,MAX_REQUEST_UPLOAD_BYTES,removeStoredBatchFiles,requireInternalToken,shouldRecover,stringParam } from './expensesFields.js'
import { makeRuleState } from './expensesRuleState.js'
import { registerExpensesBatchRoutes } from './registerExpensesBatchRoutes.js'
import { registerExpensesFeishuRoutes } from './registerExpensesFeishuRoutes.js'
import { registerExpensesHistoryRoutes } from './registerExpensesHistoryRoutes.js'
import { registerExpensesRuleRoutes } from './registerExpensesRuleRoutes.js'

export { assertBatchInformationConfirmed,assertBatchUploadTotalSize,assertNoDuplicateInvoices,assertNoOpenBatchExceptions,buildExpensePdf,buildExpenseWorkbook,buildFeishuExpensePdf,createBatchUpload,exportRows,FEISHU_PDF_IMAGE_COMPRESSION,FEISHU_PDF_TARGET_BYTES,formatInvoiceAttachmentsSummary,isPdfMergeableMediaType,MAX_REQUEST_UPLOAD_BYTES,planExpensePdfPagination,planStandaloneInvoiceAttachments,reimbursementDate,storedAttachmentMediaType,storedFilename,validateFeishuMappingTarget } from './expensesFields.js'

export function resolveDefaultPdfFontPath(): string {
  for (const candidate of [
    fileURLToPath(new URL('./assets/NotoSansSC-Regular.ttf', import.meta.url)),
    fileURLToPath(new URL('../../server/assets/NotoSansSC-Regular.ttf', import.meta.url)),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')
}

export interface CreateAppOptions extends AuthOptions { identityBridge?: IdentityBridge; feishuIntegration?: ExpensesFeishuIntegration; validateFeishuMappingTarget?: (authUserId: string) => Promise<void>; internalPlatformToken?: string; storageDir?: string; pdfFontPath?: string; removeStoredBatchFiles?: (paths: string[], storageDir: string) => Promise<void>; readPdfFile?: (path: string) => Promise<Buffer>; renderPdfPreview?: (path: string, pageNumber: number) => Promise<Buffer>; ocrPage?: OcrPage; now?: () => Date }
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } })
export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  const appDefinition = getTradaApp('expenses')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  const internalToken = options.internalPlatformToken ?? 'dev-internal-token'
  const storageDir = options.storageDir ?? resolve(process.cwd(), 'data/uploads')
  const pdfFontPath = options.pdfFontPath ?? resolveDefaultPdfFontPath()
  const now = options.now ?? (() => new Date())
  const batchUpload = createBatchUpload(storageDir)
  const attachmentUpload = createBatchUpload(storageDir, MAX_REQUEST_UPLOAD_BYTES, 20)
  const ruleTestUpload = multer({ dest: join(storageDir, '.rule-tests'), limits: { fileSize: 15 * 1024 * 1024, files: 1 } })
  const deleteStoredBatchFiles = options.removeStoredBatchFiles ?? removeStoredBatchFiles
  const readPdfFile = options.readPdfFile ?? readFile
  const renderPdfPreview = options.renderPdfPreview ?? renderPdfPageWithPoppler
  const readablePreviewCache = new Map<string, Promise<Buffer>>()
  app.use(express.json({ limit: '1mb' }))
  registerCapabilityRoutes(app, repository.permissions, options.internalPlatformToken)
  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => { requireInternalToken(request, internalToken); repository.checkHealth(); response.json({ ok: true }) })
  registerFeishuIngressRoutes(app, { feishuIntegration: options.feishuIntegration, requireInternalToken: (request) => requireInternalToken(request, internalToken), connectionId: (request) => stringParam(request, 'connectionId') })
  registerFeishuOauthPopupScript(app)
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })
  registerCapabilityGuards(app, repository.permissions)
  app.use('/api', async (request,_response,next) => {
    if (!options.identityBridge || !options.feishuIntegration || !(request.path.startsWith('/feishu') || request.path.includes('/feishu/') || request.path==='/identity-connections')) {next();return}
    try {
      if ((request as AuthenticatedRequest).readonlyPreview) {next();return}
      await options.feishuIntegration.synchronizeSharedIdentity(requireActor(request as AuthenticatedRequest),request.headers.cookie??'',options.identityBridge)
      next()
    } catch(error) {next(error instanceof SharedIdentityError?new HttpError(error.status,error.message):error)}
  })
  registerFeishuTargetRoutes(app, options.feishuIntegration, Boolean(options.identityBridge))
  registerExpensesFeishuRoutes(app, { requireActor, repository, options, now })
  const ruleState = () => makeRuleState(repository)
  const userCategoryFolders = () => {
    const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
    return repository.customCategories().filter((category) => !baseNames.has(category.original_name ?? category.name) && !(category.original_name && LEGACY_CATEGORY_MAP.has(category.original_name))).map((category) => category.name)
  }
  const reclassifyAfterRuleChange = (actor: AuditActor) => {
    try { return repository.reclassifyRuleAffectedInvoices(actor) }
    catch { throw new HttpError(503, '规则已保存，但待确认项目自动重算失败；请稍后再次保存任一规则以重试。') }
  }
  const finalizeRuleChange = (actor: AuditActor) => ({ reclassified_items: reclassifyAfterRuleChange(actor) })

  const ctx = { requireActor, requireRuleAdministrator, repository, options, storageDir, pdfFontPath, now, batchUpload, attachmentUpload, ruleTestUpload, deleteStoredBatchFiles, readPdfFile, renderPdfPreview, readablePreviewCache, ruleState, userCategoryFolders, finalizeRuleChange, upload }
  registerExpensesHistoryRoutes(app, ctx)
  registerExpensesRuleRoutes(app, ctx)
  registerExpensesBatchRoutes(app, ctx)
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
