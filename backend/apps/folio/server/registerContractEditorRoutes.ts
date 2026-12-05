import { createHash } from 'node:crypto'
import express from 'express'
import {
  applyOverrideAddendumToParent,
  archiveFolioContract,
  archiveFolioContractDraft,
  completeFolioContractDraft,
  ContractEditorValidationError,
  createFolioContract,
  findFolioContractByFileSha256,
  FolioContractError,
  getContractHierarchyPreview,
  getFolioContract,
  getFolioFileById,
  inspectParentOverrideImpact,
  listFolioContractDrafts,
  loadContractEditorCatalogData,
  matchRecognizedContractEntities,
  normalizeContractEditorPayload,
  saveFolioContractDraft,
  toCreateFolioContractInput,
  toUpdateFolioContractInput,
  updateFolioContract,
  type ContractRecognitionClient,
  type FolioContractKind,
} from '@trada/core-db/folio-master'
import { requireActor, requireEditor, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import type { PostgresFolioRepository } from './postgresRepository.js'

const MAX_CONTRACT_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_CONTRACT_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

function mapError(error: unknown): never {
  if (error instanceof HttpError) throw error
  if (error instanceof ContractEditorValidationError) throw new HttpError(error.status, error.message)
  if (error instanceof FolioContractError) throw new HttpError(error.status, error.message)
  const msg = error instanceof Error ? error.message : '操作失败'
  if (msg.includes('不存在')) throw new HttpError(404, msg)
  if (msg.includes('已被其他人修改')) throw new HttpError(409, msg)
  if (msg.includes('不能') || msg.includes('必填') || msg.includes('无效')) throw new HttpError(400, msg)
  throw error
}

export function registerContractEditorRoutes(
  app: express.Express,
  repository: PostgresFolioRepository,
  options: { recognitionClient?: ContractRecognitionClient } = {},
) {
  app.get('/api/contract-editor/bootstrap', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const [catalogData, capState, recognitionStatus] = await Promise.all([
        loadContractEditorCatalogData(repository.pool),
        repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin),
        options.recognitionClient
          ? options.recognitionClient.getStatus()
          : Promise.resolve({ available: false, visionReady: false, provider: 'qwen' as const, model: null }),
      ])
      const keys = capState.effectivePermissionKeys
      response.set('Cache-Control', 'no-store').json({
        ...catalogData,
        recognition: recognitionStatus,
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
      const rawId = String(request.params.id)
      const contractId = rawId === 'new' ? null : rawId
      const candidateParentId =
        typeof request.query.candidateParentId === 'string' && request.query.candidateParentId.trim()
          ? request.query.candidateParentId.trim()
          : null
      const contractKind =
        typeof request.query.contractKind === 'string' && request.query.contractKind.trim()
          ? (request.query.contractKind.trim() as FolioContractKind)
          : undefined
      const preview = await getContractHierarchyPreview(repository.pool, {
        contractId,
        candidateParentId,
        contractKind,
      })
      response.set('Cache-Control', 'no-store').json({ preview })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const impact = await inspectParentOverrideImpact(repository.pool, String(request.params.id))
      response.set('Cache-Control', 'no-store').json({ impact })
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.post('/api/contract-editor/contracts/:id/archive', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const body = (request.body ?? {}) as { expectedVersion?: number; archiveIdleChildren?: boolean }
      const client = await repository.pool.connect()
      try {
        await client.query('BEGIN')
        const result = await archiveFolioContract(client, contractId, {
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
          archiveIdleChildren: Boolean(body.archiveIdleChildren),
          actorAuthUserId: actor.authUserId,
          actorDisplayName: actor.displayName,
          originApp: 'folio',
        })
        await client.query('COMMIT')
        response.json(result)
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        mapError(err)
      } finally {
        client.release()
      }
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.get('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const contract = await getFolioContract(repository.pool, String(request.params.id), {
        includeDeleted: true,
      })
      if (!contract) throw new HttpError(404, '合同不存在')
      response.set('Cache-Control', 'no-store').json({ contract })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const normalized = normalizeContractEditorPayload(request.body)
      const client = await repository.pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await createFolioContract(
          client,
          toCreateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'folio',
          }),
        )
        if (normalized.draftId) {
          await completeFolioContractDraft(client, normalized.draftId, actor.authUserId, contract.id)
        }
        let overrideResult: { updatedParentId: string; approvedRetroactiveExecutionIds: string[] } | null = null
        if (contract.documentNature === 'addendum' && contract.addendumMode === 'override' && contract.parentContractId) {
          const applied = await applyOverrideAddendumToParent(client, contract, {
            recalculateExecutionIds: normalized.recalculateInTransitExecutionIds,
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'folio',
          })
          overrideResult = {
            updatedParentId: applied.updatedParent.id,
            approvedRetroactiveExecutionIds: applied.approvedRetroactiveExecutionIds,
          }
        }
        await client.query('COMMIT')
        response.status(201).json({ contract, ...(overrideResult ? { overrideResult } : {}) })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        mapError(err)
      } finally {
        client.release()
      }
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.put('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const normalized = normalizeContractEditorPayload(request.body, { requireVersion: true })
      const client = await repository.pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await updateFolioContract(
          client,
          String(request.params.id),
          toUpdateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'folio',
          }),
        )
        await client.query('COMMIT')
        response.json({ contract })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        mapError(err)
      } finally {
        client.release()
      }
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.post(
    '/api/contract-editor/attachments',
    express.raw({ type: '*/*', limit: `${MAX_CONTRACT_FILE_BYTES}b` }),
    async (request, response, next) => {
      try {
        const actor = requireEditor(request as AuthenticatedRequest)
        const encoded = request.header('x-file-name')
        if (!encoded) throw new HttpError(400, '缺少 x-file-name')
        let name = ''
        try {
          name = decodeURIComponent(encoded).trim()
        } catch {
          throw new HttpError(400, 'x-file-name 无效')
        }
        if (!name || name.length > 255 || /[\\/\0]/.test(name)) throw new HttpError(400, '附件名称无效')
        const type = (request.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
        if (!ALLOWED_CONTRACT_MIME_TYPES.has(type)) {
          throw new HttpError(400, '只支持 PDF、PNG 或 JPEG 合同附件')
        }
        if (!Buffer.isBuffer(request.body) || request.body.length === 0 || request.body.length > MAX_CONTRACT_FILE_BYTES) {
          throw new HttpError(400, '附件大小无效（须不超过 10 MB）')
        }
        const sha256 = createHash('sha256').update(request.body).digest('hex')
        const capState = await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
        const canViewRecords = capState.effectivePermissionKeys.includes('records.view')
        const duplicate = canViewRecords
          ? await findFolioContractByFileSha256(repository.pool, sha256, { includeDeleted: true })
          : null
        const uploaded = await repository.uploadAttachment({
          data: request.body,
          name,
          type,
          actorAuthUserId: actor.authUserId,
        })
        const fileRecord = await getFolioFileById(repository.pool, uploaded.fileToken)
        response.status(201).json({
          file: fileRecord ?? {
            id: uploaded.fileToken,
            fileName: uploaded.name,
            mimeType: uploaded.type ?? type,
            byteSize: uploaded.size ?? request.body.length,
            sha256,
            storageKey: '',
            ownerAuthUserId: actor.authUserId,
            createdAt: new Date().toISOString(),
          },
          duplicateContract: duplicate
            ? { id: duplicate.id, code: duplicate.code, title: duplicate.title, status: duplicate.status }
            : null,
        })
      } catch (error) {
        next(error)
      }
    },
  )

  app.get('/api/contract-editor/attachments/:fileId', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const downloaded = await repository.downloadAttachment(String(request.params.fileId))
      const inline = request.query.inline === '1'
      response.type(downloaded.type)
      response.setHeader(
        'content-disposition',
        `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(downloaded.name)}`,
      )
      response.send(Buffer.from(downloaded.data))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/recognize', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      if (!options.recognitionClient) {
        response.status(503).json({ message: '千问合同识别服务尚未配置，可直接手动填写合同信息' })
        return
      }
      const body = (request.body ?? {}) as Record<string, unknown>
      const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : ''
      if (!fileId) throw new HttpError(400, '请先上传合同附件')
      const direction = body.direction === 'sale' ? 'sale' : 'purchase'
      const documentType =
        body.documentType === 'addendum' || body.documentType === 'quotation' || body.documentType === 'order'
          ? body.documentType
          : 'contract'

      const downloaded = await repository.downloadAttachment(fileId)
      const mimeType = downloaded.type.toLowerCase()
      if (mimeType !== 'application/pdf' && mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
        throw new HttpError(400, '当前文件类型不支持 AI 识别，请上传 PDF、PNG 或 JPEG')
      }

      const catalog = await loadContractEditorCatalogData(repository.pool)
      const ownEntityCandidates = catalog.entities
        .filter((e) => e.usage.includes('我方主体'))
        .map((e) => ({ name: e.name, taxId: e.taxId }))

      const recognition = await options.recognitionClient.recognize({
        direction,
        documentType,
        base64: Buffer.from(downloaded.data).toString('base64'),
        fileName: downloaded.name,
        mimeType,
        ownEntityCandidates,
      })

      const matched = matchRecognizedContractEntities(recognition, catalog.entities)
      const warnings = [
        ...new Set([
          ...recognition.warnings,
          '视觉模型证据来自合同页面，回填前请对照原件核对',
          ...(matched.swapped ? ['已根据我方主体资料自动校正签约双方'] : []),
        ]),
      ]
      response.json({
        recognition: {
          ...recognition,
          fields: matched.fields,
          direction,
          documentType,
          warnings,
        },
        matches: {
          ownEntityId: matched.ownEntityId,
          counterpartyEntityId: matched.counterpartyEntityId,
          customerGroupId: matched.customerGroupId,
        },
      })
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.get('/api/contract-editor/drafts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const drafts = await listFolioContractDrafts(repository.pool, actor.authUserId, { includeCompleted: true })
      response.set('Cache-Control', 'no-store').json({ drafts })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/drafts', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const body = (request.body ?? {}) as Record<string, unknown>
      const contractKind =
        body.contractKind === 'sale' ||
        body.contractKind === 'transport' ||
        body.contractKind === 'tripartite' ||
        body.contractKind === 'other'
          ? (body.contractKind as FolioContractKind)
          : 'purchase'
      const draft = await saveFolioContractDraft(repository.pool, {
        id: typeof body.id === 'string' ? body.id : null,
        ownerAuthUserId: actor.authUserId,
        originApp: 'folio',
        title: typeof body.title === 'string' ? body.title : '',
        contractKind,
        payload: body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {},
      })
      response.json({ draft })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contract-editor/drafts/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      await archiveFolioContractDraft(repository.pool, String(request.params.id), actor.authUserId)
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
