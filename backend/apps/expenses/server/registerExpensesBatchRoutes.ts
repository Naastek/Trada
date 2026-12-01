import express from 'express'
import { createHash,randomUUID } from 'node:crypto'
import { mkdir,readFile,rename,rm } from 'node:fs/promises'
import { join,resolve } from 'node:path'


import type { AuthenticatedRequest, ExpensesActor } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import { HttpError } from './httpError.js'
import { recognizeInvoiceAmount } from './invoiceAmount.js'
import { extractInvoiceIdentity } from './invoiceIdentity.js'
import { recognizeInvoiceTax } from './invoiceTax.js'
import { PdfPreviewError } from './pdfPreviewRenderer.js'
import { extractImageText,extractPdfText } from './pdfTextExtractor.js'
import { type UploadBatchAttachment,type UploadBatchItem } from './repository.js'
import { classify,MAX_CLASSIFICATION_TEXT_CHARS,REVIEW_DIR,UNREADABLE_DIR } from './ruleEngine.js'

import { assertBatchInformationConfirmed,assertBatchUploadTotalSize,assertNoDuplicateInvoices,assertNoOpenBatchExceptions,batchUploadFiles,buildExpensePdf,buildExpenseWorkbook,isItineraryResult,isPdfMergeableMediaType,isPlainObject,reimbursementDate,removeBatchUploadFiles,requireReviewForTruncatedScan,sanitizeFilename,storedAttachmentMediaType,storedFilename,storedMediaType,stringParam } from './expensesFields.js'
import type { ExpensesRouteContext } from './expensesRouteContext.js'

