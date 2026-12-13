import express from 'express'
import type { Pool } from 'pg'
import {
  buildContractAttachmentContentDisposition,
  createContractEditorKernel,
  createContractFileStorageHelper,
  getFolioContract,
  getFolioFileById,
  MAX_CONTRACT_FILE_BYTES,
  type ContractRecognitionClient,
} from '@trada/core-db/folio-master'
import type { ApiSettingsStore } from './apiSettings.js'
import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import type { ContractRecognizer } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import { isGlobalReader } from './domain.js'
import { syncFolioContractsToRicher } from './folioContractSync.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission } from './permissions.js'
import { visibleOwnerAuthUserIds } from './postgresRepositoryHelpers.js'

export interface RegisterRicherContractEditorOptions {
  pool: Pick<Pool, 'query' | 'connect'>
  storageDir?: string
  folioStorageDir?: string
  contractRecognizer?: ContractRecognizer
  contractVisionPreparer?: ContractVisionPreparer
  apiSettingsStore?: ApiSettingsStore
}

export function registerRicherContractEditorRoutes(
  app: express.Express,
  options: RegisterRicherContractEditorOptions,
) {
  const { pool, contractRecognizer, contractVisionPreparer, apiSettingsStore } = options

  const storageHelper = createContractFileStorageHelper({
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
    createNotFoundError: (message) => new HttpError(404, message),
  })
  const readFileBytes = (storageKey: string) => storageHelper.readFileBytes(storageKey, '合同附件文件不存在')

  const isRecognizerConfigured = async () =>
    contractRecognizer
      ? 'isConfigured' in contractRecognizer && typeof contractRecognizer.isConfigured === 'function'
        ? await (contractRecognizer as { isConfigured: () => Promise<boolean> }).isConfigured()
        : true
      : false

  const recognitionClient: ContractRecognitionClient = {
    async getStatus() {
      const isConfigured = await isRecognizerConfigured()
      const status = apiSettingsStore ? await apiSettingsStore.getStatus().catch(() => null) : null
      const available = Boolean(isConfigured)
      const visionReady = Boolean(available && contractVisionPreparer)
      return {
        available,
        visionReady,
        provider: 'qwen',
        model: status?.enabled ? status.model : null,
      }
    },
    async recognize(input) {
      if (!contractRecognizer || !contractVisionPreparer) {
        throw new HttpError(503, '千问合同识别服务尚未配置，可直接手动填写合同信息')
      }
      const visual = await contractVisionPreparer.prepare({
        data: Buffer.from(input.base64, 'base64'),
        mimeType: input.mimeType,
        fileName: input.fileName,
      })
      const rawRecognition = await contractRecognizer.recognize({
        direction: input.direction,
        documentType: input.documentType,
        documentImages: visual.images,
        ownEntityCandidates: input.ownEntityCandidates,
      })
      return {
        ...rawRecognition,
        input: {
          method: 'qwen_vision',
          pagesProcessed: visual.pagesProcessed,
          pagesTotal: visual.pagesTotal,
        },
      }
    },
  }

  const kernel = createContractEditorKernel({
    pool,
    originApp: 'richer',
    recognitionClient,
    createError: (status, message) => new HttpError(status, message),
    isPassthroughError: (error) => error instanceof HttpError,
  })

  const requireContractManageAccess = (request: RicherAuthenticatedRequest) => {
    const actor = requireRicherActor(request)
    if (request.readonlyPreview) throw new HttpError(403, '只读预览模式不能写入数据')
    if (!hasRicherPermission(actor, 'contracts.manage')) {
      throw new HttpError(403, '没有 Richer 合同维护权限')
    }
    return actor
  }

  const logSyncFailure = (syncError: unknown) => {
    console.warn(
      '[richer-contract-editor-sync]',
      syncError instanceof Error ? syncError.message : String(syncError),
    )
  }

  app.get('/api/contract-editor/bootstrap', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const canManage = !request.readonlyPreview && hasRicherPermission(actor, 'contracts.manage')
      const result = await kernel.getBootstrap({
        permissions: { canCreate: canManage, canEdit: canManage, canUpload: canManage },
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/hierarchy-preview', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const result = await kernel.getHierarchyPreview({
        rawId: String(request.params.id),
        candidateParentId: request.query.candidateParentId,
        contractKind: request.query.contractKind,
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const result = await kernel.getOverrideImpact({ contractId: String(request.params.id) })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts/:id/archive', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const result = await kernel.archiveContract({
        contractId: String(request.params.id),
        body: request.body,
        actor,
      })
      await syncFolioContractsToRicher(pool as Pool, {
        targetFolioContractIds: [String(request.params.id)],
      }).catch(() => {})
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const result = await kernel.getContract({ contractId: String(request.params.id) })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const result = await kernel.createContract({ body: request.body, actor })
      const createdTargets = [
        result.contract.id,
        result.overrideResult?.updatedParentId,
      ].filter((id): id is string => Boolean(id))
      await syncFolioContractsToRicher(pool as Pool, {
        targetFolioContractIds: createdTargets,
      }).catch(logSyncFailure)
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/contract-editor/contracts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const contractId = String(request.params.id)
      const result = await kernel.updateContract({
        contractId,
        body: request.body,
        actor,
        authorizeExisting: async () => {
          const existing = await getFolioContract(pool, contractId)
          if (!existing) throw new HttpError(404, '合同不存在')
        },
      })
      await syncFolioContractsToRicher(pool as Pool, {
        targetFolioContractIds: [contractId],
      }).catch(logSyncFailure)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post(
    '/api/contract-editor/attachments',
    express.raw({ type: '*/*', limit: `${MAX_CONTRACT_FILE_BYTES}b` }),
    async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireContractManageAccess(request)
        const result = await kernel.uploadAttachment({
          encodedFileName: request.header('x-file-name'),
          contentType: request.header('content-type'),
          body: request.body,
          includeDeletedDuplicates: false,
          resolveDuplicateVisibility: async (duplicate) => {
            if (isGlobalReader(actor)) return 'visible'
            const visibleOwners = visibleOwnerAuthUserIds(actor)
            const matchRow = await pool
              .query<{ ok: number }>(
                `SELECT 1 AS ok
                 FROM legal_contracts lc
                 LEFT JOIN trade_deals td ON td.id = lc.deal_id
                 WHERE lc.folio_contract_id = $1
                   AND COALESCE(td.owner_auth_user_id, lc.owner_auth_user_id) = ANY($2::text[])
                 LIMIT 1`,
                [duplicate.id, visibleOwners],
              )
              .catch(() => ({ rowCount: 0 }))
            return matchRow.rowCount ? 'visible' : 'protected'
          },
          persistFile: (validated) =>
            storageHelper.persistUploadedFile(pool, {
              bytes: validated.bytes,
              fileName: validated.fileName,
              mimeType: validated.mimeType,
              byteSize: validated.byteSize,
              sha256: validated.sha256,
              storageKey: validated.storageKey,
              ownerAuthUserId: actor.authUserId,
            }),
        })
        response.status(201).json(result)
      } catch (error) {
        next(error)
      }
    },
  )

  app.get('/api/contract-editor/attachments/:fileId', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const file = await getFolioFileById(pool, String(request.params.fileId))
      if (!file) throw new HttpError(404, '附件不存在')
      const data = readFileBytes(file.storageKey)
      response.type(file.mimeType)
      response.setHeader(
        'content-disposition',
        buildContractAttachmentContentDisposition(file.fileName, request.query.inline === '1'),
      )
      response.send(Buffer.from(data))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/recognize', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireContractManageAccess(request)
      if (!contractRecognizer || !(await isRecognizerConfigured())) {
        response.status(503).json({ message: '千问合同识别服务尚未配置，可直接手动填写合同信息' })
        return
      }
      if (!contractVisionPreparer) {
        response.status(503).json({ message: '合同视觉输入尚未配置，可直接手动填写合同信息' })
        return
      }
      const result = await kernel.recognizeContract({
        body: request.body,
        loadFile: async (fileId) => {
          const file = await getFolioFileById(pool, fileId)
          if (!file) throw new HttpError(404, '附件不存在')
          return { data: readFileBytes(file.storageKey), name: file.fileName, mimeType: file.mimeType }
        },
      })
      response.status(result.status).json(result.body)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/drafts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      response.set('Cache-Control', 'no-store').json(await kernel.listDrafts(actor.authUserId))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/drafts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      response.json(await kernel.saveDraft({ body: request.body, ownerAuthUserId: actor.authUserId }))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contract-editor/drafts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      await kernel.deleteDraft({ draftId: String(request.params.id), ownerAuthUserId: actor.authUserId })
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
