import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import {
  archiveFolioContractDraft,
  completeFolioContractDraft,
  ContractEditorValidationError,
  createFolioContract,
  findFolioContractByFileSha256,
  getFolioContract,
  getFolioFileById,
  listFolioContractDrafts,
  loadContractEditorCatalogData,
  matchRecognizedContractEntities,
  normalizeContractEditorPayload,
  saveFolioContractDraft,
  toCreateFolioContractInput,
  toUpdateFolioContractInput,
  updateFolioContract,
  upsertFolioFile,
  type ContractRecognitionClient,
  type FolioContractKind,
} from '@trada/core-db'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'

const MAX_CONTRACT_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_CONTRACT_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

function mapError(error: unknown): never {
  if (error instanceof HttpError) throw error
  if (error instanceof ContractEditorValidationError) throw new HttpError(error.status, error.message)
  const msg = error instanceof Error ? error.message : '操作失败'
  if (msg.includes('不存在')) throw new HttpError(404, msg)
  if (msg.includes('已被其他人修改')) throw new HttpError(409, msg)
  if (msg.includes('不能') || msg.includes('必填') || msg.includes('无效')) throw new HttpError(400, msg)
  throw error
}

export interface RegisterPactaContractEditorOptions {
  storageDir?: string
  folioStorageDir?: string
  recognitionClient?: ContractRecognitionClient
}

export function registerPactaContractEditorRoutes(
  app: express.Express,
  store: PactaStore,
  options: RegisterPactaContractEditorOptions = {},
) {
  const storageDir = options.storageDir ? path.resolve(options.storageDir) : null
  const folioStorageDir = options.folioStorageDir ? path.resolve(options.folioStorageDir) : null
  const memoryFiles = new Map<string, Uint8Array>()

  const saveFileBytes = (storageKey: string, data: Buffer) => {
    const safeName = path.basename(storageKey)
    if (storageDir) {
      mkdirSync(storageDir, { recursive: true })
      writeFileSync(path.join(storageDir, safeName), data)
    }
    if (folioStorageDir && folioStorageDir !== storageDir) {
      try {
        mkdirSync(folioStorageDir, { recursive: true })
        writeFileSync(path.join(folioStorageDir, safeName), data)
      } catch {
        // Folio storage directory may not be mounted in isolated dev/test environments.
      }
    }
    if (!storageDir) {
      memoryFiles.set(safeName, new Uint8Array(data))
    }
  }

  const readFileBytes = (storageKey: string): Uint8Array => {
    const safeName = path.basename(storageKey)
    const candidates = [storageDir, folioStorageDir].filter((dir): dir is string => Boolean(dir))
    for (const dir of candidates) {
      const fullPath = path.join(dir, safeName)
      if (existsSync(fullPath)) {
        return readFileSync(fullPath)
      }
    }
    const mem = memoryFiles.get(safeName)
    if (mem) return mem
    throw new HttpError(404, '合同附件文件不存在')
  }

  app.get('/api/contract-editor/bootstrap', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const [catalogData, recognitionStatus] = await Promise.all([
        loadContractEditorCatalogData(store.pool),
        options.recognitionClient
          ? options.recognitionClient.getStatus()
          : Promise.resolve({ available: false, visionReady: false, provider: 'qwen' as const, model: null }),
      ])
      response.set('Cache-Control', 'no-store').json({
        ...catalogData,
        recognition: recognitionStatus,
        permissions: {
          canCreate: true,
          canEdit: true,
          canUpload: true,
        },
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const contract = await getFolioContract(store.pool, String(request.params.id))
      if (!contract) throw new HttpError(404, '合同不存在')
      if (!store.canActorAccessCustomerGroup(actor, contract.customerGroupId)) {
        throw new HttpError(403, '无权访问该客户集团的合同')
      }
      response.set('Cache-Control', 'no-store').json({ contract })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const normalized = normalizeContractEditorPayload(request.body)
      if (!store.canActorAccessCustomerGroup(actor, normalized.customerGroupId)) {
        throw new HttpError(403, '无权为该客户集团录入合同')
      }
      const client = await store.pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await createFolioContract(
          client,
          toCreateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'pacta',
          }),
        )
        if (normalized.draftId) {
          await completeFolioContractDraft(client, normalized.draftId, actor.authUserId, contract.id)
        }
        await client.query('COMMIT')
        response.status(201).json({ contract })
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
      const actor = requireActor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const existing = await getFolioContract(store.pool, contractId)
      if (!existing) throw new HttpError(404, '合同不存在')
      if (!store.canActorAccessCustomerGroup(actor, existing.customerGroupId)) {
        throw new HttpError(403, '无权修改该客户集团的合同')
      }
      const normalized = normalizeContractEditorPayload(request.body, { requireVersion: true })
      if (!store.canActorAccessCustomerGroup(actor, normalized.customerGroupId)) {
        throw new HttpError(403, '无权将合同归属到该客户集团')
      }
      const client = await store.pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await updateFolioContract(
          client,
          contractId,
          toUpdateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'pacta',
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
        const actor = requireActor(request as AuthenticatedRequest)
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
        const duplicate = await findFolioContractByFileSha256(store.pool, sha256)
        const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
        const storageKey = `${sha256}${ext}`
        saveFileBytes(storageKey, request.body)

        const file = await upsertFolioFile(store.pool, {
          fileName: name,
          mimeType: type,
          byteSize: request.body.length,
          sha256,
          storageKey,
          ownerAuthUserId: actor.authUserId,
        })

        response.status(201).json({
          file,
          duplicateContract: duplicate ? { id: duplicate.id, code: duplicate.code, title: duplicate.title } : null,
        })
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

      const file = await getFolioFileById(store.pool, fileId)
      if (!file) throw new HttpError(404, '附件不存在')
      const mimeType = file.mimeType.toLowerCase()
      if (mimeType !== 'application/pdf' && mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
        throw new HttpError(400, '当前文件类型不支持 AI 识别，请上传 PDF、PNG 或 JPEG')
      }
      const bytes = readFileBytes(file.storageKey)
      const catalog = await loadContractEditorCatalogData(store.pool)
      const ownEntityCandidates = catalog.entities
        .filter((e) => e.usage.includes('我方主体'))
        .map((e) => ({ name: e.name, taxId: e.taxId }))

      const recognition = await options.recognitionClient.recognize({
        direction,
        documentType,
        base64: Buffer.from(bytes).toString('base64'),
        fileName: file.fileName,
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
      const drafts = await listFolioContractDrafts(store.pool, actor.authUserId, { includeCompleted: true })
      response.set('Cache-Control', 'no-store').json({ drafts })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/drafts', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const body = (request.body ?? {}) as Record<string, unknown>
      const contractKind =
        body.contractKind === 'sale' ||
        body.contractKind === 'transport' ||
        body.contractKind === 'tripartite' ||
        body.contractKind === 'other'
          ? (body.contractKind as FolioContractKind)
          : 'purchase'
      const draft = await saveFolioContractDraft(store.pool, {
        id: typeof body.id === 'string' ? body.id : null,
        ownerAuthUserId: actor.authUserId,
        originApp: 'pacta',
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
      const actor = requireActor(request as AuthenticatedRequest)
      await archiveFolioContractDraft(store.pool, String(request.params.id), actor.authUserId)
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
