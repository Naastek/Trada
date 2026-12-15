import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'
import { resolveDocument } from '@trada/formdesk-domain/documentResolver'
import { draftRequiresContract } from '@trada/formdesk-domain/draftModel'
import { applyAutomaticSigningLayers } from '@trada/formdesk-domain/signingLayers'
import type {
  DraftFormValues,
  ExportDocumentSide,
  ResolvedDocumentDraft,
  SignatureLayerState,
  SigningPresetRecord,
} from '@trada/formdesk-domain/types'
import { renderDocumentPdf, type RenderDocumentHtmlOptions } from '@trada/logistics-pdf-renderer'
import { RatioAllocationError, type PactaInvoicePreviewRecognitionClient } from '@trada/core-db/pacta-fulfillment'
import { type ContractRecognitionClient } from '@trada/core-db/folio-master'
import {
  queryCustomerBusinessCosts,
  queryCustomerBusinessCustomers,
  queryCustomerBusinessLineage,
  queryCustomerBusinessLineageOptions,
  queryCustomerBusinessOrders,
  queryCustomerBusinessWorkspace,
  type CustomerBusinessScope,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
} from '@trada/core-db/customer-business'
import {
  requireActor,
  requirePermission,
  resolvePassAuthIdentity,
  type AuthenticatedRequest,
  type PactaActor,
  type PactaAuthOptions,
} from './auth.js'
import { hasPactaPermission } from './permissions.js'
import { sendConditionalJson, etagMatchesHeader } from './conditionalJson.js'
import { createPactaFileStorage } from './fileStorage.js'
import { loadFulfillmentLineage, type FulfillmentLineageRootKind } from './fulfillmentLineage.js'
import { HttpError } from './httpError.js'
import { PactaBusinessStore } from './pactaBusinessStore.js'
import { PactaInvoiceSubmissionStore, registerPactaInvoiceSubmissionRoutes } from './pactaInvoiceSubmissions.js'
import type { PactaStore } from './pactaStore.js'
import { registerPactaContractEditorRoutes } from './registerContractEditorRoutes.js'
import { registerPactaInternalPlatformRoutes } from './registerInternalPlatformRoutes.js'

const appDefinition = getTradaApp('pacta')

export interface CreatePactaAppOptions extends PactaAuthOptions {
  storageDir?: string
  folioStorageDir?: string
  contractRecognitionClient?: ContractRecognitionClient
  invoicePreviewClient?: PactaInvoicePreviewRecognitionClient
  renderPdf?: (
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ) => Promise<Buffer>
}

const PACTA_DOCUMENT_PDF_HTML_OPTIONS: RenderDocumentHtmlOptions = {
  fillDateLabel: '出单日期',
  showDeliveryIssueDate: true,
}

function hydrateSignatureLayersForPdf(
  layers: SignatureLayerState,
  presets: SigningPresetRecord[],
): SignatureLayerState {
  const presetById = new Map(presets.map((preset) => [preset.id, preset]))
  const extractPresetIdFromUrl = (url: string): string => {
    const match = /\/signing-(?:presets|assets)\/([^/?#]+)\/image(?:\?|$)/.exec(url)
    return match ? decodeURIComponent(match[1]!) : ''
  }
  const hydrateList = (list: SignatureLayerState['pickup']) =>
    list.map((layer) => {
      if (layer.imageUrl.startsWith('data:')) return layer
      const resolvedPresetId = layer.presetId || extractPresetIdFromUrl(layer.imageUrl)
      if (!resolvedPresetId) return layer
      const preset = presetById.get(resolvedPresetId)
      if (!preset || !preset.imageData.startsWith('data:')) return layer
      return { ...layer, presetId: resolvedPresetId, imageUrl: preset.imageData }
    })

  return {
    pickup: hydrateList(layers.pickup ?? []),
    delivery: hydrateList(layers.delivery ?? []),
  }
}

function sanitizeFileSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|\r\n]+/g, '-').trim().slice(0, 64)
}

function buildExportFilename(
  side: ExportDocumentSide,
  draft: DraftFormValues,
  resolved: ResolvedDocumentDraft,
  deliveryIndex: number | null,
): string {
  const sideLabel = side === 'pickup' ? '提货委托书' : '送货单'
  const datePart = (side === 'pickup' ? draft.pickupDate || draft.fillDate : draft.shippingDate || draft.arrivalDate) || new Date().toISOString().slice(0, 10)
  const party =
    side === 'pickup'
      ? resolved.pickupDocument.upstreamCompanyName
      : resolved.deliveryDocument.customerName
  const suffix = side === 'delivery' && deliveryIndex !== null && resolved.deliveryDocuments.length > 1 ? `-第${deliveryIndex + 1}车` : ''
  const parts = [sideLabel, sanitizeFileSegment(party), sanitizeFileSegment(datePart)].filter((s) => s && s !== '/')
  return `${parts.join('_')}${suffix}.pdf`
}

