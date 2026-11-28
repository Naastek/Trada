import express from 'express'
import { createHash } from 'node:crypto'
import { resolveDocument } from '../shared/documentResolver.js'
import { draftRequiresContract } from '../shared/draftModel.js'
import { applyAutomaticSigningLayers } from '../shared/signingLayers.js'
import type {
DraftFormValues,
ExportDocumentInput,
FolioDocumentSnapshotReference,
SignatureLayerState,
SigningPresetRecord
} from '../shared/types.js'
import type { CreateAppOptions } from './createApp.js'
import type { CoreQueryable } from './coreFolioReader.js'
import { buildCoreEntityNameMap, listCoreFormDeskSigningPresets } from './coreSigningAssets.js'
import { createDocumentFolioSnapshotResolver } from './documentFolioSnapshots.js'
import { documentExportFingerprint,documentExportId,frozenDocumentExportFilename,knownRequestError,permissionOptions,readDeliveryIndex,repositoryUserForRequest,requirePermissions,sideFromParam,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import { retryPendingPactaExports, syncRecordedExportFileToPacta } from './pactaExportSync.js'
import type { Repository } from './repository.js'

export function registerFormdeskDocumentRoutes(app: express.Express, ctx: {
  repository: Repository
  renderPdf: NonNullable<CreateAppOptions["renderPdf"]>
  folioDocumentSnapshots: ReturnType<typeof createDocumentFolioSnapshotResolver>
  corePool?: CoreQueryable
}) {
  const { repository, renderPdf, folioDocumentSnapshots, corePool } = ctx
  async function loadSigningPresets(
    authRequest: AuthenticatedRequest,
    user: ReturnType<typeof repositoryUserForRequest>,
    visibleServiceCompanies: Array<{ id: string; name: string }>,
    options: { includeImageData?: boolean; coreCatalog?: Awaited<ReturnType<typeof folioDocumentSnapshots.loadAccessCatalog>> } = {},
  ) {
    const sharedOnly = Boolean(authRequest.readonlyPreview)
    if (!corePool) return repository.listSigningPresets(user, { sharedOnly })
    const catalog = options.coreCatalog ?? (await folioDocumentSnapshots.loadAccessCatalog())
    return listCoreFormDeskSigningPresets(corePool, user, {
      authUserId: authRequest.previewUser ? undefined : authRequest.platformAccess?.accountId,
      sharedOnly,
      visibleServiceCompanies,
      entityNamesById: catalog ? buildCoreEntityNameMap(catalog.records) : undefined,
      fallbackPresets: () => repository.listSigningPresets(user, { sharedOnly }),
      includeImageData: options.includeImageData ?? true,
    })
  }

  function hydrateSignatureLayersForPdf(
    layers: SignatureLayerState,
    presets: SigningPresetRecord[],
  ): SignatureLayerState {
    const presetById = new Map(presets.map((preset) => [preset.id, preset]))
    const extractPresetIdFromUrl = (url: string): string => {
      const match = /\/signing-(?:presets|assets)\/([^/?#]+)\/image(?:\?|$)/.exec(url)
      return match ? decodeURIComponent(match[1]) : ''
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
  app.post('/api/folio-document-snapshots', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(repository, authRequest, ['formdesk.page.draft', 'formdesk.document.resolve'])
      const body = request.body
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['draft', 'sources'].includes(key))) {
        throw new HttpError(400, '共同资料版本请求无效')
      }
      const value = body as { draft?: ExportDocumentInput['draft']; sources?: Array<{ sourceTable: string; sourceRecordId: string }> }
      if (!value.draft || !Array.isArray(value.sources)) throw new HttpError(400, '共同资料版本请求无效')
      const snapshots = await folioDocumentSnapshots.capture(value.draft, repositoryUserForRequest(currentUser), value.sources)
      response.json({ snapshots })
    } catch (error) { next(knownRequestError(error)) }
  })

  app.post('/api/document/resolve', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(repository, authRequest, ['formdesk.page.draft', 'formdesk.document.resolve'])
      const dataAccessUser = repositoryUserForRequest(currentUser)
      const payload = request.body as ExportDocumentInput
      const snapshots = await folioDocumentSnapshots.resolve(payload.draft, dataAccessUser, payload.folioSnapshots)
      const bootstrap = {
        currentUser,
        masterData: snapshots.masterData,
        documentDefaults: {
          operatorName: currentUser.name,
          operatorPhone: currentUser.phone,
        },
        signingPresets: await loadSigningPresets(
          request as AuthenticatedRequest,
          dataAccessUser,
          snapshots.masterData.serviceCompanies,
        ),
      }

      response.json(
        resolveDocument(
          bootstrap,
          snapshots.resolvedDraft,
          applyAutomaticSigningLayers(bootstrap, snapshots.resolvedDraft, payload.signatureLayers),
        ),
      )
    } catch (error) { next(knownRequestError(error)) }
  })

  app.post('/api/document-export/pdf/:side', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(
        repository,
        authRequest,
        ['formdesk.page.draft', 'formdesk.document.exportPdf'],
        { mutable: true },
      )
      const dataAccessUser = repositoryUserForRequest(currentUser)
      const side = sideFromParam(request.params.side)
      const payload = request.body as ExportDocumentInput
      const exportId = documentExportId(payload.exportId)
      const fingerprint = documentExportFingerprint(payload)
      const coreCatalog = await folioDocumentSnapshots.loadAccessCatalog()
      const assertEvidenceAccess = (draft: DraftFormValues) => {
        const localUser = repository.getUserById(dataAccessUser.id)
        if (!localUser) throw new HttpError(403, 'FormDesk 本地账号不存在')
        const permissions = permissionOptions(authRequest)
        if (['formdesk.page.draft', 'formdesk.document.exportPdf'].some(key => !repository.hasUserPermission(localUser.id, key, permissions))) {
          throw new HttpError(403, '无权访问该 FormDesk 功能')
        }
        // Re-read local role/customer assignments after rendering. The platform
        // administrator flag remains the identity verified for this HTTP request.
        const currentAccessUser = permissions.locked ? { ...localUser, role: 'admin' as const } : localUser
        folioDocumentSnapshots.assertCurrentAccess(draft, currentAccessUser, coreCatalog)
      }
      let evidence = repository.getDocumentExportEvidence(exportId, {
        actorUserId: dataAccessUser.id,
        requestFingerprint: fingerprint,
        assertCurrentAccess: assertEvidenceAccess,
      })
      let exportDraft = payload.draft
      let resolved: ReturnType<typeof resolveDocument>
      let folioSnapshots: FolioDocumentSnapshotReference[]
      let signatureLayers = payload.signatureLayers ?? { pickup: [], delivery: [] }
      let serviceCompanyLabels: Record<string, string>

      if (evidence) {
        if (evidence.actorUserId !== dataAccessUser.id || evidence.requestFingerprint !== fingerprint) {
          throw new HttpError(409, '导出批次已用于其它制单内容，请重新导出')
        }
        folioDocumentSnapshots.assertCurrentAccess(evidence.draft, dataAccessUser, coreCatalog)
        exportDraft = evidence.draft
        resolved = evidence.resolved
        folioSnapshots = evidence.folioSnapshots
        signatureLayers = evidence.signatureLayers
        serviceCompanyLabels = evidence.serviceCompanyLabels
      } else {
        const snapshots = await folioDocumentSnapshots.resolve(payload.draft, dataAccessUser, payload.folioSnapshots, { allowLegacyGroupReferences: false })
        const bootstrap = {
          currentUser,
          masterData: snapshots.masterData,
          documentDefaults: {
            operatorName: currentUser.name,
            operatorPhone: currentUser.phone,
          },
          signingPresets: await loadSigningPresets(
          request as AuthenticatedRequest,
          dataAccessUser,
          snapshots.masterData.serviceCompanies,
          { coreCatalog },
        ),
        }
        if (
          draftRequiresContract(snapshots.resolvedDraft, bootstrap.masterData.products) &&
          !snapshots.resolvedDraft.upstreamContractNumber?.trim()
        ) {
          throw new HttpError(400, '该产品制单时必须填写合同编号')
        }
        resolved = resolveDocument(
          bootstrap,
          snapshots.resolvedDraft,
          hydrateSignatureLayersForPdf(
            applyAutomaticSigningLayers(bootstrap, snapshots.resolvedDraft, payload.signatureLayers),
            bootstrap.signingPresets,
          ),
        )
        folioSnapshots = snapshots.folioSnapshots
        serviceCompanyLabels = Object.fromEntries(bootstrap.masterData.serviceCompanies.map(company => [company.id, company.shortName || company.name]))
      }
      const deliveryIndex = side === 'delivery' ? readDeliveryIndex(payload.deliveryIndex) : null

      if (deliveryIndex === -1) {
        throw new HttpError(400, '送货单序号不正确')
      }

      let deliveryDocument =
        side === 'delivery' && deliveryIndex !== null
          ? resolved.deliveryDocuments[deliveryIndex]
          : resolved.deliveryDocument

      if (side === 'delivery' && deliveryIndex !== null && !deliveryDocument) {
        throw new HttpError(400, '送货单序号超出范围')
      }

      let renderInput =
        side === 'delivery' && deliveryDocument
          ? { ...resolved, deliveryDocument }
          : resolved
      let buffer = await renderPdf(renderInput, side)

      if (!evidence) {
        const stored = repository.createDocumentExportEvidence({
          exportId,
          actorUserId: dataAccessUser.id,
          requestFingerprint: fingerprint,
          draft: exportDraft,
          signatureLayers,
          resolved,
          folioSnapshots,
          serviceCompanyLabels,
          createdAt: new Date().toISOString(),
        }, assertEvidenceAccess)
        evidence = stored.evidence
        if (!stored.created) {
          if (evidence.actorUserId !== dataAccessUser.id || evidence.requestFingerprint !== fingerprint) {
            throw new HttpError(409, '导出批次已用于其它制单内容，请重新导出')
          }
          assertEvidenceAccess(evidence.draft)
          exportDraft = evidence.draft
          resolved = evidence.resolved
          serviceCompanyLabels = evidence.serviceCompanyLabels
          deliveryDocument = side === 'delivery' && deliveryIndex !== null
            ? resolved.deliveryDocuments[deliveryIndex]
            : resolved.deliveryDocument
          if (side === 'delivery' && deliveryIndex !== null && !deliveryDocument) throw new HttpError(400, '送货单序号超出范围')
          renderInput = side === 'delivery' && deliveryDocument ? { ...resolved, deliveryDocument } : resolved
          buffer = await renderPdf(renderInput, side)
        }
      }
      const filename = frozenDocumentExportFilename(
        exportDraft,
        resolved,
        serviceCompanyLabels,
        side,
        side === 'delivery' ? deliveryDocument : undefined,
        deliveryIndex,
      )
      const sha256 = createHash('sha256').update(buffer).digest('hex')
      repository.recordDocumentExportFile({
        exportId,
        side,
        deliveryIndex,
        filename,
        byteLength: buffer.length,
        sha256,
        createdAt: new Date().toISOString(),
      })

      const actorAuthUserId =
        (currentUser as { authUserId?: string }).authUserId ??
        authRequest.platformAccess?.accountId ??
        null
      const syncOutcome = await syncRecordedExportFileToPacta({
        repository,
        corePool,
        exportId,
        side,
        deliveryIndex,
        evidence,
        fileName: filename,
        sha256,
        actorAuthUserId,
        coreCatalog,
      })

      response.setHeader('Content-Type', 'application/pdf')
      response.setHeader('X-Formdesk-Pacta-Sync', syncOutcome.status)
      if (deliveryIndex !== null) {
        response.setHeader('X-Formdesk-Delivery-Index', String(deliveryIndex))
      }
      response.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      )
      response.send(buffer)
    } catch (error) {
      next(knownRequestError(error))
    }
  })

  app.get('/api/pacta-sync/status', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, ['formdesk.page.settings'])
    response.json({
      coreDatabaseConfigured: Boolean(corePool),
      ...repository.listPactaExportSyncSummary(),
    })
  })

  app.post('/api/pacta-sync/retry', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      requirePermissions(repository, authRequest, ['formdesk.page.settings'], { mutable: true })
      const limitRaw = (request.body as { limit?: unknown } | undefined)?.limit
      const limit = typeof limitRaw === 'number' && Number.isInteger(limitRaw) && limitRaw > 0 && limitRaw <= 200
        ? limitRaw
        : 50
      if (!corePool) {
        const summary = repository.listPactaExportSyncSummary()
        response.json({
          coreDatabaseConfigured: false,
          attempted: 0,
          synced: 0,
          skipped: 0,
          pending: summary.pendingCount,
          summary,
        })
        return
      }
      const result = await retryPendingPactaExports({ repository, corePool, limit })
      const summary = repository.listPactaExportSyncSummary()
      response.json({
        coreDatabaseConfigured: true,
        attempted: result.attempted,
        synced: result.synced,
        skipped: result.skipped,
        pending: result.pending,
        summary,
      })
    } catch (error) {
      next(knownRequestError(error))
    }
  })

}
