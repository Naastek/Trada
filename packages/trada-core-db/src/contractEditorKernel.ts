import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { acquireFileStorageLocks, saveAndUpsertFolioFile } from './contractDeletion.js'
import {
  ContractEditorValidationError,
  loadContractEditorCatalogData,
  matchRecognizedContractEntities,
  normalizeContractEditorPayload,
  toCreateFolioContractInput,
  toUpdateFolioContractInput,
  type ContractEditorCatalogData,
  type ContractEditorParentOption,
  type ContractRecognitionClient,
  type ContractRecognitionPayload,
  type ContractRecognitionStatus,
  type NormalizedContractEditorPayload,
} from './contractEditor.js'
import {
  archiveFolioContract,
  archiveFolioContractDraft,
  completeFolioContractDraft,
  createFolioContract,
  findFolioContractByFileSha256,
  FolioContractError,
  getContractHierarchyPreview,
  getFolioContract,
  listFolioContractDrafts,
  saveFolioContractDraft,
  updateFolioContract,
  upsertFolioFile,
  type FolioContract,
  type FolioContractArchiveResult,
  type FolioContractDraft,
  type FolioContractHierarchyPreview,
  type FolioContractKind,
  type FolioFileRecord,
} from './contracts.js'
import { applyOverrideAddendumToParent, inspectParentOverrideImpact, type ParentOverrideImpactReport } from './overrideAddendum.js'
import type { Queryable } from './sequences.js'

export const MAX_CONTRACT_FILE_BYTES = 10 * 1024 * 1024
export const ALLOWED_CONTRACT_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'] as const)
export type AllowedContractMimeType = 'application/pdf' | 'image/jpeg' | 'image/png'

export interface ContractEditorPoolClient extends Queryable {
  release(): void
}

export interface ContractEditorPool extends Queryable {
  connect(): Promise<ContractEditorPoolClient>
}

export interface ContractEditorActor {
  authUserId: string
  displayName: string
}

export interface ContractEditorPermissions {
  canCreate: boolean
  canEdit: boolean
  canUpload: boolean
}

export type CreateContractEditorHttpError = (status: number, message: string) => Error

export interface ValidatedContractAttachment {
  fileName: string
  mimeType: AllowedContractMimeType
  bytes: Buffer
  byteSize: number
  sha256: string
  storageKey: string
}

export interface ContractFileStorageHelper {
  saveFileBytes: (storageKey: string, data: Buffer) => void
  readFileBytes: (storageKey: string, notFoundMessage?: string) => Uint8Array
  persistUploadedFile: (
    pool: ContractEditorPool,
    input: {
      bytes: Buffer
      fileName: string
      mimeType: string
      byteSize: number
      sha256: string
      storageKey: string
      ownerAuthUserId: string
    },
  ) => Promise<FolioFileRecord>
}

export interface ContractEditorOverrideResult {
  updatedParentId: string
  approvedRetroactiveExecutionIds: string[]
}

export interface ContractEditorDuplicateSummary {
  id: string
  code: string
  title: string
  status: string
}

export type ContractEditorDuplicateVisibility = 'visible' | 'protected' | 'hidden'

export type ContractEditorRecognizeResult =
  | { status: 503; body: { message: string } }
  | {
      status: 200
      body: {
        recognition: ContractRecognitionPayload & {
          direction: 'purchase' | 'sale'
          documentType: 'contract' | 'addendum' | 'quotation' | 'order'
        }
        matches: {
          ownEntityId: string | null
          counterpartyEntityId: string | null
          customerGroupId: string | null
        }
      }
    }

const DEFAULT_RECOGNITION_STATUS: ContractRecognitionStatus = {
  available: false,
  visionReady: false,
  provider: 'qwen',
  model: null,
}

const VALID_DRAFT_CONTRACT_KINDS = new Set<FolioContractKind>(['purchase', 'sale', 'transport', 'tripartite', 'other'])

export function isAllowedContractMimeType(mimeType: string): mimeType is AllowedContractMimeType {
  return (ALLOWED_CONTRACT_MIME_TYPES as ReadonlySet<string>).has(mimeType)
}

/**
 * Maps domain/validation errors from contract editor operations into the host
 * application's HTTP error type without altering already-classified HTTP errors.
 */
