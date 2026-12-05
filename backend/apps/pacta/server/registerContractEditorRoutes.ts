import { createHash } from 'node:crypto'
import path from 'node:path'
import express from 'express'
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
  type ContractRecognitionClient,
  type FolioContractKind,
} from '@trada/core-db/folio-master'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import { createPactaFileStorage, type PactaFileStorage } from './fileStorage.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import { hasPactaPermission } from './permissions.js'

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

export interface RegisterPactaContractEditorOptions {
  storageDir?: string
  folioStorageDir?: string
  fileStorage?: PactaFileStorage
  recognitionClient?: ContractRecognitionClient
}

export function registerPactaContractEditorRoutes(
  app: express.Express,
  store: PactaStore,
  options: RegisterPactaContractEditorOptions = {},
) {
  const fileStorage =
    options.fileStorage ??
    createPactaFileStorage({
      storageDir: options.storageDir,
      folioStorageDir: options.folioStorageDir,
    })
  const saveFileBytes = (storageKey: string, data: Buffer) => fileStorage.saveFileBytes(storageKey, data)
  const readFileBytes = (storageKey: string): Uint8Array => fileStorage.readFileBytes(storageKey, '合同附件文件不存在')

  /** Strictly strip all price/tax/currency/amount fields from parent contract in Pacta hierarchy preview. */
  const sanitizeParentContractForPacta = (
    parent: Awaited<ReturnType<typeof getContractHierarchyPreview>>['parentContract'],
  ) => {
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

  app.get('/api/contract-editor/bootstrap', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const [catalogData, recognitionStatus] = await Promise.all([
        loadContractEditorCatalogData(store.pool),
        options.recognitionClient
          ? options.recognitionClient.getStatus()
          : Promise.resolve({ available: false, visionReady: false, provider: 'qwen' as const, model: null }),
      ])
      // Filter parentContracts by actor customer-group scope
      const scopedParentContracts = catalogData.parentContracts.length
        ? (
            await Promise.all(
              catalogData.parentContracts.map(async (p) => {
                const full = await getFolioContract(store.pool, p.id)
                if (!full) return null
                return store.canActorAccessCustomerGroup(actor, full.customerGroupId) ? p : null
              }),
            )
          ).filter((p): p is NonNullable<typeof p> => p !== null)
        : []
      response.set('Cache-Control', 'no-store').json({
        ...catalogData,
        parentContracts: scopedParentContracts,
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

  app.get('/api/contract-editor/contracts/:id/hierarchy-preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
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

      if (contractId) {
        const self = await getFolioContract(store.pool, contractId)
        if (!self) throw new HttpError(404, '合同不存在')
        if (!store.canActorAccessCustomerGroup(actor, self.customerGroupId)) {
          throw new HttpError(403, '无权访问该客户集团的合同')
        }
      }
      if (candidateParentId) {
        const candidate = await getFolioContract(store.pool, candidateParentId)
        if (!candidate) throw new HttpError(404, '目标前序父合同不存在')
        if (!store.canActorAccessCustomerGroup(actor, candidate.customerGroupId)) {
          throw new HttpError(403, '无权挂载该客户集团的前序父合同')
        }
      }

      const preview = await getContractHierarchyPreview(store.pool, {
        contractId,
        candidateParentId,
        contractKind,
      })

      // Verify every ancestor is within actor's customer-group scope
      for (const anc of preview.ancestors) {
        const ancFull = await getFolioContract(store.pool, anc.id)
        if (ancFull && !store.canActorAccessCustomerGroup(actor, ancFull.customerGroupId)) {
          throw new HttpError(403, '无权访问该父合同层级链路')
        }
      }

      response.set('Cache-Control', 'no-store').json({
        preview: {
          ...preview,
          parentContract: sanitizeParentContractForPacta(preview.parentContract),
        },
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contract-editor/contracts/:id/override-impact', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const parentId = String(request.params.id)
      const parent = await getFolioContract(store.pool, parentId)
      if (!parent) throw new HttpError(404, '合同不存在')
      if (!store.canActorAccessCustomerGroup(actor, parent.customerGroupId)) {
        throw new HttpError(403, '无权查看该客户集团的修订影响')
      }
      const impact = await inspectParentOverrideImpact(store.pool, parentId)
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
      const actor = requireActor(request as AuthenticatedRequest)
      const contractId = String(request.params.id)
      const existing = await getFolioContract(store.pool, contractId)
      if (!existing) throw new HttpError(404, '合同不存在')
      if (!store.canActorAccessCustomerGroup(actor, existing.customerGroupId)) {
        throw new HttpError(403, '无权归档该客户集团的合同')
      }
      const body = (request.body ?? {}) as { expectedVersion?: number; archiveIdleChildren?: boolean }
      const client = await store.pool.connect()
      try {
        await client.query('BEGIN')
        const result = await archiveFolioContract(client, contractId, {
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
          archiveIdleChildren: Boolean(body.archiveIdleChildren),
          actorAuthUserId: actor.authUserId,
          actorDisplayName: actor.displayName,
          originApp: 'pacta',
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
      if (normalized.parentContractId) {
        const targetParent = await getFolioContract(store.pool, normalized.parentContractId)
        if (!targetParent) throw new HttpError(404, '目标前序父合同不存在')
        if (!store.canActorAccessCustomerGroup(actor, targetParent.customerGroupId)) {
          throw new HttpError(403, '无权挂载或修订该客户集团的前序父合同')
        }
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
        let overrideResult: { updatedParentId: string; approvedRetroactiveExecutionIds: string[] } | null = null
        if (contract.documentNature === 'addendum' && contract.addendumMode === 'override' && contract.parentContractId) {
          const applied = await applyOverrideAddendumToParent(client, contract, {
            recalculateExecutionIds: normalized.recalculateInTransitExecutionIds,
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'pacta',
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
      if (normalized.parentContractId) {
        const targetParent = await getFolioContract(store.pool, normalized.parentContractId)
        if (!targetParent) throw new HttpError(404, '目标前序父合同不存在')
        if (!store.canActorAccessCustomerGroup(actor, targetParent.customerGroupId)) {
          throw new HttpError(403, '无权挂载或修订该客户集团的前序父合同')
        }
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
        let overrideResult: { updatedParentId: string; approvedRetroactiveExecutionIds: string[] } | null = null
        if (contract.documentNature === 'addendum' && contract.addendumMode === 'override' && contract.parentContractId) {
          const applied = await applyOverrideAddendumToParent(client, contract, {
            recalculateExecutionIds: normalized.recalculateInTransitExecutionIds,
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            originApp: 'pacta',
          })
          overrideResult = {
            updatedParentId: applied.updatedParent.id,
            approvedRetroactiveExecutionIds: applied.approvedRetroactiveExecutionIds,
          }
        }
        const activeChildCountRes = await client
          .query<{ cnt: string | number }>(
            `SELECT count(*) AS cnt FROM folio.contracts WHERE parent_contract_id = $1 AND status = 'active'`,
            [contractId],
          )
          .catch(() => ({ rows: [{ cnt: 0 }] }))
        const activeChildrenCount = Number(activeChildCountRes.rows[0]?.cnt ?? 0)
        const parentChangeNotice =
          activeChildrenCount > 0
            ? `检测到名下有 ${activeChildrenCount} 份活跃子单，子单历史生效快照未自动变更；如需同步调整未锁账子单，请前往对应子单发起修订。`
            : null
        await client.query('COMMIT')
        response.json({
          contract,
          ...(overrideResult ? { overrideResult } : {}),
          ...(parentChangeNotice ? { parentChangeNotice } : {}),
        })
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
        const duplicate = await findFolioContractByFileSha256(store.pool, sha256, { includeDeleted: false })
        const canSeeDuplicate =
          Boolean(duplicate) &&
          hasPactaPermission(actor, 'pacta.contracts.read') &&
          store.canActorAccessCustomerGroup(actor, duplicate!.customerGroupId)
        const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
        const storageKey = `${sha256}${ext}`

        let file
        if (options.storageDir) {
          const mirrorDirs = options.folioStorageDir ? [options.folioStorageDir] : []
          file = await saveAndUpsertFolioFile(store.pool, {
            bytes: request.body,
            storageDir: options.storageDir,
            mirrorStorageDirs: mirrorDirs,
            fileName: name,
            mimeType: type,
            byteSize: request.body.length,
            sha256,
            storageKey,
            ownerAuthUserId: actor.authUserId,
          })
        } else {
          const client = await store.pool.connect()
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
