import express from 'express'
import {
  buildContractAttachmentContentDisposition,
  createContractEditorKernel,
  createContractFileStorageHelper,
  getFolioContract,
  getFolioFileById,
  MAX_CONTRACT_FILE_BYTES,
  type ContractRecognitionClient,
  type FolioContractHierarchyPreview,
} from '@trada/core-db/folio-master'
import { requireActor, type AuthenticatedRequest, type PactaActor } from './auth.js'
import { type PactaFileStorage } from './fileStorage.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import { hasPactaPermission } from './permissions.js'

export interface RegisterPactaContractEditorOptions {
  storageDir?: string
  folioStorageDir?: string
  fileStorage?: PactaFileStorage
  recognitionClient?: ContractRecognitionClient
}

/** Strictly strip all price/tax/currency/amount fields from parent contract in Pacta hierarchy preview. */
function sanitizeParentContractForPacta(parent: FolioContractHierarchyPreview['parentContract']) {
  if (!parent) return null
  return {
    id: parent.id,
    code: parent.code,
    title: parent.title,
    contractKind: parent.contractKind,
    documentNature: parent.documentNature,
    status: parent.status,
    ownEntityIds: parent.ownEntityIds,
    counterpartyEntityIds: parent.counterpartyEntityIds,
    customerGroupId: parent.customerGroupId,
    parentContractId: parent.parentContractId,
    addendumMode: parent.addendumMode ?? null,
    signedDate: parent.signedDate,
    effectiveDate: parent.effectiveDate,
    expiryDate: parent.expiryDate,
    commercialTermsScope: parent.commercialTermsScope,
    tradeTerm: parent.tradeTerm,
    priceBasis: parent.priceBasis,
    paymentDays: parent.paymentDays,
    settlementCycle: parent.settlementCycle ?? null,
    reconciliationDay: parent.reconciliationDay ?? null,
    reconciliationDaySecondary: parent.reconciliationDaySecondary ?? null,
    paymentAnchor: parent.paymentAnchor ?? null,
    productIds: parent.productIds,
    productQuotas: parent.productQuotas.map((q) => ({
      id: q.id,
      productId: q.productId,
      tierIndex: q.tierIndex,
      tierLabel: q.tierLabel,
      ratioPercent: q.ratioPercent,
      agreedQuantity: q.agreedQuantity,
      agreedUnit: q.agreedUnit,
      unitWeightKg: q.unitWeightKg,
      agreedQtyTon: q.agreedQtyTon,
      quotaDeductionBasis: q.quotaDeductionBasis,
      tradeTerm: q.tradeTerm,
      priceBasis: q.priceBasis,
      paymentDays: q.paymentDays,
      sortOrder: q.sortOrder,
    })),
  }
}