export function mapContractEditorError(
  error: unknown,
  createError: CreateContractEditorHttpError,
  isPassthroughError?: (error: unknown) => boolean,
): never {
  if (isPassthroughError?.(error)) throw error
  if (error instanceof ContractEditorValidationError) throw createError(error.status, error.message)
  if (error instanceof FolioContractError) throw createError(error.status, error.message)
  const msg = error instanceof Error ? error.message : '操作失败'
  if (msg.includes('不存在')) throw createError(404, msg)
  if (msg.includes('已被其他人修改')) throw createError(409, msg)
  if (msg.includes('不能') || msg.includes('必填') || msg.includes('无效')) throw createError(400, msg)
  throw error
}

export function validateContractAttachmentUpload(
  input: {
    encodedFileName?: string | null
    contentType?: string | null
    body: unknown
  },
  createError: CreateContractEditorHttpError,
): ValidatedContractAttachment {
  if (!input.encodedFileName) {
    throw createError(400, '缺少 x-file-name')
  }
  let fileName = ''
  try {
    fileName = decodeURIComponent(input.encodedFileName).trim()
  } catch {
    throw createError(400, 'x-file-name 无效')
  }
  if (!fileName || fileName.length > 255 || /[\\/\0]/.test(fileName)) {
    throw createError(400, '附件名称无效')
  }
  const mimeType = (input.contentType ?? '').split(';')[0].trim().toLowerCase()
  if (!isAllowedContractMimeType(mimeType)) {
    throw createError(400, '只支持 PDF、PNG 或 JPEG 合同附件')
  }
  if (!Buffer.isBuffer(input.body) || input.body.length === 0 || input.body.length > MAX_CONTRACT_FILE_BYTES) {
    throw createError(400, '附件大小无效（须不超过 10 MB）')
  }
  const sha256 = createHash('sha256').update(input.body).digest('hex')
  const ext = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
  return {
    fileName,
    mimeType,
    bytes: input.body,
    byteSize: input.body.length,
    sha256,
    storageKey: `${sha256}${ext}`,
  }
}

export function buildContractAttachmentContentDisposition(fileName: string, inline: boolean): string {
  return `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

/**
 * Dual-write / fallback file storage helper shared by contract editor hosts
 * that persist bytes to local + optional Folio mirror directories (or in-memory
 * during isolated tests) and upsert `folio.files` with advisory storage locks.
 */
export function createContractFileStorageHelper(options: {
  storageDir?: string
  folioStorageDir?: string
  fileStorageOverride?: {
    saveFileBytes: (storageKey: string, data: Buffer) => void
    readFileBytes: (storageKey: string, notFoundMessage?: string) => Uint8Array
  }
  createNotFoundError?: (message: string) => Error
} = {}): ContractFileStorageHelper {
  const storageDir = options.storageDir ? path.resolve(options.storageDir) : null
  const folioStorageDir = options.folioStorageDir ? path.resolve(options.folioStorageDir) : null
  const createNotFoundError =
    options.createNotFoundError ?? ((message) => new FolioContractError('FILE_NOT_FOUND', message, 404))
  const memoryFiles = new Map<string, Uint8Array>()

  const defaultSaveFileBytes = (storageKey: string, data: Buffer) => {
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

  const defaultReadFileBytes = (storageKey: string, notFoundMessage = '附件文件不存在'): Uint8Array => {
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
    throw createNotFoundError(notFoundMessage)
  }

  const saveFileBytes = options.fileStorageOverride?.saveFileBytes ?? defaultSaveFileBytes
  const readFileBytes = options.fileStorageOverride?.readFileBytes ?? defaultReadFileBytes

  const persistUploadedFile: ContractFileStorageHelper['persistUploadedFile'] = async (pool, input) => {
    if (options.storageDir) {
      const mirrorStorageDirs = options.folioStorageDir ? [options.folioStorageDir] : []
      return saveAndUpsertFolioFile(pool, {
        bytes: input.bytes,
        storageDir: options.storageDir,
        mirrorStorageDirs,
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        ownerAuthUserId: input.ownerAuthUserId,
      })
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await acquireFileStorageLocks(client, input.storageKey, input.sha256)
      await client.query(
        `DELETE FROM folio.file_cleanup_jobs WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
        [input.storageKey, path.basename(input.storageKey), input.sha256],
      )
      saveFileBytes(input.storageKey, input.bytes)
      const file = await upsertFolioFile(client, {
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        ownerAuthUserId: input.ownerAuthUserId,
      })
      await client.query('COMMIT')
      return file
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  return { saveFileBytes, readFileBytes, persistUploadedFile }
}

