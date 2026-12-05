import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import type { Pool } from 'pg'
import {
  acquireFileStorageLocks,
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
  saveAndUpsertFolioFile,
  saveFolioContractDraft,
  toCreateFolioContractInput,
  toUpdateFolioContractInput,
  updateFolioContract,
  upsertFolioFile,
  type FolioContractKind,
} from '@trada/core-db/folio-master'
import type { ApiSettingsStore } from './apiSettings.js'
import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import type { ContractRecognizer } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import { syncFolioContractsToRicher } from './folioContractSync.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission } from './permissions.js'
import { isGlobalReader } from './domain.js'
import { visibleOwnerAuthUserIds } from './postgresRepositoryHelpers.js'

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

  const getRecognitionStatus = async () => {
    const isConfigured = contractRecognizer
      ? 'isConfigured' in contractRecognizer && typeof contractRecognizer.isConfigured === 'function'
        ? await (contractRecognizer as { isConfigured: () => Promise<boolean> }).isConfigured()
        : true
      : false
    const status = apiSettingsStore ? await apiSettingsStore.getStatus().catch(() => null) : null
    const available = Boolean(isConfigured)
    const visionReady = Boolean(available && contractVisionPreparer)
    return {
      available,
      visionReady,
      provider: 'qwen' as const,
      model: status?.enabled ? status.model : null,
    }
  }

  const requireContractManageAccess = (request: RicherAuthenticatedRequest) => {
    const actor = requireRicherActor(request)
    if (request.readonlyPreview) throw new HttpError(403, '只读预览模式不能写入数据')
    if (!hasRicherPermission(actor, 'contracts.manage')) {
      throw new HttpError(403, '没有 Richer 合同维护权限')
    }
    return actor
  }

  app.get('/api/contract-editor/bootstrap', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const [catalogData, recognitionStatus] = await Promise.all([
        loadContractEditorCatalogData(pool),
        getRecognitionStatus(),
      ])
      const canManage = !request.readonlyPreview && hasRicherPermission(actor, 'contracts.manage')
      response.set('Cache-Control', 'no-store').json({
        ...catalogData,
        recognition: recognitionStatus,
        permissions: {
          canCreate: canManage,
          canEdit: canManage,
          canUpload: canManage,
        },
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/hierarchy-preview', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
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
      const preview = await getContractHierarchyPreview(pool, {
        contractId,
        candidateParentId,
        contractKind,
      })
      response.set('Cache-Control', 'no-store').json({ preview })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const impact = await inspectParentOverrideImpact(pool, String(request.params.id))
      response.set('Cache-Control', 'no-store').json({ impact })
    } catch (error) {
      try {
        mapError(error)
      } catch (mapped) {
        next(mapped)
      }
    }
  })

  app.post('/api/contract-editor/contracts/:id/archive', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const contractId = String(request.params.id)
      const body = (request.body ?? {}) as { expectedVersion?: number; archiveIdleChildren?: boolean }
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await archiveFolioContract(client, contractId, {
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
          archiveIdleChildren: Boolean(body.archiveIdleChildren),
          actorAuthUserId: actor.authUserId,
          actorDisplayName: actor.displayName,
          originApp: 'richer',
        })
        await client.query('COMMIT')
        await syncFolioContractsToRicher(pool as Pool).catch(() => {})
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

  app.get('/api/contract-editor/contracts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const contract = await getFolioContract(pool, String(request.params.id))
      if (!contract) throw new HttpError(404, '合同不存在')
      response.set('Cache-Control', 'no-store').json({ contract })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/contracts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const normalized = normalizeContractEditorPayload(request.body)
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await createFolioContract(
          client,
          toCreateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'richer',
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
            originApp: 'richer',
          })
          overrideResult = {
            updatedParentId: applied.updatedParent.id,
            approvedRetroactiveExecutionIds: applied.approvedRetroactiveExecutionIds,
          }
        }
        await client.query('COMMIT')
        await syncFolioContractsToRicher(pool as Pool).catch((syncError) => {
          console.warn(
            '[richer-contract-editor-sync]',
            syncError instanceof Error ? syncError.message : String(syncError),
          )
        })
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

  app.put('/api/contract-editor/contracts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const contractId = String(request.params.id)
      const existing = await getFolioContract(pool, contractId)
      if (!existing) throw new HttpError(404, '合同不存在')
      const normalized = normalizeContractEditorPayload(request.body, { requireVersion: true })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const contract = await updateFolioContract(
          client,
          contractId,
          toUpdateFolioContractInput(normalized, {
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'richer',
          }),
        )
        await client.query('COMMIT')
        await syncFolioContractsToRicher(pool as Pool).catch((syncError) => {
          console.warn(
            '[richer-contract-editor-sync]',
            syncError instanceof Error ? syncError.message : String(syncError),
          )
        })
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
    async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireContractManageAccess(request)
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
        const duplicate = await findFolioContractByFileSha256(pool, sha256, { includeDeleted: false })
        let canSeeDuplicate = false
        if (duplicate) {
          if (isGlobalReader(actor)) {
            canSeeDuplicate = true
          } else {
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
            canSeeDuplicate = Boolean(matchRow.rowCount)
          }
        }
        const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
        const storageKey = `${sha256}${ext}`

        let file
        if (storageDir) {
          const mirrorDirs = folioStorageDir && folioStorageDir !== storageDir ? [folioStorageDir] : []
          file = await saveAndUpsertFolioFile(pool, {
            bytes: request.body,
            storageDir,
            mirrorStorageDirs: mirrorDirs,
            fileName: name,
            mimeType: type,
            byteSize: request.body.length,
            sha256,
            storageKey,
            ownerAuthUserId: actor.authUserId,
          })
        } else {
          const client = await pool.connect()
          try {
            await client.query('BEGIN')
            await acquireFileStorageLocks(client, storageKey, sha256)
            await client.query(
              `DELETE FROM folio.file_cleanup_jobs WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
              [storageKey, path.basename(storageKey), sha256],
            )
            saveFileBytes(storageKey, request.body)
            file = await upsertFolioFile(client, {
              fileName: name,
              mimeType: type,
              byteSize: request.body.length,
              sha256,
              storageKey,
              ownerAuthUserId: actor.authUserId,
            })
            await client.query('COMMIT')
          } catch (err) {
            await client.query('ROLLBACK').catch(() => {})
            throw err
          } finally {
            client.release()
          }
        }

        response.status(201).json({
          file,
          duplicateContract:
            duplicate && canSeeDuplicate
              ? { id: duplicate.id, code: duplicate.code, title: duplicate.title, status: duplicate.status }
              : null,
          ...(duplicate && !canSeeDuplicate ? { duplicateProtected: true } : {}),
        })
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

  app.post('/api/contract-editor/recognize', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireContractManageAccess(request)
      const isConfigured = contractRecognizer
        ? 'isConfigured' in contractRecognizer && typeof contractRecognizer.isConfigured === 'function'
          ? await (contractRecognizer as { isConfigured: () => Promise<boolean> }).isConfigured()
          : true
        : false
      if (!contractRecognizer || !isConfigured) {
        response.status(503).json({ message: '千问合同识别服务尚未配置，可直接手动填写合同信息' })
        return
      }
      if (!contractVisionPreparer) {
        response.status(503).json({ message: '合同视觉输入尚未配置，可直接手动填写合同信息' })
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

      const file = await getFolioFileById(pool, fileId)
      if (!file) throw new HttpError(404, '附件不存在')
      const mimeType = file.mimeType.toLowerCase()
      if (mimeType !== 'application/pdf' && mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
        throw new HttpError(400, '当前文件类型不支持 AI 识别，请上传 PDF、PNG 或 JPEG')
      }
      const bytes = readFileBytes(file.storageKey)
      const catalog = await loadContractEditorCatalogData(pool)
      const ownEntityCandidates = catalog.entities
        .filter((e) => e.usage.includes('我方主体'))
        .map((e) => ({ name: e.name, taxId: e.taxId }))

      const visual = await contractVisionPreparer.prepare({
        data: Buffer.from(bytes),
        mimeType,
        fileName: file.fileName,
      })
      const rawRecognition = await contractRecognizer.recognize({
        direction,
        documentType,
        documentImages: visual.images,
        ownEntityCandidates,
      })
      const recognition = {
        ...rawRecognition,
        input: {
          method: 'qwen_vision' as const,
          pagesProcessed: visual.pagesProcessed,
          pagesTotal: visual.pagesTotal,
        },
      }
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

  app.get('/api/contract-editor/drafts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const drafts = await listFolioContractDrafts(pool, actor.authUserId, { includeCompleted: true })
      response.set('Cache-Control', 'no-store').json({ drafts })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contract-editor/drafts', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      const body = (request.body ?? {}) as Record<string, unknown>
      const contractKind =
        body.contractKind === 'sale' ||
        body.contractKind === 'transport' ||
        body.contractKind === 'tripartite' ||
        body.contractKind === 'other'
          ? (body.contractKind as FolioContractKind)
          : 'purchase'
      const draft = await saveFolioContractDraft(pool, {
        id: typeof body.id === 'string' ? body.id : null,
        ownerAuthUserId: actor.authUserId,
        originApp: 'richer',
        title: typeof body.title === 'string' ? body.title : '',
        contractKind,
        payload:
          body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : {},
      })
      response.json({ draft })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contract-editor/drafts/:id', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireContractManageAccess(request)
      await archiveFolioContractDraft(pool, String(request.params.id), actor.authUserId)
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
