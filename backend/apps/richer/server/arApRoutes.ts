import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import express from 'express'
import type { Pool } from 'pg'
import { isInvoiceReturnReasonCode } from '@trada/core-db/pacta-fulfillment'
import { saveAndUpsertFolioFile } from '@trada/core-db/folio-master'
import type { RicherAuthenticatedRequest } from './auth.js'
import { requireRicherActor } from './auth.js'
import type { ContractVisionPreparer } from './contractVision.js'
import { validatedDocument, type DocumentStorage } from './documentStorage.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission } from './permissions.js'
import type { ArApCurrency, ArApDirection } from './arApLedgerMath.js'
import { ArApOpeningImportService, type OpeningImportManualMapping } from './arApOpeningImport.js'
import { ArApRepository, type PaymentKind } from './arApRepository.js'
import { MAX_INVOICE_PDF_PAGES, type InvoiceRecognizer } from './invoiceRecognition.js'

const MAX_EXCEL_BYTES = 10 * 1024 * 1024

export interface CreateArApRouterOptions {
  pool: Pick<Pool, 'query' | 'connect'>
  arApRepository: ArApRepository
  openingImportService: ArApOpeningImportService
  documentStorage: DocumentStorage
  storageDir?: string
  folioStorageDir?: string
  invoiceRecognizer?: InvoiceRecognizer
  visionPreparer?: ContractVisionPreparer
}

function assertNotReadonlyPreview(request: RicherAuthenticatedRequest, action = '此项财务写操作') {
  if (request.readonlyPreview || request.headers.cookie?.includes('passauth_readonly_preview=')) {
    throw new HttpError(403, `只读模拟期间禁止执行${action}`)
  }
}