export function registerExpensesBatchRoutes(app: express.Express, ctx: Pick<ExpensesRouteContext, 'requireActor' | 'repository' | 'options' | 'storageDir' | 'pdfFontPath' | 'now' | 'batchUpload' | 'attachmentUpload' | 'deleteStoredBatchFiles' | 'readPdfFile' | 'renderPdfPreview' | 'readablePreviewCache' | 'userCategoryFolders' | 'finalizeRuleChange'>) {
  const { requireActor, repository, options, storageDir, pdfFontPath, now, batchUpload, attachmentUpload, deleteStoredBatchFiles, readPdfFile, renderPdfPreview, readablePreviewCache, userCategoryFolders, finalizeRuleChange } = ctx
  async function selectedExpenseTypes(batchId: string, actor: ExpensesActor) {
    const batch = repository.getBatch(batchId, actor.authUserId)
    if (!batch) throw new HttpError(404, '未找到该批次')
    if (!batch.feishu_target_connection_id) return undefined
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    const { categoryOptions } = await options.feishuIntegration.batchExpenseTypes(batchId, actor)
    return new Set(categoryOptions.map(({ label }) => label))
  }

  app.get('/api/batches/:id/feishu/expense-types', async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    response.json(await options.feishuIntegration.batchExpenseTypes(stringParam(request, 'id'), actor))
  })

  app.post('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest), payload = isPlainObject(request.body) ? request.body : {}
    const target = payload.useDefaultFeishuTarget === false ? undefined : options.feishuIntegration?.defaultBatchTarget(actor)
    response.status(201).json({ batch: repository.createBatch(payload.title, actor, target) })
  })
  app.patch('/api/batches/:id', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest), payload = isPlainObject(request.body) ? request.body : {}
    response.json({ batch: repository.renameBatch(stringParam(request, 'id'), payload.title, actor) })
  })
  app.patch('/api/batches/:id/invoice-groups', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batchId = stringParam(request, 'id')
      const payload = isPlainObject(request.body) ? request.body : {}
      const version = payload.expectedUpdatedAt
      if (typeof version !== 'string' || !version) throw new HttpError(400, '缺少批次版本，请刷新后重试')
      if (payload.selection !== undefined) {
        const selection = payload.selection
        if (!isPlainObject(selection) || typeof selection.groupId !== 'string' || typeof selection.widgetId !== 'string'
          || typeof selection.instanceCode !== 'string' || selection.instanceCode.length > 256) throw new HttpError(400, '关联审批选择无效')
        if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
        repository.checkMutableBatch(batchId, actor.authUserId)
        response.json({ batch: await options.feishuIntegration.saveInvoiceGroupBinding(batchId, actor, version, selection.groupId, selection.widgetId, selection.instanceCode) })
        return
      }
      repository.checkMutableBatch(batchId, actor.authUserId)
      const allowedCategories = Array.isArray(payload.groups) && payload.groups.length > 0
        ? await selectedExpenseTypes(batchId, actor)
        : undefined
      response.json({ batch: repository.saveInvoiceApprovalGroups(batchId, version, payload.groups, actor, undefined, allowedCategories) })
    } catch (error) { next(error) }
  })
  app.patch('/api/batches/:id/pdf-corners', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    response.status(410).json({ message: 'PDF 信息栏已改为系统级导出设置' })
  })
  app.get('/api/batches', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    sendConditionalJson(request, response, { batches: repository.listBatches(actor.authUserId) }, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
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
      if (requestedCategory) {
        const allowedCategories = await selectedExpenseTypes(batchId, actor)
        if (!(allowedCategories?.has(requestedCategory) ?? effectiveRules.categories.some((category) => category.name === requestedCategory))) {
          throw new HttpError(400, '所选本次文件分类不存在，请刷新后重新选择')
        }
      }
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
      const currentBatch = repository.getBatch(batchId, actor.authUserId)
      if (requestedCategory && (currentBatch?.feishu_target_connection_id !== batch.feishu_target_connection_id
        || currentBatch?.feishu_target_approval_code !== batch.feishu_target_approval_code)) {
        throw new HttpError(409, '批次所选审批流程已变化，请刷新后重试')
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
      if (!files.length) throw new HttpError(400, '请至少上传一个附件文件')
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
          batchItemId: null,
          kind: 'itinerary',
          originalFilename,
          storedPath,
          storedSizeBytes: file.size,
          mediaType: storedAttachmentMediaType(fileData, originalFilename),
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
  app.post('/api/batches/:id/items/:itemId/attachments', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const detail = repository.getBatchDetail(stringParam(request, 'id'), actor.authUserId)
      if (!detail) throw new HttpError(404, '未找到该批次')
      const item = detail.items.find((entry) => entry.id === stringParam(request, 'itemId'))
      if (!item) throw new HttpError(404, '未找到该发票')
      if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以上传发票附件')
      next()
    } catch (error) { next(error) }
  }, (request, response, next) => {
    attachmentUpload.array('files', 10)(request, response, (error) => {
      if (!error) { next(); return }
      removeBatchUploadFiles(batchUploadFiles(request)).then(() => next(error), next)
    })
  }, async (request, response, next) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const itemId = stringParam(request, 'itemId')
    const files = batchUploadFiles(request)
    const writtenPaths: string[] = []
    try {
      if (!files.length) throw new HttpError(400, '请至少上传一个发票附件')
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
          batchItemId: itemId,
          kind: 'itinerary',
          originalFilename,
          storedPath,
          storedSizeBytes: file.size,
          mediaType: storedAttachmentMediaType(fileData, originalFilename),
          contentSha256: createHash('sha256').update(fileData).digest('hex'),
        })
      }
      const saved = repository.addBatchItemAttachments(batchId, itemId, actor.authUserId, attachments, actor)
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
      if (!attachment) throw new HttpError(404, '未找到该附件')
      const disposition = isPdfMergeableMediaType(attachment.media_type) ? 'inline' : 'attachment'
      response.type(attachment.media_type)
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.original_filename)}`)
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
    sendConditionalJson(request, response, detail, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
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
      if (!category) throw new HttpError(400, '请选择有效的识别模块')
      const detail = repository.getBatchExportDetail(batchId, actor.authUserId)
      const item = detail?.items.find((entry) => entry.id === itemId)
      if (!item) throw new HttpError(404, '未找到该发票')
      if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以重新识别')
      if (category !== item.classification_category && !detail?.batch.feishu_target_connection_id
        && !effectiveRules.categories.some((entry) => entry.name === category)) {
        throw new HttpError(400, '请选择有效的识别模块')
      }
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
      const allowedCategories = category === item.classification_category ? undefined : await selectedExpenseTypes(batchId, actor)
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
      }, actor, allowedCategories) })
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
        if (readablePreviewCache.size > 4) {
          const oldestKey = readablePreviewCache.keys().next().value
          if (oldestKey !== undefined) readablePreviewCache.delete(oldestKey)
        }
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
    const batchId = stringParam(request, 'id')
    const items = repository.reorderBatchItems(batchId, payload.order, actor)
    response.json({ items, batch: repository.getBatch(batchId, actor.authUserId) })
  })
  app.patch('/api/batches/:id/items/category', async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const allowedCategories = await selectedExpenseTypes(batchId, actor)
    response.json(repository.reclassifyBatchItems(batchId, request.body, actor, allowedCategories))
  })
  app.patch('/api/batches/:id/items/note', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    response.json(repository.updateBatchItemsNote(batchId, request.body, actor))
  })
  app.patch('/api/batches/:id/items/:itemId', async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const itemId = stringParam(request, 'itemId')
    const category = isPlainObject(request.body) ? request.body.classification_category : undefined
    const existing = typeof category === 'string' ? repository.getBatchDetail(batchId, actor.authUserId)?.items.find((item) => item.id === itemId) : undefined
    const allowedCategories = typeof category === 'string' && category.trim() !== existing?.classification_category
      ? await selectedExpenseTypes(batchId, actor)
      : undefined
    const result = repository.updateBatchItem(batchId, itemId, request.body, actor, allowedCategories)
    response.json({ ...result, batch: repository.getBatch(batchId, actor.authUserId) })
  })
  app.post('/api/batches/:id/exceptions/:exceptionId/resolve', async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const batchId = stringParam(request, 'id')
    const allowedCategories = isPlainObject(request.body) && typeof request.body.category === 'string' && request.body.category.trim()
      ? await selectedExpenseTypes(batchId, actor)
      : undefined
    const result = repository.resolveBatchException(batchId, stringParam(request, 'exceptionId'), request.body, actor, allowedCategories)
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
      const payload = await buildExpenseWorkbook(detail, { readPdfFile })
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
}