function contentDispositionHeader(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_')
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

const MAX_RECEIPT_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_RECEIPT_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

export function createPactaApp(store: PactaStore, options: CreatePactaAppOptions = {}) {
  const app = express()
  const renderPdf = options.renderPdf ?? renderDocumentPdf
  const businessStore = new PactaBusinessStore(store)
  const fileStorage = createPactaFileStorage({
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
  })

  app.disable('x-powered-by')
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    next()
  })

  app.get('/api/health', (_request, response) => {
    response.json({
      status: 'ok',
      app: appDefinition.key,
      label: appDefinition.label,
      chineseName: appDefinition.chineseName,
      runtimeEnabled: appDefinition.runtimeEnabled,
      storage: 'core-pg',
    })
  })

  registerPactaInternalPlatformRoutes(app, store, {
    internalToken: options.internalToken,
  })

  app.use('/api', (request, response, next) => {
    if (
      request.path === '/contract-editor/attachments' ||
      (request.method === 'POST' && /^\/fulfillment-lines\/[^/]+\/receipt-files$/.test(request.path))
    ) {
      next()
      return
    }
    express.json({ limit: '15mb' })(request, response, next)
  })

  app.use((request, response, next) => {
    if (request.headers.cookie?.includes('passauth_readonly_preview=')) {
      response.setHeader('Cache-Control', 'no-store')
    }
    next()
  })

  app.use('/api', async (request, _response, next) => {
    try {
      const identity = await resolvePassAuthIdentity(request, options)
      const authRequest = request as AuthenticatedRequest
      authRequest.readonlyPreview = identity.readonlyPreview
      authRequest.actor = await store.getOrInitActorProfile({
        ...identity,
        readOnlyPreview: Boolean(identity.readonlyPreview),
      })
      next()
    } catch (error) {
      next(error)
    }
  })

  const isReadonlyPreview = (request: express.Request): boolean =>
    Boolean((request as AuthenticatedRequest).readonlyPreview || request.headers.cookie?.includes('passauth_readonly_preview='))

  const invoiceSubmissionStore = new PactaInvoiceSubmissionStore(store.pool, store, fileStorage, {
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
    invoicePreviewClient: options.invoicePreviewClient,
  })
  registerPactaInvoiceSubmissionRoutes(app, invoiceSubmissionStore, isReadonlyPreview)

  // --- Bootstrap & Master Catalog ---
  app.get('/api/bootstrap', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = isReadonlyPreview(request)
      let bootstrapEtag: string | undefined
      if (!readonlyPreview && typeof store.getBootstrapWatermark === 'function') {
        const watermark = await store.getBootstrapWatermark(actor)
        bootstrapEtag = `W/"${createHash('sha256').update(JSON.stringify([actor, watermark])).digest('base64url').slice(0, 27)}"`
        if (etagMatchesHeader(request.get('if-none-match'), bootstrapEtag)) {
          response.setHeader('Cache-Control', 'private, no-cache')
          response.vary('Cookie')
          response.setHeader('ETag', bootstrapEtag)
          response.status(304).end()
          return
        }
      }
      const bootstrap = await store.loadBootstrapData(actor)
      sendConditionalJson(
        request,
        response,
        {
          actor,
          ...bootstrap,
        },
        { readonlyPreview, etag: bootstrapEtag },
      )
    } catch (error) {
      next(error)
    }
  })

  // --- Shared Contract Entry / Editor (directly backed by Folio Core PG) ---
  registerPactaContractEditorRoutes(app, store, {
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
    fileStorage,
    recognitionClient: options.contractRecognitionClient,
  })

  // --- Signing asset image proxy (stamps + personal signature from folio.signing_assets) ---
  app.get('/api/signing-assets/:id/image', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const img = await store.getSigningAssetImage(actor, String(request.params.id))
      const etag = `"${img.etag}"`
      response.setHeader('Content-Type', img.mimeType)
      response.setHeader('ETag', etag)
      response.setHeader('Cache-Control', 'private, max-age=300')
      const ifNoneMatch = request.get('if-none-match')
      if (ifNoneMatch && ifNoneMatch.split(',').map((s) => s.trim()).some((v) => v === '*' || v === etag || v === `W/${etag}`)) {
        response.status(304).end()
        return
      }
      response.send(img.bytes)
    } catch (error) {
      next(error)
    }
  })

  // --- Page 1: 合同与订单 ---
  app.get('/api/contracts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const kindRaw = typeof request.query.kind === 'string' ? request.query.kind : 'all'
      const contractKind = kindRaw === 'sale' || kindRaw === 'purchase' ? kindRaw : 'all'
      const statusRaw = typeof request.query.status === 'string' ? request.query.status : 'active'
      const status =
        statusRaw === 'archived'
          ? 'archived'
          : statusRaw === 'deleted'
            ? 'deleted'
            : 'active'
      const query = typeof request.query.query === 'string' ? request.query.query : undefined
      const contracts = await store.listContracts(actor, { contractKind, status, query })
      sendConditionalJson(request, response, { contracts }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/recycle-bin/purge', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.write',
        '没有合同编辑权限',
      )
      const result = await store.purgeRecycleBinContracts(actor)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const contract = await store.getContractDetail(actor, String(request.params.id))
      sendConditionalJson(request, response, { contract }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contracts/:id/delete-check', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.write',
        '没有合同编辑权限',
      )
      const result = await store.checkDeleteContract(actor, String(request.params.id))
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contracts/:id', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.write',
        '没有合同编辑权限',
      )
      const rawVersion = request.body?.expectedVersion
      const expectedVersion =
        typeof rawVersion === 'number' && Number.isInteger(rawVersion) ? rawVersion : undefined
      const result = await store.softDeleteContract(actor, String(request.params.id), expectedVersion)
      if (result.outcome === 'blocked') {
        response.status(409).json({
          message: '合同仍关联未删除的业务单据，无法删除',
          blockers: result.blockers,
        })
        return
      }
      response.json({
        contractId: result.contractId,
        code: result.code,
        deletedAt: result.deletedAt,
        purgeAt: result.purgeAt,
        alreadyDeleted: result.outcome === 'already_deleted',
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/:id/restore', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.write',
        '没有合同编辑权限',
      )
      const result = await store.restoreContract(actor, String(request.params.id))
      response.json({
        contractId: result.contractId,
        code: result.code,
        alreadyRestored: result.outcome === 'already_restored',
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/:id/purge', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.write',
        '没有合同编辑权限',
      )
      const result = await store.purgeContract(actor, String(request.params.id))
      if (result.outcome === 'blocked') {
        response.status(409).json({
          message: '合同仍关联未删除的业务单据，无法彻底删除',
          blockers: result.blockers,
        })
        return
      }
      response.json({ purged: true, enqueuedFiles: result.enqueuedFiles })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/split-preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const body = request.body as {
        primaryContractId?: string
        productId?: string
        requestedBoxQty?: number
        unitWeightKg?: number | null
      }
      if (!body?.primaryContractId || !body?.productId || !Number.isInteger(body.requestedBoxQty) || Number(body.requestedBoxQty) <= 0) {
        throw new HttpError(400, '请提供有效的合同、产品和正整数箱数')
      }
      const preview = await store.previewSplit(actor, {
        primaryContractId: body.primaryContractId,
        productId: body.productId,
        requestedBoxQty: Number(body.requestedBoxQty),
        unitWeightKg: body.unitWeightKg ?? null,
      })
      response.json({ preview })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/orders', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const body = request.body as Parameters<PactaStore['createOrder']>[1]
      if (!body || !Array.isArray(body.lines) || body.lines.length === 0) {
        throw new HttpError(400, '订单至少需要一条产品明细')
      }
      const result = await store.createOrder(actor, body)
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/orders/batch', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有履约录单编辑权限',
      )
      const body = request.body as { orders?: Parameters<PactaStore['createOrdersBatch']>[1] }
      if (!body || !Array.isArray(body.orders) || body.orders.length === 0) {
        throw new HttpError(400, '批量录单至少需要一条订单记录')
      }
      const result = await store.createOrdersBatch(actor, body.orders)
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/orders/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const body = request.body as Parameters<PactaStore['updatePendingOrder']>[2]
      if (!body || !Array.isArray(body.lines) || body.lines.length === 0) {
        throw new HttpError(400, '订单至少需要一条产品明细')
      }
      const result = await store.updatePendingOrder(actor, String(request.params.id), body)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/batches', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const lifecycle = request.query.lifecycle === 'deleted' ? 'deleted' : 'active'
      const stageRaw = typeof request.query.stage === 'string' ? request.query.stage : 'all'
      const stage =
        stageRaw === 'pending_pickup' || stageRaw === 'in_transit' || stageRaw === 'received'
          ? stageRaw
          : 'all'
      const query = typeof request.query.query === 'string' ? request.query.query : undefined
      const includeCancelled = request.query.includeCancelled === 'true'
      const batches = await store.listDispatchBatches(actor, { lifecycle, stage, query, includeCancelled })
      sendConditionalJson(request, response, { batches }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/batches/recycle-bin/purge', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有履约订单编辑权限',
      )
      const result = await store.purgeRecycleBinBatches(actor)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/batches/:id/cancel', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const reason = typeof request.body?.reason === 'string' ? request.body.reason : undefined
      const batch = await store.cancelBatch(actor, String(request.params.id), reason)
      response.json({ batch })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/batches/:id', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有履约订单编辑权限',
      )
      const result = await store.softDeleteBatch(actor, String(request.params.id))
      response.json({
        batchId: result.batchId,
        batchCode: result.batchCode,
        deletedAt: result.deletedAt,
        purgeAt: result.purgeAt,
        alreadyDeleted: result.outcome === 'already_deleted',
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/batches/:id/restore', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有履约订单编辑权限',
      )
      const rawMode = request.body?.mode
      const mode =
        rawMode === 'restore_with_contracts' || rawMode === 'restore_as_pending_attribution'
          ? rawMode
          : 'default'
      const result = await store.restoreBatch(actor, String(request.params.id), mode)
      if (result.outcome === 'contracts_missing') {
        response.status(409).json({
          message: '原关联合同已删除或已清理，请选择恢复方式',
          code: 'contracts_missing',
          batchId: result.batchId,
          batchCode: result.batchCode,
          missingContracts: result.missingContracts,
        })
        return
      }
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/batches/:id/purge', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有履约订单编辑权限',
      )
      const result = await store.purgeBatch(actor, String(request.params.id))
      response.json({ purged: true, enqueuedFiles: result.enqueuedFiles })
    } catch (error) {
      next(error)
    }
  })

  // --- Page 2: 提货与运输（制单导出 & 实收回填） ---
  app.get('/api/dispatches', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const stageRaw = typeof request.query.stage === 'string' ? request.query.stage : 'all'
      const stage =
        stageRaw === 'pending_pickup' || stageRaw === 'in_transit' || stageRaw === 'received'
          ? stageRaw
          : 'all'
      const query = typeof request.query.query === 'string' ? request.query.query : undefined
      const batches = await store.listDispatchBatches(actor, { stage, query })
      sendConditionalJson(request, response, { batches }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/dispatches/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batch = await store.getDispatchBatch(actor, String(request.params.id))
      sendConditionalJson(request, response, { batch }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/dispatches/:id/assign', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batch = await store.assignDispatch(actor, String(request.params.id), request.body)
      response.json({ batch })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/dispatches/document/resolve', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const body = request.body as { draft?: DraftFormValues; signatureLayers?: SignatureLayerState }
      if (!body?.draft) throw new HttpError(400, '缺少制单草稿数据')
      const bootstrap = await store.buildDocumentBootstrap(actor, { includeImageData: false })
      const resolved = resolveDocument(
        bootstrap,
        body.draft,
        applyAutomaticSigningLayers(bootstrap, body.draft, body.signatureLayers),
      )
      response.json(resolved)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/dispatches/document/export-pdf/:side', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const sideParam = String(request.params.side)
      if (sideParam !== 'pickup' && sideParam !== 'delivery') {
        throw new HttpError(400, '单据类型必须是 pickup 或 delivery')
      }
      const side: ExportDocumentSide = sideParam
      const body = request.body as {
        dispatchBatchId?: string
        vehicleGroupId?: string | null
        draft?: DraftFormValues
        signatureLayers?: SignatureLayerState
        deliveryIndex?: number
      }
      if (!body?.draft) throw new HttpError(400, '缺少制单草稿数据')

      const bootstrap = await store.buildDocumentBootstrap(actor, { includeImageData: true })
      if (
        draftRequiresContract(body.draft, bootstrap.masterData.products) &&
        !body.draft.upstreamContractNumber?.trim() &&
        !body.draft.downstreamContractNumber?.trim()
      ) {
        throw new HttpError(400, '该产品制单时必须填写合同编号')
      }

      const layers = hydrateSignatureLayersForPdf(
        applyAutomaticSigningLayers(bootstrap, body.draft, body.signatureLayers),
        bootstrap.signingPresets,
      )
      const resolved = resolveDocument(bootstrap, body.draft, layers)

      const deliveryIndex =
        side === 'delivery' && typeof body.deliveryIndex === 'number' && Number.isInteger(body.deliveryIndex)
          ? body.deliveryIndex
          : null
      const selectedDelivery =
        side === 'delivery' && deliveryIndex !== null
          ? resolved.deliveryDocuments[deliveryIndex]
          : resolved.deliveryDocument
      if (side === 'delivery' && deliveryIndex !== null && !selectedDelivery) {
        throw new HttpError(400, '送货单车辆序号超出范围')
      }

      const renderInput: ResolvedDocumentDraft =
        side === 'delivery' && selectedDelivery
          ? { ...resolved, deliveryDocument: selectedDelivery }
          : resolved

      const pdfBuffer = await renderPdf(renderInput, side, PACTA_DOCUMENT_PDF_HTML_OPTIONS)
      const sha256 = createHash('sha256').update(pdfBuffer).digest('hex')
      const filename = buildExportFilename(side, body.draft, renderInput, deliveryIndex)
      const exportId = randomUUID()
      let storageKey: string | null = null

      if (options.storageDir) {
        const subDir = path.join(options.storageDir, 'exports')
        await mkdir(subDir, { recursive: true })
        storageKey = `exports/${exportId}-${side}.pdf`
        await writeFile(path.join(options.storageDir, storageKey), pdfBuffer)
      }

      if (body.dispatchBatchId) {
        await store.getDispatchBatch(actor, body.dispatchBatchId)
        await store.attachExportedDocument(actor, {
          dispatchBatchId: body.dispatchBatchId,
          vehicleGroupId: body.vehicleGroupId ?? null,
          side,
          exportId,
          fileName: filename,
          sha256,
          storageKey,
          snapshotJson: {
            side,
            deliveryIndex,
            upstreamContractNumber: body.draft.upstreamContractNumber,
            downstreamContractNumber: body.draft.downstreamContractNumber,
          },
        })
      }

      response.setHeader('Content-Type', 'application/pdf')
      response.setHeader('Content-Disposition', contentDispositionHeader(filename))
      response.setHeader('X-Pacta-Export-Id', exportId)
      response.send(pdfBuffer)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/fulfillment-lines/:lineId/receipt', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有实收确认权限',
      )
      const body = request.body as {
        receivedBoxQty?: number
        receivedQtyTon?: number | null
        actualReceivedDate?: string | null
        varianceReason?: string | null
        varianceDisposition?: 'keep_open' | 'close_as_fulfilled'
        receiptMode?: 'full_receipt' | 'partial_receipt' | 'partial_return' | 'rejected'
        returnDisposition?: 'reusable' | 'damaged_loss'
        allocationReceivedOverrides?: Array<{
          allocationId: string
          receivedBoxQty: number
          varianceDisposition?: 'keep_open' | 'close_as_fulfilled'
        }>
        receiptFileIds?: string[]
      }
      if (!Number.isInteger(body?.receivedBoxQty) || Number(body.receivedBoxQty) < 0) {
        throw new HttpError(400, '实收箱数必须是非负整数')
      }
      if (
        body?.receiptMode !== undefined &&
        body.receiptMode !== 'full_receipt' &&
        body.receiptMode !== 'partial_receipt' &&
        body.receiptMode !== 'partial_return' &&
        body.receiptMode !== 'rejected'
      ) {
        throw new HttpError(400, '收货确认模式无效')
      }
      if (
        body?.returnDisposition !== undefined &&
        body.returnDisposition !== 'reusable' &&
        body.returnDisposition !== 'damaged_loss'
      ) {
        throw new HttpError(400, '退回货物处理口径无效')
      }
      const outcome = await store.recordReceipt(actor, String(request.params.lineId), {
        receivedBoxQty: Number(body.receivedBoxQty),
        receivedQtyTon: body.receivedQtyTon ?? null,
        actualReceivedDate: body.actualReceivedDate ?? null,
        varianceReason: body.varianceReason ?? null,
        varianceDisposition: body.varianceDisposition ?? 'keep_open',
        receiptMode: body.receiptMode,
        returnDisposition: body.returnDisposition,
        allocationReceivedOverrides: body.allocationReceivedOverrides,
        receiptFileIds: Array.isArray(body.receiptFileIds)
          ? body.receiptFileIds.filter((id): id is string => typeof id === 'string')
          : undefined,
      })
      response.json(outcome)
    } catch (error) {
      next(error)
    }
  })

  app.post(
    '/api/fulfillment-lines/:lineId/receipt-files',
    express.raw({ type: '*/*', limit: `${MAX_RECEIPT_FILE_BYTES}b` }),
    async (request, response, next) => {
      try {
        const actor = requirePermission(
          request as AuthenticatedRequest,
          'pacta.fulfillment.write',
          '没有上传签收单附件权限',
        )
        const encoded = request.header('x-file-name')
        if (!encoded) throw new HttpError(400, '缺少 x-file-name')
        let name = ''
        try {
          name = decodeURIComponent(encoded).trim()
        } catch {
          throw new HttpError(400, 'x-file-name 无效')
        }
        if (!name || name.length > 255 || /[\\/\0]/.test(name)) {
          throw new HttpError(400, '签收单附件名称无效')
        }
        const type = (request.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
        if (!ALLOWED_RECEIPT_MIME_TYPES.has(type)) {
          throw new HttpError(400, '只支持 PDF、PNG 或 JPEG 格式的签收单附件')
        }
        if (!Buffer.isBuffer(request.body) || request.body.length === 0 || request.body.length > MAX_RECEIPT_FILE_BYTES) {
          throw new HttpError(400, '签收单附件大小无效（须不超过 10 MB）')
        }
        const lineId = String(request.params.lineId)
        await store.assertCanAccessFulfillmentLine(actor, lineId)

        const sha256 = createHash('sha256').update(request.body).digest('hex')
        const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
        const storageKey = `${sha256}${ext}`
        fileStorage.saveFileBytes(storageKey, request.body)

        const outcome = await store.attachReceiptFile(actor, lineId, {
          fileName: name,
          mimeType: type,
          byteSize: request.body.length,
          sha256,
          storageKey,
        })
        response.status(201).json(outcome)
      } catch (error) {
        next(error)
      }
    },
  )

  app.get('/api/fulfillment-lines/:lineId/receipt-files/:fileId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const file = await store.getReceiptFileForLine(
        actor,
        String(request.params.lineId),
        String(request.params.fileId),
      )
      const data = fileStorage.readFileBytes(file.storageKey, '签收单附件文件不存在')
      const inline = request.query.inline === '1'
      response.type(file.mimeType)
      response.setHeader(
        'content-disposition',
        `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      )
      response.send(Buffer.from(data))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/fulfillment-lines/:lineId/receipt-files/:receiptFileId', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.fulfillment.write',
        '没有删除签收单附件权限',
      )
      const outcome = await store.deleteReceiptFile(
        actor,
        String(request.params.lineId),
        String(request.params.receiptFileId),
      )
      response.json(outcome)
    } catch (error) {
      next(error)
    }
  })

  // --- Page 3: 待归属单据 ---
  app.get('/api/pending-attributions', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const items = await store.listPendingAttributions(actor)
      sendConditionalJson(request, response, { items }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  // --- 零金额履约与协同进度链路 (Zero-amount bounded lineage) ---
  app.get('/api/fulfillment-lineage', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const rawKind = typeof request.query.rootKind === 'string' ? request.query.rootKind.trim() : ''
      if (
        rawKind !== 'folio_contract' &&
        rawKind !== 'dispatch_batch' &&
        rawKind !== 'fulfillment_line' &&
        rawKind !== 'other_cost_item'
      ) {
        throw new HttpError(400, 'rootKind 必须是 folio_contract、dispatch_batch、fulfillment_line 或 other_cost_item')
      }
      const rootId = typeof request.query.rootId === 'string' ? request.query.rootId.trim() : ''
      if (!rootId) {
        throw new HttpError(400, '缺少起点单据 ID（rootId）')
      }
      const rawLimit = typeof request.query.batchLimit === 'string' ? Number.parseInt(request.query.batchLimit, 10) : undefined
      const rawOffset = typeof request.query.batchOffset === 'string' ? Number.parseInt(request.query.batchOffset, 10) : undefined
      const lineage = await loadFulfillmentLineage(store.pool, actor, {
        rootKind: rawKind as FulfillmentLineageRootKind,
        rootId,
        batchLimit: Number.isFinite(rawLimit) ? rawLimit : undefined,
        batchOffset: Number.isFinite(rawOffset) ? rawOffset : undefined,
      })
      sendConditionalJson(request, response, { lineage }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/pending-attributions/:batchId/confirm', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const batch = await store.confirmAttribution(actor, String(request.params.batchId), request.body)
      response.json({ batch })
    } catch (error) {
      next(error)
    }
  })

  const resolvePactaPanoramaScope = (actor: PactaActor): CustomerBusinessScope =>
    actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all')
      ? { mode: 'all' }
      : { mode: 'customer_groups', allowedFolioGroupIds: actor.customerGroupIds }

  const parsePanoramaStatus = (raw: unknown): CustomerBusinessStatusFilter =>
    raw === 'archived' || raw === 'all' ? raw : 'active'

  const parsePanoramaScopeKind = (raw: unknown): 'deal' | 'contract' => {
    if (raw === 'deal' || raw === 'sub_business') return 'deal'
    if (raw === 'contract') return 'contract'
    throw new HttpError(400, 'scopeKind/anchorType 必须是 deal、sub_business 或 contract')
  }

  const parseLineageAnchorKind = (raw: unknown): LineageAnchorKind => {
    if (raw === 'customer') return 'customer'
    if (raw === 'deal' || raw === 'sub_business') return 'deal'
    if (raw === 'contract') return 'contract'
    if (raw === 'batch' || raw === 'order' || raw === 'dispatch_batch') return 'batch'
    throw new HttpError(400, 'anchorKind 必须是 customer、deal、sub_business、contract 或 batch')
  }

  // --- 客户业务全景 (Customer Business Panorama — bounded scoped queries) ---
  app.get('/api/customer-business/customers', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const query = typeof request.query.q === 'string' ? request.query.q : undefined
      const statusFilter = parsePanoramaStatus(request.query.status)
      const payload = await queryCustomerBusinessCustomers(store.pool, resolvePactaPanoramaScope(actor), {
        query,
        statusFilter,
      })
      sendConditionalJson(
        request,
        response,
        {
          ...payload,
          hostCapabilities: {
            canAccessPacta: true,
            canWriteContracts: hasPactaPermission(actor, 'pacta.contracts.write'),
            canAssignOwner: actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.contracts.assign_owner'),
          },
        },
        { readonlyPreview: isReadonlyPreview(request) },
      )
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/customer-business/workspace', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : ''
      if (!customerKey) throw new HttpError(400, '缺少 customerKey')
      const statusFilter = parsePanoramaStatus(request.query.status)
      const query = typeof request.query.q === 'string' ? request.query.q : undefined
      const productId = typeof request.query.productId === 'string' ? request.query.productId.trim() : undefined
      const payload = await queryCustomerBusinessWorkspace(store.pool, resolvePactaPanoramaScope(actor), {
        customerKey,
        statusFilter,
        query,
        productId,
      })
      if (!payload) throw new HttpError(404, '客户业务不存在或无权查看')
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/customer-business/orders', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const scopeKind = parsePanoramaScopeKind(request.query.scopeKind ?? request.query.anchorType)
      const scopeId = String(request.query.scopeId ?? request.query.anchorId ?? '').trim()
      if (!scopeId) throw new HttpError(400, '缺少 scopeId/anchorId')
      const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
      const payload = await queryCustomerBusinessOrders(store.pool, resolvePactaPanoramaScope(actor), {
        scopeKind,
        scopeId,
        customerKey,
      })
      if (!payload) throw new HttpError(404, '订单明细不存在或无权查看')
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/customer-business/costs', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const scopeKind = parsePanoramaScopeKind(request.query.scopeKind ?? request.query.anchorType)
      const scopeId = String(request.query.scopeId ?? request.query.anchorId ?? '').trim()
      if (!scopeId) throw new HttpError(400, '缺少 scopeId/anchorId')
      const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
      const payload = await queryCustomerBusinessCosts(store.pool, resolvePactaPanoramaScope(actor), {
        scopeKind,
        scopeId,
        customerKey,
      })
      if (!payload) throw new HttpError(404, '关联费用不存在或无权查看')
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/customer-business/lineage-options', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
      const dealId = typeof request.query.dealId === 'string' ? request.query.dealId.trim() : undefined
      const contractId = typeof request.query.contractId === 'string' ? request.query.contractId.trim() : undefined
      const query = typeof request.query.q === 'string' ? request.query.q : undefined
      const statusFilter = parsePanoramaStatus(request.query.status)
      const payload = await queryCustomerBusinessLineageOptions(store.pool, resolvePactaPanoramaScope(actor), {
        customerKey,
        dealId,
        contractId,
        query,
        statusFilter,
      })
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/customer-business/lineage', async (request, response, next) => {
    try {
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.contracts.read',
        '没有合同与客户业务查看权限',
      )
      const anchorKind = parseLineageAnchorKind(
        request.query.anchorKind ?? request.query.scopeKind ?? request.query.anchorType,
      )
      const anchorId = String(request.query.anchorId ?? request.query.scopeId ?? '').trim()
      if (!anchorId) throw new HttpError(400, '缺少 anchorId/scopeId')
      const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
      const rawLimit = request.query.batchLimit
      const parsedLimit = rawLimit !== undefined && rawLimit !== '' ? Number(rawLimit) : undefined
      const batchLimit = parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined
      const rawStatus = typeof request.query.status === 'string' ? request.query.status.trim() : ''
      const statusFilter = rawStatus ? parsePanoramaStatus(rawStatus) : undefined
      const payload = await queryCustomerBusinessLineage(store.pool, resolvePactaPanoramaScope(actor), {
        anchorKind,
        anchorId,
        customerKey,
        batchLimit,
        statusFilter,
      })
      if (!payload) throw new HttpError(404, '上下游链路不存在或无权查看')
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  // --- 合同归组 (Contract Grouping — strictly zero margin / cash exposure) ---
  app.get('/api/deals', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const payload = await businessStore.listDealsWorkspace(actor)
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/deals', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止新建合同归组')
      }
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.contracts.write', '没有合同归组编辑权限')
      const deal = await businessStore.createDeal(actor, request.body ?? {})
      response.status(201).json({ deal })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/deals/:id', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止编辑合同归组')
      }
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.contracts.write', '没有合同归组编辑权限')
      const deal = await businessStore.updateDeal(actor, String(request.params.id), request.body ?? {})
      response.json({ deal })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/deals/:id/archive', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止归档合同归组')
      }
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.contracts.write', '没有合同归组编辑权限')
      const deal = await businessStore.archiveDeal(actor, String(request.params.id))
      response.json({ deal })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/deals/:id', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止删除合同归组')
      }
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.contracts.write', '没有合同归组编辑权限')
      await businessStore.deleteEmptyDeal(actor, String(request.params.id))
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/deals/assign-contract', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止调整合同归组')
      }
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.contracts.write', '没有合同归组编辑权限')
      const result = await businessStore.assignContractToDeal(actor, {
        contractId: typeof request.body?.contractId === 'string' ? request.body.contractId : '',
        dealId: typeof request.body?.dealId === 'string' ? request.body.dealId : null,
      })
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  // --- 统一业务费用 (Unified Business Expenses) ---
  app.get('/api/costs/expenses', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const payload = await businessStore.listBusinessExpensesWorkspace(actor)
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/costs/expenses/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.getBusinessExpense(actor, String(request.params.id))
      sendConditionalJson(request, response, { item }, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/expenses', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止新建业务费用')
      }
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.createBusinessExpense(actor, request.body ?? {})
      response.status(201).json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/costs/expenses/:id', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止编辑业务费用')
      }
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.updateBusinessExpense(actor, String(request.params.id), request.body ?? {})
      response.json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/expenses/:id/reconcile', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止核平业务费用')
      }
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.reconcileBusinessExpense(actor, String(request.params.id), request.body ?? {})
      response.json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/expenses/:id/claim-deduction', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止登记物流费用货损扣减')
      }
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.applyBusinessExpenseClaimDeduction(
        actor,
        String(request.params.id),
        request.body ?? {},
      )
      response.json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/costs/expenses/:id', async (request, response, next) => {
    try {
      if (isReadonlyPreview(request)) {
        throw new HttpError(403, '只读模拟期间禁止删除业务费用')
      }
      const actor = requireActor(request as AuthenticatedRequest)
      const result = await businessStore.deleteBusinessExpense(actor, String(request.params.id))
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  // --- 费用与差额 (Costs & Variances) ---
  app.get('/api/costs/freight', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const payload = await businessStore.listVehicleFreightWorkspace(actor)
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/freight/vehicle-groups/:vehicleGroupId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const vehicleGroup = await businessStore.saveVehicleGroupFreight(
        actor,
        String(request.params.vehicleGroupId),
        request.body ?? {},
      )
      response.json({ vehicleGroup })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/costs/other', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const payload = await businessStore.listOtherCostsWorkspace(actor)
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/other', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.createOtherCost(actor, request.body ?? {})
      response.status(201).json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/other/:id/reconcile', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.reconcileOtherCost(actor, String(request.params.id), request.body ?? {})
      response.json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/costs/variances', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const payload = await businessStore.listVariancesWorkspace(actor)
      sendConditionalJson(request, response, payload, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/costs/variances', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.createVarianceAmountItem(actor, request.body ?? {})
      response.status(201).json({ item })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/costs/variances/:id/status', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const item = await businessStore.updateVarianceAmountStatus(actor, String(request.params.id), {
        status: typeof request.body?.status === 'string' ? request.body.status : '',
        expectedPaymentDate: request.body?.expectedPaymentDate,
        evidenceDocumentId: request.body?.evidenceDocumentId,
      })
      response.json({ item })
    } catch (error) {
      next(error)
    }
  })

  // --- Preferences (All Users) ---
  app.get('/api/preferences', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      sendConditionalJson(request, response, await store.getPreferences(actor), { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/preferences', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const profile = await store.updatePreferences(actor, request.body ?? {})
      response.json({ profile })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/preferences/signature', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const signature = await store.upsertPersonalSignature(actor, request.body ?? {})
      response.status(201).json({ signature })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/preferences/signature/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      await store.deletePersonalSignature(actor, String(request.params.id))
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  // --- Admin Settings (Pacta 设置) ---
  app.get('/api/admin/users', async (request, response, next) => {
    try {
      requirePermission(request as AuthenticatedRequest, 'pacta.admin.users', '没有 Pacta 成员权限管理权限')
      const users = await store.listUsers()
      response.json({ users })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/admin/users/:authUserId', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.users', '没有 Pacta 成员权限管理权限')
      const user = await store.upsertUserPermission(actor, String(request.params.authUserId), {
        username: typeof request.body?.username === 'string' ? request.body.username : undefined,
        displayName: typeof request.body?.displayName === 'string' ? request.body.displayName : undefined,
        role: request.body?.role === 'admin' ? 'admin' : 'dispatcher',
        customerGroupIds: Array.isArray(request.body?.customerGroupIds) ? request.body.customerGroupIds : [],
      })
      response.json({ user })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/admin/stamps', async (request, response, next) => {
    try {
      requirePermission(request as AuthenticatedRequest, 'pacta.admin.stamps', '没有公司公共签章管理权限')
      const stamps = await store.listCompanyStamps()
      response.json({ stamps })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/admin/stamps', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.stamps', '没有公司公共签章管理权限')
      const stamp = await store.createCompanyStamp(actor, request.body ?? {})
      response.status(201).json({ stamp })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/admin/stamps/:id', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.stamps', '没有公司公共签章管理权限')
      const stamp = await store.updateCompanyStamp(actor, String(request.params.id), request.body ?? {})
      response.json({ stamp })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/admin/stamps/:id', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.stamps', '没有公司公共签章管理权限')
      await store.deleteCompanyStamp(actor, String(request.params.id))
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/admin/rules', async (request, response, next) => {
    try {
      requirePermission(request as AuthenticatedRequest, 'pacta.admin.rules', '没有履约规则配置管理权限')
      const rules = await store.getRulesConfig()
      response.json({ rules })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/admin/rules', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.rules', '没有履约规则配置管理权限')
      const rules = await store.updateRulesConfig(actor, request.body ?? {})
      response.json({ rules })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/admin/sync-status', async (request, response, next) => {
    try {
      requirePermission(request as AuthenticatedRequest, 'pacta.admin.sync', '没有同步状态查看权限')
      const [status, auditLogs] = await Promise.all([store.getSyncStatus(), store.listAuditLogs(50)])
      response.json({ status, auditLogs })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/admin/sync-rematch', async (request, response, next) => {
    try {
      const actor = requirePermission(request as AuthenticatedRequest, 'pacta.admin.sync', '没有同步重匹配管理权限')
      const result = await store.rematchAllPending(actor)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  // --- M2M Supply Links, Ratio Split Preview, Stockpile FIFO & Price-Free Allocation Matrix ---
  app.get('/api/supply-links', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const purchaseContractId = typeof request.query.purchaseContractId === 'string' ? request.query.purchaseContractId : undefined
      const salesContractId = typeof request.query.salesContractId === 'string' ? request.query.salesContractId : undefined
      const productId = typeof request.query.productId === 'string' ? request.query.productId : undefined
      const links = await store.listSupplyLinks(actor, { purchaseContractId, salesContractId, productId })
      response.json({ links })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/supply-links', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      response.status(410).json({ error: '合同级手工预占写入接口已下线，请直接使用订单履约配货' })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/supply-links/:id', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      response.status(410).json({ error: '合同级手工预占写入接口已下线，请直接使用订单履约配货' })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/supply-links/:id', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      response.status(410).json({ error: '合同级手工预占写入接口已下线，请直接使用订单履约配货' })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/orders/preview-ratio-split', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const totalQuantity = Number(request.body?.totalQuantity)
      if (!Number.isFinite(totalQuantity) || totalQuantity <= 0) {
        throw new HttpError(400, '总数量必须为大于 0 的数字')
      }
      const step = request.body?.step != null ? Number(request.body.step) : 1
      const targets = Array.isArray(request.body?.targets) ? request.body.targets : []
      const mode = request.body?.mode === 'rebalance_overflow' ? 'rebalance_overflow' : 'by_ratio'
      const preview = store.previewRatioSplit({ totalQuantity, step, targets, mode })
      response.json({ preview })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/stockpile-sources', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const productId = typeof request.query.productId === 'string' ? request.query.productId.trim() : ''
      if (!productId) {
        throw new HttpError(400, '缺少产品 ID（productId）')
      }
      const warehouseId = typeof request.query.warehouseId === 'string' ? request.query.warehouseId.trim() || null : null
      const sources = await store.listStockpileFifoSources(actor, { productId, warehouseFolioId: warehouseId })
      response.json({ sources })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/allocation-matrix', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const perspective = request.query.perspective === 'sales' ? 'sales' : 'purchase'
      const query = typeof request.query.query === 'string' ? request.query.query : null
      const productId = typeof request.query.productId === 'string' ? request.query.productId : null
      const warehouseId = typeof request.query.warehouseId === 'string' ? request.query.warehouseId : null
      const matrix = await store.getAllocationMatrix(actor, { perspective, query, productId, warehouseId })
      sendConditionalJson(request, response, matrix, { readonlyPreview: isReadonlyPreview(request) })
    } catch (error) {
      next(error)
    }
  })

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.status).json({ error: error.message })
      return
    }
    if (error instanceof RatioAllocationError) {
      response.status(400).json({ error: error.message, code: error.code })
      return
    }
    const message = error instanceof Error ? error.message : '服务处理失败'
    if (/必须是正整数|必须是非负整数|至少需要|不存在|不能排车/.test(message)) {
      response.status(400).json({ error: message })
      return
    }
    console.error('[pacta-api]', error)
    response.status(500).json({ error: '服务暂时不可用，请稍后重试' })
  })

  return app
}