function idempotencyKeyFrom(request: express.Request): string {
  const fromHeader = request.header('idempotency-key')?.trim()
  const fromBody = typeof request.body?.idempotencyKey === 'string' ? request.body.idempotencyKey.trim() : ''
  const key = fromHeader || fromBody
  if (!key) throw new HttpError(400, '缺少防重请求键（Idempotency-Key 或 idempotencyKey）')
  return key
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function extForMime(mimeType: string): string {
  if (mimeType === 'application/pdf') return '.pdf'
  if (mimeType === 'image/png') return '.png'
  return '.jpg'
}

export function createArApRouter(options: CreateArApRouterOptions) {
  const router = express.Router()
  const { pool, arApRepository, openingImportService, documentStorage } = options

  // =========================================================================
  // 1. Overview & Billable Sources
  // =========================================================================

  router.get('/overview', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const data = await arApRepository.getOverview(actor, {
        asOfDate: queryString(request.query.asOfDate) ?? null,
        currency: queryString(request.query.currency) as ArApCurrency | undefined,
      })
      response.json(data)
    } catch (error) {
      next(error)
    }
  })

  router.get('/billable-sources', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const rows = await arApRepository.listBillableSources(actor, {
        direction: queryString(request.query.direction) as ArApDirection | undefined,
        ownEntityId: queryString(request.query.ownEntityId),
        partyId: queryString(request.query.partyId),
        currency: queryString(request.query.currency) as ArApCurrency | undefined,
        onlyUnreconciled: request.query.onlyUnreconciled === 'true',
        onlyPendingValuation: request.query.onlyPendingValuation === 'true',
        asOfDate: queryString(request.query.asOfDate) ?? null,
      })
      response.json({ sources: rows })
    } catch (error) {
      next(error)
    }
  })

  // =========================================================================
  // 2. Statements (账期对账单)
  // =========================================================================

  router.get('/statements', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const statements = await arApRepository.listStatements(actor, {
        direction: queryString(request.query.direction) as ArApDirection | undefined,
        status: queryString(request.query.status),
        currency: queryString(request.query.currency) as ArApCurrency | undefined,
        partyId: queryString(request.query.partyId),
      })
      response.json({ statements })
    } catch (error) {
      next(error)
    }
  })

  router.get('/statements/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const statement = await arApRepository.getStatement(actor, String(request.params.id))
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.post('/statements', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '创建对账单')
      const actor = requireRicherActor(request)
      const statement = await arApRepository.createStatement(actor, request.body ?? {})
      response.status(201).json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.patch('/statements/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '修改对账单')
      const actor = requireRicherActor(request)
      const statement = await arApRepository.updateStatement(actor, String(request.params.id), request.body ?? {})
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.post('/statements/:id/submit-review', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '提交对账单核对')
      const actor = requireRicherActor(request)
      const statement = await arApRepository.submitStatementReview(actor, String(request.params.id))
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.post('/statements/:id/confirm', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '确认对账单锁账')
      const actor = requireRicherActor(request)
      const statement = await arApRepository.confirmStatement(actor, String(request.params.id), {
        idempotencyKey: idempotencyKeyFrom(request),
        reason: typeof request.body?.reason === 'string' ? request.body.reason : '',
      })
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.post('/statements/:id/reopen', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '重开对账单')
      const actor = requireRicherActor(request)
      const reason = typeof request.body?.reason === 'string' ? request.body.reason : ''
      const statement = await arApRepository.reopenStatement(actor, String(request.params.id), reason)
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  router.post('/statements/:id/void', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '作废对账单')
      const actor = requireRicherActor(request)
      const reason = typeof request.body?.reason === 'string' ? request.body.reason : ''
      const statement = await arApRepository.voidStatement(actor, String(request.params.id), reason)
      response.json({ statement })
    } catch (error) {
      next(error)
    }
  })

  // =========================================================================
  // 3. Pacta Invoice Submissions Queue (待核验队列)
  // =========================================================================

  router.get('/invoice-submissions', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const submissions = await arApRepository.listPactaInvoiceSubmissions(actor, {
        status: queryString(request.query.status),
      })
      response.json({ submissions })
    } catch (error) {
      next(error)
    }
  })

  router.get('/invoice-submissions/:id/file', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const meta = await arApRepository.getPactaSubmissionFileMeta(actor, String(request.params.id))
      const data = await documentStorage.read(meta.storageKey)
      response.type(meta.mimeType)
      response.setHeader('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(meta.fileName)}`)
      response.send(data)
    } catch (error) {
      next(error)
    }
  })

  router.post('/invoice-submissions/:id/recognize', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '触发发票 AI 识别')
      const actor = requireRicherActor(request)
      if (!options.invoiceRecognizer || !options.visionPreparer) {
        throw new HttpError(503, '发票 AI 视觉识别服务未启用')
      }
      const meta = await arApRepository.getPactaSubmissionFileMeta(actor, String(request.params.id))
      const data = await documentStorage.read(meta.storageKey)
      const mimeType = meta.mimeType as 'application/pdf' | 'image/png' | 'image/jpeg'
      const visual = await options.visionPreparer.prepare({
        data,
        mimeType,
        fileName: meta.fileName,
        maxPages: MAX_INVOICE_PDF_PAGES,
      })

      const [ownRows, partyRows] = await Promise.all([
        pool.query<{ id: string; name: string; tax_id: string | null }>(`SELECT id, name, tax_id FROM own_entities WHERE status = 'active'`),
        pool.query<{ id: string; name: string; tax_id: string | null }>(`SELECT id, name, tax_id FROM parties WHERE status = 'active'`),
      ])
      const recognition = await options.invoiceRecognizer.recognize({
        documentImages: visual.images,
        ownEntityCandidates: ownRows.rows.map((r) => ({ id: r.id, name: r.name, taxId: r.tax_id })),
        partyCandidates: partyRows.rows.map((r) => ({ id: r.id, name: r.name, taxId: r.tax_id })),
      })
      response.json({
        recognition,
        input: { pagesProcessed: visual.pagesProcessed, pagesTotal: visual.pagesTotal },
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/invoice-submissions/:id/return', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '退回业务员发票')
      const actor = requireRicherActor(request)
      const reasonCode = request.body?.returnReasonCode
      if (!isInvoiceReturnReasonCode(reasonCode)) {
        throw new HttpError(400, '退回业务员必须提供标准无金额原因码（returnReasonCode）')
      }
      const result = await arApRepository.returnPactaInvoiceSubmission(actor, String(request.params.id), reasonCode)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  // =========================================================================
  // 4. Invoices (发票管理与直传 AI 识别)
  // =========================================================================

  router.post('/invoices/recognize', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '上传并识别发票')
      const actor = requireRicherActor(request)
      if (!actor.isPlatformAdmin && !hasRicherPermission(actor, 'settlements.manage')) {
        throw new HttpError(403, '没有发票管理与识别权限')
      }
      const base64 = typeof request.body?.base64 === 'string' ? request.body.base64.trim() : ''
      const mimeType = typeof request.body?.mimeType === 'string' ? request.body.mimeType.trim() : ''
      const fileName = typeof request.body?.fileName === 'string' && request.body.fileName.trim()
        ? path.basename(request.body.fileName.trim()).slice(0, 200)
        : `invoice${extForMime(mimeType)}`
      const buffer = validatedDocument({ base64, mimeType })
      const sha256 = createHash('sha256').update(buffer).digest('hex')

      // Save file as isolated `ar_ap_invoice` so generic Folio download can NEVER access it (P0-1)
      let folioFileId: string | null = null
      const saved = await documentStorage.save({ base64, mimeType })
      if (options.storageDir) {
        const record = await saveAndUpsertFolioFile(pool, {
          fileName,
          mimeType,
          byteSize: buffer.length,
          sha256,
          storageKey: `ar_ap_inv_${randomUUID()}${extForMime(mimeType)}`,
          ownerAuthUserId: actor.authUserId,
          assetPurpose: 'ar_ap_invoice',
          storageDir: options.storageDir,
          mirrorStorageDirs: options.folioStorageDir ? [options.folioStorageDir] : [],
          bytes: buffer,
        })
        folioFileId = record.id
      } else {
        const record = await pool.query<{ id: string }>(
          `INSERT INTO folio.files (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id, asset_purpose)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'ar_ap_invoice') RETURNING id`,
          [randomUUID(), fileName, mimeType, buffer.length, sha256, saved.storageKey, actor.authUserId],
        )
        folioFileId = record.rows[0]!.id
      }

      if (!options.invoiceRecognizer || !options.visionPreparer) {
        response.json({
          folioFileId,
          fileSha256: sha256,
          recognition: null,
          fallbackToManual: true,
          warning: '发票 AI 识别尚未配置，请对照原件手工录入',
        })
        return
      }

      try {
        const visual = await options.visionPreparer.prepare({
          data: buffer,
          mimeType: mimeType as 'application/pdf' | 'image/png' | 'image/jpeg',
          fileName,
          maxPages: MAX_INVOICE_PDF_PAGES,
        })
        const [ownRows, partyRows] = await Promise.all([
          pool.query<{ id: string; name: string; tax_id: string | null }>(`SELECT id, name, tax_id FROM own_entities WHERE status = 'active'`),
          pool.query<{ id: string; name: string; tax_id: string | null }>(`SELECT id, name, tax_id FROM parties WHERE status = 'active'`),
        ])
        const recognition = await options.invoiceRecognizer.recognize({
          documentImages: visual.images,
          ownEntityCandidates: ownRows.rows.map((r) => ({ id: r.id, name: r.name, taxId: r.tax_id })),
          partyCandidates: partyRows.rows.map((r) => ({ id: r.id, name: r.name, taxId: r.tax_id })),
        })
        response.json({
          folioFileId,
          fileSha256: sha256,
          recognition,
          fallbackToManual: false,
          input: { pagesProcessed: visual.pagesProcessed, pagesTotal: visual.pagesTotal },
        })
      } catch (recErr) {
        // Graceful degradation: preserve uploaded invoice file and allow manual entry
        response.json({
          folioFileId,
          fileSha256: sha256,
          recognition: null,
          fallbackToManual: true,
          warning: recErr instanceof Error ? recErr.message : 'AI 识别失败，请对照原件手工录入',
        })
      }
    } catch (error) {
      next(error)
    }
  })

  router.get('/invoices', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const invoices = await arApRepository.listInvoices(actor, {
        direction: queryString(request.query.direction) as ArApDirection | undefined,
        status: queryString(request.query.status),
        currency: queryString(request.query.currency) as ArApCurrency | undefined,
        sourceChannel: queryString(request.query.sourceChannel),
        partyId: queryString(request.query.partyId),
        asOfDate: queryString(request.query.asOfDate) ?? null,
      })
      response.json({ invoices })
    } catch (error) {
      next(error)
    }
  })

  router.get('/invoices/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const invoice = await arApRepository.getInvoice(actor, String(request.params.id))
      response.json({ invoice })
    } catch (error) {
      next(error)
    }
  })

  router.get('/invoices/:id/file', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const meta = await arApRepository.getInvoiceFileMeta(actor, String(request.params.id))
      const data = await documentStorage.read(meta.storageKey)
      response.type(meta.mimeType)
      response.setHeader('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(meta.fileName)}`)
      response.send(data)
    } catch (error) {
      next(error)
    }
  })

  router.post('/invoices', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '登记/入账发票')
      const actor = requireRicherActor(request)
      const invoice = await arApRepository.createInvoice(actor, {
        ...(request.body ?? {}),
        idempotencyKey: idempotencyKeyFrom(request),
      })
      response.status(201).json({ invoice })
    } catch (error) {
      next(error)
    }
  })

  router.post('/invoices/:id/reallocate', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '预开票下推重分摊')
      const actor = requireRicherActor(request)
      const invoice = await arApRepository.reallocateAdvanceInvoice(
        actor,
        String(request.params.id),
        Array.isArray(request.body?.allocations) ? request.body.allocations : [],
      )
      response.json({ invoice })
    } catch (error) {
      next(error)
    }
  })

  router.post('/invoices/:id/void', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '作废发票')
      const actor = requireRicherActor(request)
      const invoice = await arApRepository.voidInvoice(
        actor,
        String(request.params.id),
        typeof request.body?.reason === 'string' ? request.body.reason : '',
        typeof request.body?.effectiveDate === 'string' ? request.body.effectiveDate : undefined,
      )
      response.json({ invoice })
    } catch (error) {
      next(error)
    }
  })

  // =========================================================================
  // 5. Payments (收付款登记 / 挂账对冲 / 反核销 / 退款)
  // =========================================================================

  router.get('/payments', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const payments = await arApRepository.listPayments(actor, {
        direction: queryString(request.query.direction) as ArApDirection | undefined,
        paymentKind: queryString(request.query.paymentKind) as PaymentKind | undefined,
        currency: queryString(request.query.currency) as ArApCurrency | undefined,
        partyId: queryString(request.query.partyId),
        onlyWithAdvancePool: request.query.onlyWithAdvancePool === 'true',
        includeOpening: request.query.includeOpening === 'true',
      })
      response.json({ payments })
    } catch (error) {
      next(error)
    }
  })

  router.get('/payments/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const payment = await arApRepository.getPayment(actor, String(request.params.id))
      response.json({ payment })
    } catch (error) {
      next(error)
    }
  })

  router.post('/payments', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '登记收付款')
      const actor = requireRicherActor(request)
      const payment = await arApRepository.createPayment(actor, {
        ...(request.body ?? {}),
        idempotencyKey: idempotencyKeyFrom(request),
      })
      response.status(201).json({ payment })
    } catch (error) {
      next(error)
    }
  })

  router.post('/payments/:id/allocate', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '执行预收预付挂账对冲')
      const actor = requireRicherActor(request)
      const payment = await arApRepository.allocatePayment(actor, String(request.params.id), {
        idempotencyKey: idempotencyKeyFrom(request),
        effectiveDate: typeof request.body?.effectiveDate === 'string' ? request.body.effectiveDate : undefined,
        allocations: Array.isArray(request.body?.allocations) ? request.body.allocations : [],
      })
      response.json({ payment })
    } catch (error) {
      next(error)
    }
  })

  router.post('/payment-allocations/:id/reverse', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '执行反核销')
      const actor = requireRicherActor(request)
      const payment = await arApRepository.reversePaymentAllocation(actor, String(request.params.id), {
        reason: typeof request.body?.reason === 'string' ? request.body.reason : '',
        effectiveDate: typeof request.body?.effectiveDate === 'string' ? request.body.effectiveDate : undefined,
      })
      response.json({ payment })
    } catch (error) {
      next(error)
    }
  })

  router.post('/payments/:id/void', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '作废收付款流水')
      const actor = requireRicherActor(request)
      const payment = await arApRepository.voidPayment(
        actor,
        String(request.params.id),
        typeof request.body?.reason === 'string' ? request.body.reason : '',
        typeof request.body?.effectiveDate === 'string' ? request.body.effectiveDate : undefined,
      )
      response.json({ payment })
    } catch (error) {
      next(error)
    }
  })

  // =========================================================================
  // 6. Opening ERP Excel Imports (3B 强制匹配 + P1-2 防臆造 & 撤批)
  // =========================================================================

  function decodeExcelPayload(body: Record<string, unknown>): {
    direction: ArApDirection
    ownEntityId: string
    currency: ArApCurrency
    cutoffDate: string
    fileName: string
    fileBuffer: Buffer
    manualMappings?: OpeningImportManualMapping[]
  } {
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : ''
    if (!fileBase64) throw new HttpError(400, '请上传 Excel（.xlsx）文件（fileBase64）')
    const fileBuffer = Buffer.from(fileBase64, 'base64')
    if (fileBuffer.length === 0 || fileBuffer.length > MAX_EXCEL_BYTES) {
      throw new HttpError(400, 'Excel 文件大小无效（须在 1 字节至 10 MB 之间）')
    }
    const fileName =
      typeof body.fileName === 'string' && body.fileName.trim()
        ? path.basename(body.fileName.trim()).slice(0, 200)
        : 'opening-import.xlsx'
    return {
      direction: body.direction as ArApDirection,
      ownEntityId: typeof body.ownEntityId === 'string' ? body.ownEntityId.trim() : '',
      currency: body.currency as ArApCurrency,
      cutoffDate: typeof body.cutoffDate === 'string' ? body.cutoffDate.trim() : '',
      fileName,
      fileBuffer,
      manualMappings: Array.isArray(body.manualMappings)
        ? (body.manualMappings as OpeningImportManualMapping[])
        : undefined,
    }
  }

  router.get('/opening-imports', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const batches = await openingImportService.listImportBatches(actor)
      response.json({ batches })
    } catch (error) {
      next(error)
    }
  })

  router.post('/opening-imports/preview', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '期初 Excel 导入预检')
      const actor = requireRicherActor(request)
      const parsed = decodeExcelPayload((request.body ?? {}) as Record<string, unknown>)
      const preview = await openingImportService.previewImport(actor, parsed)
      response.json({ preview })
    } catch (error) {
      next(error)
    }
  })

  router.post('/opening-imports/commit', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '期初 Excel 建账提交')
      const actor = requireRicherActor(request)
      const parsed = decodeExcelPayload((request.body ?? {}) as Record<string, unknown>)
      const result = await openingImportService.commitImport(actor, {
        ...parsed,
        idempotencyKey: idempotencyKeyFrom(request),
      })
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.post('/opening-imports/:batchId/revert', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      assertNotReadonlyPreview(request, '撤销期初导入批次')
      const actor = requireRicherActor(request)
      const reason = typeof request.body?.reason === 'string' ? request.body.reason : ''
      const result = await openingImportService.revertImportBatch(actor, String(request.params.batchId), reason)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  return router
}
