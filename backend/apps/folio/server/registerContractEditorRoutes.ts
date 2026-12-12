import express from 'express'
import {
  buildContractAttachmentContentDisposition,
  createContractEditorKernel,
  getFolioFileById,
  MAX_CONTRACT_FILE_BYTES,
  type ContractRecognitionClient,
} from '@trada/core-db/folio-master'
import { requireActor, requireEditor, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import type { PostgresFolioRepository } from './postgresRepository.js'

export function registerContractEditorRoutes(
  app: express.Express,
  repository: PostgresFolioRepository,
  options: { recognitionClient?: ContractRecognitionClient } = {},
) {
  const kernel = createContractEditorKernel({
    pool: repository.pool,
    originApp: 'folio',
    recognitionClient: options.recognitionClient,
    createError: (status, message) => new HttpError(status, message),
    isPassthroughError: (error) => error instanceof HttpError,
  })

  app.get('/api/contract-editor/bootstrap', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const [capState, bootstrap] = await Promise.all([
        repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin),
        kernel.getBootstrap({
          permissions: { canCreate: false, canEdit: false, canUpload: false },
        }),
      ])
      const keys = capState.effectivePermissionKeys
      response.set('Cache-Control', 'no-store').json({
        ...bootstrap,
        permissions: {
          canCreate: actor.canEdit && keys.includes('records.create'),
          canEdit: actor.canEdit && keys.includes('records.edit'),
          canUpload: actor.canEdit && keys.includes('attachments.upload'),
        },
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/hierarchy-preview', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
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

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const result = await kernel.getOverrideImpact({ contractId: String(request.params.id) })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts/:id/archive', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const result = await kernel.archiveContract({
        contractId: String(request.params.id),
        body: request.body,
        actor,
      })
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const result = await kernel.getContract({
        contractId: String(request.params.id),
        includeDeleted: true,
      })
      response.set('Cache-Control', 'no-store').json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const result = await kernel.createContract({ body: request.body, actor })
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const result = await kernel.updateContract({
        contractId: String(request.params.id),
        body: request.body,
        actor,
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
        const actor = requireEditor(request as AuthenticatedRequest)
        const capState = await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
        const canViewRecords = capState.effectivePermissionKeys.includes('records.view')
        const result = await kernel.uploadAttachment({
          encodedFileName: request.header('x-file-name'),
          contentType: request.header('content-type'),
          body: request.body,
          checkDuplicate: canViewRecords,
          includeDeletedDuplicates: true,
          persistFile: async (validated) => {
            const uploaded = await repository.uploadAttachment({
              data: validated.bytes,
              name: validated.fileName,
              type: validated.mimeType,
              actorAuthUserId: actor.authUserId,
            })
            const fileRecord = await getFolioFileById(repository.pool, uploaded.fileToken)
            return (
              fileRecord ?? {
                id: uploaded.fileToken,
                fileName: uploaded.name,
                mimeType: uploaded.type ?? validated.mimeType,
                byteSize: uploaded.size ?? validated.byteSize,
                sha256: validated.sha256,
                storageKey: '',
                ownerAuthUserId: actor.authUserId,
                createdAt: new Date().toISOString(),
              }
            )
          },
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
      const downloaded = await repository.downloadAttachment(String(request.params.fileId))
      response.type(downloaded.type)
      response.setHeader(
        'content-disposition',
        buildContractAttachmentContentDisposition(downloaded.name, request.query.inline === '1'),
      )
      response.send(Buffer.from(downloaded.data))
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
          const downloaded = await repository.downloadAttachment(fileId)
          return { data: downloaded.data, name: downloaded.name, mimeType: downloaded.type }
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
      const actor = requireEditor(request as AuthenticatedRequest)
      response.json(await kernel.saveDraft({ body: request.body, ownerAuthUserId: actor.authUserId }))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contract-editor/drafts/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      await kernel.deleteDraft({ draftId: String(request.params.id), ownerAuthUserId: actor.authUserId })
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