export function registerPactaContractEditorRoutes(
  app: express.Express,
  store: PactaStore,
  options: RegisterPactaContractEditorOptions = {},
) {
  const storageHelper = createContractFileStorageHelper({
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
    fileStorageOverride: options.fileStorage,
    createNotFoundError: (message) => new HttpError(404, message),
  })
  const readFileBytes = (storageKey: string) => storageHelper.readFileBytes(storageKey, '合同附件文件不存在')

  const kernel = createContractEditorKernel({
    pool: store.pool,
    originApp: 'pacta',
    recognitionClient: options.recognitionClient,
    createError: (status, message) => new HttpError(status, message),
    isPassthroughError: (error) => error instanceof HttpError,
  })

  const assertCustomerGroup = (actor: PactaActor, customerGroupId: string | null, forbiddenMessage: string) => {
    if (!store.canActorAccessCustomerGroup(actor, customerGroupId)) {
      throw new HttpError(403, forbiddenMessage)
    }
  }

  const assertContractAccess = async (
    actor: PactaActor,
    contractId: string,
    notFoundMessage: string,
    forbiddenMessage: string,
  ) => {
    const contract = await getFolioContract(store.pool, contractId)
    if (!contract) throw new HttpError(404, notFoundMessage)
    assertCustomerGroup(actor, contract.customerGroupId, forbiddenMessage)
    return contract
  }

  app.get('/api/contract-editor/bootstrap', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const result = await kernel.getBootstrap({
        permissions: { canCreate: true, canEdit: true, canUpload: true },
        filterParentContracts: async (parents) => {
          if (!parents.length) return []
          const scoped = await Promise.all(
            parents.map(async (p) => {
              const full = await getFolioContract(store.pool, p.id)
              return full && store.canActorAccessCustomerGroup(actor, full.customerGroupId) ? p : null
            }),
          )
          return scoped.filter((p): p is NonNullable<typeof p> => p !== null)
        },
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/hierarchy-preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const result = await kernel.getHierarchyPreview({
        rawId: String(request.params.id),
        candidateParentId: request.query.candidateParentId,
        contractKind: request.query.contractKind,
        beforeLoad: async ({ contractId, candidateParentId }) => {
          if (contractId) {
            await assertContractAccess(actor, contractId, '合同不存在', '无权访问该客户集团的合同')
          }
          if (candidateParentId) {
            await assertContractAccess(actor, candidateParentId, '目标前序父合同不存在', '无权挂载该客户集团的前序父合同')
          }
        },
        afterLoad: async (preview) => {
          for (const anc of preview.ancestors) {
            const ancFull = await getFolioContract(store.pool, anc.id)
            if (ancFull) assertCustomerGroup(actor, ancFull.customerGroupId, '无权访问该父合同层级链路')
          }
        },
        transformPreview: (preview) => ({
          ...preview,
          parentContract: sanitizeParentContractForPacta(preview.parentContract),
        }),
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const result = await kernel.getOverrideImpact({
        contractId,
        authorize: async () => {
          await assertContractAccess(actor, contractId, '合同不存在', '无权查看该客户集团的修订影响')
        },
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts/:id/archive', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const result = await kernel.archiveContract({
        contractId,
        body: request.body,
        actor,
        authorize: async () => {
          await assertContractAccess(actor, contractId, '合同不存在', '无权归档该客户集团的合同')
        },
      })
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const result = await kernel.getContract({
        contractId: String(request.params.id),
        authorize: (contract) => assertCustomerGroup(actor, contract.customerGroupId, '无权访问该客户集团的合同'),
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const result = await kernel.createContract({
        body: request.body,
        actor,
        authorizeNormalized: async (normalized) => {
          assertCustomerGroup(actor, normalized.customerGroupId, '无权为该客户集团录入合同')
          if (normalized.parentContractId) {
            await assertContractAccess(
              actor,
              normalized.parentContractId,
              '目标前序父合同不存在',
              '无权挂载或修订该客户集团的前序父合同',
            )
          }
        },
      })
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const result = await kernel.updateContract({
        contractId,
        body: request.body,
        actor,
        applyOverrideAddendum: true,
        includeParentChangeNotice: true,
        authorizeExisting: async () => {
          await assertContractAccess(actor, contractId, '合同不存在', '无权修改该客户集团的合同')
        },
        authorizeNormalized: async (normalized) => {
          assertCustomerGroup(actor, normalized.customerGroupId, '无权将合同归属到该客户集团')
          if (normalized.parentContractId) {
            await assertContractAccess(
              actor,
              normalized.parentContractId,
              '目标前序父合同不存在',
              '无权挂载或修订该客户集团的前序父合同',
            )
          }
        },
      })
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post(
    '/api/contract-editor/attachments',
    express.raw({ type: '*/*', limit: `${MAX_CONTRACT_FILE_BYTES}b` }),
    async (request, response, next) => {
      try {
        const actor = requireActor(request as AuthenticatedRequest)
        const result = await kernel.uploadAttachment({
          encodedFileName: request.header('x-file-name'),
          contentType: request.header('content-type'),
          body: request.body,
          includeDeletedDuplicates: false,
          resolveDuplicateVisibility: (duplicate) =>
            hasPactaPermission(actor, 'pacta.contracts.read') &&
            store.canActorAccessCustomerGroup(actor, duplicate.customerGroupId)
              ? 'visible'
              : 'protected',
          persistFile: (validated) =>
            storageHelper.persistUploadedFile(store.pool, {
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

  app.get('/api/contract-editor/attachments/:fileId', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const file = await getFolioFileById(store.pool, String(request.params.fileId))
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

  app.post('/api/contract-editor/recognize', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const result = await kernel.recognizeContract({
        body: request.body,
        loadFile: async (fileId) => {
          const file = await getFolioFileById(store.pool, fileId)
          if (!file) throw new HttpError(404, '附件不存在')
          return { data: readFileBytes(file.storageKey), name: file.fileName, mimeType: file.mimeType }
        },
      })
      response.status(result.status).json(result.body)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/drafts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      response.set('Cache-Control', 'no-store').json(await kernel.listDrafts(actor.authUserId))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/drafts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      response.json(await kernel.saveDraft({ body: request.body, ownerAuthUserId: actor.authUserId }))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contract-editor/drafts/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      await kernel.deleteDraft({ draftId: String(request.params.id), ownerAuthUserId: actor.authUserId })
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