export interface CreateContractEditorKernelOptions {
  pool: ContractEditorPool
  originApp: string
  recognitionClient?: ContractRecognitionClient
  createError: CreateContractEditorHttpError
  isPassthroughError?: (error: unknown) => boolean
}

export function createContractEditorKernel(options: CreateContractEditorKernelOptions) {
  const { pool, originApp, recognitionClient, createError, isPassthroughError } = options

  const mapError = (error: unknown): never => mapContractEditorError(error, createError, isPassthroughError)

  const withTransaction = async <T>(fn: (client: ContractEditorPoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      return mapError(error)
    } finally {
      client.release()
    }
  }

  return {
    mapError,

    async getBootstrap(input: {
      permissions: ContractEditorPermissions
      filterParentContracts?: (parents: ContractEditorParentOption[]) => Promise<ContractEditorParentOption[]> | ContractEditorParentOption[]
    }): Promise<
      ContractEditorCatalogData & {
        recognition: ContractRecognitionStatus
        permissions: ContractEditorPermissions
      }
    > {
      const [catalogData, recognitionStatus] = await Promise.all([
        loadContractEditorCatalogData(pool),
        recognitionClient ? recognitionClient.getStatus() : Promise.resolve(DEFAULT_RECOGNITION_STATUS),
      ])
      const parentContracts = input.filterParentContracts
        ? await input.filterParentContracts(catalogData.parentContracts)
        : catalogData.parentContracts
      return {
        ...catalogData,
        parentContracts,
        recognition: recognitionStatus,
        permissions: input.permissions,
      }
    },

    async getHierarchyPreview<T = FolioContractHierarchyPreview>(input: {
      rawId: string
      candidateParentId?: unknown
      contractKind?: unknown
      beforeLoad?: (parsed: {
        contractId: string | null
        candidateParentId: string | null
        contractKind: FolioContractKind | undefined
      }) => Promise<void>
      afterLoad?: (preview: FolioContractHierarchyPreview) => Promise<void>
      transformPreview?: (preview: FolioContractHierarchyPreview) => T
    }): Promise<{ preview: T }> {
      const contractId = input.rawId === 'new' ? null : input.rawId
      const candidateParentId =
        typeof input.candidateParentId === 'string' && input.candidateParentId.trim()
          ? input.candidateParentId.trim()
          : null
      const contractKind =
        typeof input.contractKind === 'string' && input.contractKind.trim()
          ? (input.contractKind.trim() as FolioContractKind)
          : undefined

      if (input.beforeLoad) {
        await input.beforeLoad({ contractId, candidateParentId, contractKind })
      }

      const preview = await getContractHierarchyPreview(pool, {
        contractId,
        candidateParentId,
        contractKind,
      })

      if (input.afterLoad) {
        await input.afterLoad(preview)
      }

      return {
        preview: input.transformPreview ? input.transformPreview(preview) : (preview as unknown as T),
      }
    },

    async getOverrideImpact(input: {
      contractId: string
      authorize?: () => Promise<void>
    }): Promise<{ impact: ParentOverrideImpactReport }> {
      try {
        if (input.authorize) await input.authorize()
        const impact = await inspectParentOverrideImpact(pool, input.contractId)
        return { impact }
      } catch (error) {
        return mapError(error)
      }
    },

    async archiveContract(input: {
      contractId: string
      body: unknown
      actor: ContractEditorActor
      authorize?: () => Promise<void>
    }): Promise<FolioContractArchiveResult> {
      try {
        if (input.authorize) await input.authorize()
        const body = (input.body ?? {}) as { expectedVersion?: unknown; archiveIdleChildren?: unknown }
        return await withTransaction((client) =>
          archiveFolioContract(client, input.contractId, {
            expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
            archiveIdleChildren: Boolean(body.archiveIdleChildren),
            actorAuthUserId: input.actor.authUserId,
            actorDisplayName: input.actor.displayName,
            originApp,
          }),
        )
      } catch (error) {
        return mapError(error)
      }
    },

    async getContract(input: {
      contractId: string
      includeDeleted?: boolean
      authorize?: (contract: FolioContract) => Promise<void> | void
    }): Promise<{ contract: FolioContract }> {
      const contract = await getFolioContract(
        pool,
        input.contractId,
        input.includeDeleted ? { includeDeleted: true } : undefined,
      )
      if (!contract) throw createError(404, '合同不存在')
      if (input.authorize) await input.authorize(contract)
      return { contract }
    },

    async createContract(input: {
      body: unknown
      actor: ContractEditorActor
      authorizeNormalized?: (normalized: NormalizedContractEditorPayload) => Promise<void>
    }): Promise<{ contract: FolioContract; overrideResult?: ContractEditorOverrideResult }> {
      try {
        const normalized = normalizeContractEditorPayload(input.body)
        if (input.authorizeNormalized) await input.authorizeNormalized(normalized)
        return await withTransaction(async (client) => {
          const contract = await createFolioContract(
            client,
            toCreateFolioContractInput(normalized, {
              actorAuthUserId: input.actor.authUserId,
              actorDisplayName: input.actor.displayName,
              originApp,
            }),
          )
          if (normalized.draftId) {
            await completeFolioContractDraft(client, normalized.draftId, input.actor.authUserId, contract.id)
          }
          let overrideResult: ContractEditorOverrideResult | null = null
          if (contract.documentNature === 'addendum' && contract.addendumMode === 'override' && contract.parentContractId) {
            const applied = await applyOverrideAddendumToParent(client, contract, {
              recalculateExecutionIds: normalized.recalculateInTransitExecutionIds,
              actorAuthUserId: input.actor.authUserId,
              actorDisplayName: input.actor.displayName,
              originApp,
            })
            overrideResult = {
              updatedParentId: applied.updatedParent.id,
              approvedRetroactiveExecutionIds: applied.approvedRetroactiveExecutionIds,
            }
          }
          return { contract, ...(overrideResult ? { overrideResult } : {}) }
        })
      } catch (error) {
        return mapError(error)
      }
    },

    async updateContract(input: {
      contractId: string
      body: unknown
      actor: ContractEditorActor
      authorizeExisting?: () => Promise<void>
      authorizeNormalized?: (normalized: NormalizedContractEditorPayload) => Promise<void>
      applyOverrideAddendum?: boolean
      includeParentChangeNotice?: boolean
    }): Promise<{
      contract: FolioContract
      overrideResult?: ContractEditorOverrideResult
      parentChangeNotice?: string
    }> {
      try {
        if (input.authorizeExisting) await input.authorizeExisting()
        const normalized = normalizeContractEditorPayload(input.body, { requireVersion: true })
        if (input.authorizeNormalized) await input.authorizeNormalized(normalized)
        return await withTransaction(async (client) => {
          const contract = await updateFolioContract(
            client,
            input.contractId,
            toUpdateFolioContractInput(normalized, {
              actorAuthUserId: input.actor.authUserId,
              actorDisplayName: input.actor.displayName,
              originApp,
            }),
          )
          let overrideResult: ContractEditorOverrideResult | null = null
          if (
            input.applyOverrideAddendum &&
            contract.documentNature === 'addendum' &&
            contract.addendumMode === 'override' &&
            contract.parentContractId
          ) {
            const applied = await applyOverrideAddendumToParent(client, contract, {
              recalculateExecutionIds: normalized.recalculateInTransitExecutionIds,
              actorAuthUserId: input.actor.authUserId,
              actorDisplayName: input.actor.displayName,
              originApp,
            })
            overrideResult = {
              updatedParentId: applied.updatedParent.id,
              approvedRetroactiveExecutionIds: applied.approvedRetroactiveExecutionIds,
            }
          }
          let parentChangeNotice: string | null = null
          if (input.includeParentChangeNotice) {
            const activeChildCountRes = await client
              .query<{ cnt: string | number }>(
                `SELECT count(*) AS cnt FROM folio.contracts WHERE parent_contract_id = $1 AND status = 'active'`,
                [input.contractId],
              )
              .catch(() => ({ rows: [{ cnt: 0 }] }))
            const activeChildrenCount = Number(activeChildCountRes.rows[0]?.cnt ?? 0)
            if (activeChildrenCount > 0) {
              parentChangeNotice = `检测到名下有 ${activeChildrenCount} 份活跃子单，子单历史生效快照未自动变更；如需同步调整未锁账子单，请前往对应子单发起修订。`
            }
          }
          return {
            contract,
            ...(overrideResult ? { overrideResult } : {}),
            ...(parentChangeNotice ? { parentChangeNotice } : {}),
          }
        })
      } catch (error) {
        return mapError(error)
      }
    },

    async uploadAttachment<TFile = FolioFileRecord>(input: {
      encodedFileName?: string | null
      contentType?: string | null
      body: unknown
      checkDuplicate?: boolean
      includeDeletedDuplicates?: boolean
      resolveDuplicateVisibility?: (duplicate: FolioContract) => Promise<ContractEditorDuplicateVisibility> | ContractEditorDuplicateVisibility
      persistFile: (validated: ValidatedContractAttachment) => Promise<TFile>
    }): Promise<{
      file: TFile
      duplicateContract: ContractEditorDuplicateSummary | null
      duplicateProtected?: true
    }> {
      const validated = validateContractAttachmentUpload(
        {
          encodedFileName: input.encodedFileName,
          contentType: input.contentType,
          body: input.body,
        },
        createError,
      )
      const duplicate =
        input.checkDuplicate === false
          ? null
          : await findFolioContractByFileSha256(pool, validated.sha256, {
              includeDeleted: Boolean(input.includeDeletedDuplicates),
            })
      const visibility: ContractEditorDuplicateVisibility = duplicate
        ? input.resolveDuplicateVisibility
          ? await input.resolveDuplicateVisibility(duplicate)
          : 'visible'
        : 'hidden'
      const file = await input.persistFile(validated)
      return {
        file,
        duplicateContract:
          duplicate && visibility === 'visible'
            ? { id: duplicate.id, code: duplicate.code, title: duplicate.title, status: duplicate.status }
            : null,
        ...(duplicate && visibility === 'protected' ? { duplicateProtected: true as const } : {}),
      }
    },

    async recognizeContract(input: {
      body: unknown
      loadFile: (fileId: string) => Promise<{ data: Uint8Array | Buffer; name: string; mimeType: string }>
    }): Promise<ContractEditorRecognizeResult> {
      try {
        if (!recognitionClient) {
          return {
            status: 503,
            body: { message: '千问合同识别服务尚未配置，可直接手动填写合同信息' },
          }
        }
        const body = (input.body ?? {}) as Record<string, unknown>
        const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : ''
        if (!fileId) throw createError(400, '请先上传合同附件')
        const direction = body.direction === 'sale' ? 'sale' : 'purchase'
        const documentType =
          body.documentType === 'addendum' || body.documentType === 'quotation' || body.documentType === 'order'
            ? body.documentType
            : 'contract'

        const loaded = await input.loadFile(fileId)
        const mimeType = loaded.mimeType.toLowerCase()
        if (!isAllowedContractMimeType(mimeType)) {
          throw createError(400, '当前文件类型不支持 AI 识别，请上传 PDF、PNG 或 JPEG')
        }

        const catalog = await loadContractEditorCatalogData(pool)
        const ownEntityCandidates = catalog.entities
          .filter((e) => e.usage.includes('我方主体'))
          .map((e) => ({ name: e.name, taxId: e.taxId }))

        const recognition = await recognitionClient.recognize({
          direction,
          documentType,
          base64: Buffer.from(loaded.data).toString('base64'),
          fileName: loaded.name,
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
        return {
          status: 200,
          body: {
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
          },
        }
      } catch (error) {
        return mapError(error)
      }
    },

    async listDrafts(ownerAuthUserId: string): Promise<{ drafts: FolioContractDraft[] }> {
      const drafts = await listFolioContractDrafts(pool, ownerAuthUserId, { includeCompleted: true })
      return { drafts }
    },

    async saveDraft(input: {
      body: unknown
      ownerAuthUserId: string
    }): Promise<{ draft: FolioContractDraft }> {
      const body = (input.body ?? {}) as Record<string, unknown>
      const contractKind: FolioContractKind =
        typeof body.contractKind === 'string' && VALID_DRAFT_CONTRACT_KINDS.has(body.contractKind as FolioContractKind)
          ? (body.contractKind as FolioContractKind)
          : 'purchase'
      const draft = await saveFolioContractDraft(pool, {
        id: typeof body.id === 'string' ? body.id : null,
        ownerAuthUserId: input.ownerAuthUserId,
        originApp,
        title: typeof body.title === 'string' ? body.title : '',
        contractKind,
        payload:
          body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : {},
      })
      return { draft }
    },

    async deleteDraft(input: { draftId: string; ownerAuthUserId: string }): Promise<void> {
      await archiveFolioContractDraft(pool, input.draftId, input.ownerAuthUserId)
    },
  }
}
