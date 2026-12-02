import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Pool, QueryResultRow } from 'pg'
import { matchContractByRef } from './contractRef.js'
import {
  getFolioContract,
  upsertFolioFile,
  type FolioContract,
  type FolioFileRecord,
  type UpsertFolioFileInput,
} from './contracts.js'
import { acquireAdvisoryXactLock, type Queryable } from './sequences.js'

export type ContractReferenceBlockerCategory =
  | 'child_contracts'
  | 'pacta_allocations'
  | 'pacta_pending_unique_ref'
  | 'deal_grouped'
  | 'contract_links'
  | 'executions'
  | 'settlements'
  | 'other_costs'
  | 'legal_events_or_amounts'
  | 'revisions_or_price_history'

export interface ContractReferenceItem {
  code?: string
  title?: string
  status?: string
  customerGroupId?: string | null
  ownerAuthUserId?: string | null
}

export interface RawContractReferenceBlocker {
  category: ContractReferenceBlockerCategory
  label: string
  count: number
  summary: string
  references: ContractReferenceItem[]
}

export interface RedactedContractReferenceBlocker {
  category: ContractReferenceBlockerCategory
  label: string
  count: number
  summary: string
  references: Array<{
    code?: string
    title?: string
    status?: string
  }>
  redactedCount: number
}

export interface ContractReferenceInspection {
  deletable: boolean
  blockers: RawContractReferenceBlocker[]
}

export interface DownstreamViewerScope {
  isPlatformAdmin: boolean
  pacta: {
    allowed: boolean
    canReadFulfillment: boolean
    allCustomerGroups: boolean
    customerGroupIds: string[]
  }
  richer: {
    allowed: boolean
    globalScope: boolean
    visibleOwnerAuthUserIds: string[]
  }
}

export type SoftDeleteFolioContractResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'version_conflict' }
  | { outcome: 'blocked'; blockers: RawContractReferenceBlocker[] }
  | {
      outcome: 'already_deleted'
      contract: FolioContract
      deletedAt: string
      purgeAt: string
    }
  | {
      outcome: 'deleted'
      contract: FolioContract
      deletedAt: string
      purgeAt: string
    }

export type RestoreFolioContractResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'already_restored'; contract: FolioContract }
  | { outcome: 'restored'; contract: FolioContract }

export interface SaveAndUpsertFolioFileInput extends UpsertFolioFileInput {
  bytes: Buffer
  storageDir: string
  mirrorStorageDirs?: string[]
}

export interface FileCleanupConsumeResult {
  processed: number
  deletedFiles: number
  cancelledJobs: number
  failed: number
}

export interface PurgeExpiredContractsResult {
  scanned: number
  purged: number
  skippedBlocked: number
  skippedChanged: number
  enqueuedFiles: number
}

function isPoolLike(client: Queryable): client is Pool {
  return typeof (client as Pool).connect === 'function'
}

async function withOptionalTransaction<T>(
  poolOrClient: Queryable,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  if (!isPoolLike(poolOrClient)) {
    return fn(poolOrClient)
  }
  const client = await poolOrClient.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

async function hasTable(client: Queryable, schema: string, tableName: string): Promise<boolean> {
  try {
    const res = await client.query<QueryResultRow & { exists: boolean }>(
      `SELECT to_regclass($1) IS NOT NULL AS exists`,
      [`${schema}.${tableName}`],
    )
    return Boolean(res.rows[0]?.exists)
  } catch {
    return client
      .query(`SELECT 1 FROM ${schema}.${tableName} LIMIT 0`)
      .then(() => true)
      .catch(() => false)
  }
}

function resolveSafeFilePath(storageDir: string, relativeKey: string): string | null {
  const trimmed = relativeKey.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  const root = path.resolve(storageDir)
  const target = path.resolve(root, trimmed)
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    return null
  }
  return target
}

function writeFileAtomic(storageDir: string, storageKey: string, bytes: Buffer): void {
  const targetPath = resolveSafeFilePath(storageDir, storageKey)
  if (!targetPath) {
    throw new Error(`Invalid storage key path: ${storageKey}`)
  }
  const dir = path.dirname(targetPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.tmp-${randomUUID()}`)
  writeFileSync(tmpPath, bytes)
  renameSync(tmpPath, targetPath)
}

function safeUnlinkFile(storageDir: string, storageKey: string): boolean {
  const targetPath = resolveSafeFilePath(storageDir, storageKey)
  if (!targetPath) return false
  try {
    unlinkSync(targetPath)
    return true
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return false
    throw error
  }
}

/**
 * Acquires deterministic, lexicographically ordered transaction-scoped advisory locks
 * covering a file's SHA-256, basename, and full storage key. Prevents upload/cleanup races.
 */
export async function acquireFileStorageLocks(
  client: Queryable,
  storageKey: string,
  sha256?: string | null,
): Promise<void> {
  const keys = new Set<string>()
  const normalizedSha = sha256?.trim()
  if (normalizedSha) {
    keys.add(`folio:file-sha256:${normalizedSha}`)
  }
  const trimmedKey = storageKey.trim()
  if (trimmedKey) {
    const baseName = path.basename(trimmedKey)
    if (baseName) {
      keys.add(`folio:file-base:${baseName}`)
    }
    if (trimmedKey.includes('/') || trimmedKey.includes('\\')) {
      keys.add(`folio:file-key:${trimmedKey}`)
    }
  }
  for (const key of [...keys].sort()) {
    await acquireAdvisoryXactLock(client, key)
  }
}

/**
 * Unified, concurrency-safe file upload & metadata upsert across Folio, Pacta, and Richer.
 * Holds file advisory locks while revoking pending cleanup jobs, atomically writing bytes
 * to disk (including mirror directories), and upserting `folio.files`.
 */
export async function saveAndUpsertFolioFile(
  poolOrClient: Queryable,
  input: SaveAndUpsertFolioFileInput,
): Promise<FolioFileRecord> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const baseName = path.basename(input.storageKey)
    await acquireFileStorageLocks(client, input.storageKey, input.sha256)

    // Revoke any pending cleanup job for this key/basename/sha256 before writing disk.
    await client.query(
      `DELETE FROM folio.file_cleanup_jobs
       WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
      [input.storageKey, baseName, input.sha256],
    )

    const dirs = [input.storageDir, ...(input.mirrorStorageDirs ?? [])].filter(Boolean)
    const uniqueDirs = [...new Set(dirs.map((d) => path.resolve(d)))]
    for (const dir of uniqueDirs) {
      writeFileAtomic(dir, input.storageKey, input.bytes)
    }

    const record = await upsertFolioFile(client, {
      id: input.id,
      fileName: input.fileName,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      sha256: input.sha256,
      storageKey: input.storageKey,
      ownerAuthUserId: input.ownerAuthUserId,
    })

    // If dedup reused an existing row whose storageKey differs (e.g. legacy extension/path),
    // ensure that storageKey is also written on disk and cleared from cleanup jobs.
    if (record.storageKey !== input.storageKey) {
      await acquireFileStorageLocks(client, record.storageKey, record.sha256)
      await client.query(
        `DELETE FROM folio.file_cleanup_jobs
         WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
        [record.storageKey, path.basename(record.storageKey), record.sha256],
      )
      for (const dir of uniqueDirs) {
        writeFileAtomic(dir, record.storageKey, input.bytes)
      }
    }

    return record
  })
}

async function enqueueFileCleanupJob(
  client: Queryable,
  storageKey: string,
  sha256: string,
): Promise<void> {
  const trimmedKey = storageKey.trim()
  if (!trimmedKey) return
  const baseName = path.basename(trimmedKey)
  const jobId = randomUUID()
  await client.query(
    `INSERT INTO folio.file_cleanup_jobs (
       job_id, storage_key, base_name, sha256,
       folio_cleaned, pacta_cleaned, richer_cleaned, attempts, last_error, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, false, false, false, 0, '', now(), now())
     ON CONFLICT (storage_key) DO UPDATE
       SET job_id = EXCLUDED.job_id,
           base_name = EXCLUDED.base_name,
           sha256 = EXCLUDED.sha256,
           folio_cleaned = false,
           pacta_cleaned = false,
           richer_cleaned = false,
           attempts = 0,
           last_error = '',
           updated_at = now()`,
    [jobId, trimmedKey, baseName, sha256.trim()],
  )
}

async function countLiveFileReferencesForCleanup(
  client: Queryable,
  storageKey: string,
  baseName: string,
  sha256: string,
): Promise<number> {
  let total = 0

  const folioFileRows = await client.query<QueryResultRow & { cnt: string | number }>(
    `SELECT count(*) AS cnt
     FROM folio.files
     WHERE storage_key = $1
        OR storage_key = $2
        OR storage_key LIKE '%/' || $2
        OR ($3 <> '' AND sha256 = $3)`,
    [storageKey, baseName, sha256],
  )
  total += Number(folioFileRows.rows[0]?.cnt ?? 0)
  if (total > 0) return total

  if (await hasTable(client, 'public', 'documents')) {
    const docRows = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM public.documents
       WHERE storage_key = $1
          OR storage_key = $2
          OR storage_key LIKE '%/' || $2
          OR ($3 <> '' AND sha256 = $3)`,
      [storageKey, baseName, sha256],
    )
    total += Number(docRows.rows[0]?.cnt ?? 0)
    if (total > 0) return total
  }

  if (await hasTable(client, 'public', 'input_draft_attachments')) {
    const draftRows = await client.query<QueryResultRow & { cnt: string | number }>(
      `SELECT count(*) AS cnt
       FROM public.input_draft_attachments
       WHERE storage_key = $1
          OR storage_key = $2
          OR storage_key LIKE '%/' || $2`,
      [storageKey, baseName],
    )
    total += Number(draftRows.rows[0]?.cnt ?? 0)
  }

  return total
}

/**
 * Per-app consumer for `folio.file_cleanup_jobs`.
 * For each pending job, acquires file advisory locks, locks `job_id`, re-verifies 0 live
 * references across all apps, and only then unlinks disk files in this app's `storageDir`.
 */
export async function consumeAppFileCleanupJobs(
  poolOrClient: Queryable,
  options: {
    app: 'folio' | 'pacta' | 'richer'
    storageDir: string
    limit?: number
  },
): Promise<FileCleanupConsumeResult> {
  const column =
    options.app === 'folio'
      ? 'folio_cleaned'
      : options.app === 'pacta'
        ? 'pacta_cleaned'
        : 'richer_cleaned'
  const limit = Math.max(1, Math.min(200, options.limit ?? 50))

  const result: FileCleanupConsumeResult = {
    processed: 0,
    deletedFiles: 0,
    cancelledJobs: 0,
    failed: 0,
  }

  const candidates = (
    await poolOrClient.query<
      QueryResultRow & {
        job_id: string
        storage_key: string
        base_name: string
        sha256: string
      }
    >(
      `SELECT job_id, storage_key, base_name, sha256
       FROM folio.file_cleanup_jobs
       WHERE ${column} = false
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit],
    )
  ).rows

  for (const candidate of candidates) {
    result.processed += 1
    try {
      const outcome = await withOptionalTransaction(poolOrClient, async (client) => {
        await acquireFileStorageLocks(client, candidate.storage_key, candidate.sha256)

        const locked = (
          await client.query<
            QueryResultRow & {
              job_id: string
              storage_key: string
              base_name: string
              sha256: string
              folio_cleaned: boolean
              pacta_cleaned: boolean
              richer_cleaned: boolean
            }
          >(`SELECT * FROM folio.file_cleanup_jobs WHERE job_id = $1 FOR UPDATE`, [candidate.job_id])
        ).rows[0]

        if (!locked) {
          return 'revoked' as const
        }
        if (locked[column]) {
          return 'already_cleaned' as const
        }

        const liveRefs = await countLiveFileReferencesForCleanup(
          client,
          locked.storage_key,
          locked.base_name,
          locked.sha256,
        )
        if (liveRefs > 0) {
          await client.query(`DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1`, [locked.job_id])
          return 'cancelled' as const
        }

        let removed = false
        if (safeUnlinkFile(options.storageDir, locked.storage_key)) {
          removed = true
        }
        if (locked.base_name && locked.base_name !== locked.storage_key) {
          if (safeUnlinkFile(options.storageDir, locked.base_name)) {
            removed = true
          }
        }

        const updated = (
          await client.query<
            QueryResultRow & {
              folio_cleaned: boolean
              pacta_cleaned: boolean
              richer_cleaned: boolean
            }
          >(
            `UPDATE folio.file_cleanup_jobs
             SET ${column} = true, updated_at = now()
             WHERE job_id = $1
             RETURNING folio_cleaned, pacta_cleaned, richer_cleaned`,
            [locked.job_id],
          )
        ).rows[0]

        if (updated?.folio_cleaned && updated?.pacta_cleaned && updated?.richer_cleaned) {
          await client.query(`DELETE FROM folio.file_cleanup_jobs WHERE job_id = $1`, [locked.job_id])
        }

        return removed ? ('deleted' as const) : ('cleaned_missing' as const)
      })

      if (outcome === 'cancelled') {
        result.cancelledJobs += 1
      } else if (outcome === 'deleted') {
        result.deletedFiles += 1
      }
    } catch (error: unknown) {
      result.failed += 1
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500)
      await poolOrClient
        .query(
          `UPDATE folio.file_cleanup_jobs
           SET attempts = attempts + 1, last_error = $2, updated_at = now()
           WHERE job_id = $1`,
          [candidate.job_id, message],
        )
        .catch(() => {})
    }
  }

  return result
}

function formatChildStatusLabel(status: string, isExpired: boolean): string {
  if (status === 'active') return '正常'
  if (status === 'archived') return '归档'
  if (status === 'deleted') {
    return isExpired ? '已满 30 天待自动清理' : '已删除（回收站可恢复期内）'
  }
  return status
}

/**
 * Authoritative cross-app reference check for a Folio contract.
 * Never queries or exposes prices, unit prices, contract amounts, costs, or profit.
 */
export async function inspectFolioContractReferences(
  client: Queryable,
  contractId: string,
): Promise<ContractReferenceInspection> {
  const blockers: RawContractReferenceBlocker[] = []

  // 1. child_contracts (ALL statuses, including deleted in recycle bin)
  const childRows = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string
        title: string
        status: string
        is_expired: boolean | null
      }
    >(
      `SELECT id, code, title, status,
              (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
       FROM folio.contracts
       WHERE parent_contract_id = $1
       ORDER BY code ASC`,
      [contractId],
    )
  ).rows
  if (childRows.length > 0) {
    const deletedChildren = childRows.filter((r) => r.status === 'deleted').length
    const summary =
      deletedChildren === childRows.length
        ? `被 ${childRows.length} 份回收站内的合同选作前序合同，可先恢复子合同解除前序关联后再删除`
        : `被 ${childRows.length} 份合同选作前序合同`
    blockers.push({
      category: 'child_contracts',
      label: '前序合同关联',
      count: childRows.length,
      summary,
      references: childRows.map((row) => ({
        code: row.code,
        title: row.title,
        status: formatChildStatusLabel(row.status, Boolean(row.is_expired)),
      })),
    })
  }

  // 2. pacta_allocations (ALL allocation_status and ALL fulfillment_status, including cancelled)
  const allocatedBatchIds = new Set<string>()
  if (await hasTable(client, 'pacta', 'contract_allocations')) {
    const allocRows = (
      await client.query<
        QueryResultRow & {
          batch_id: string
          batch_code: string
          customer_group_id: string | null
          fulfillment_status: string
          allocation_status: string
        }
      >(
        `SELECT db.id AS batch_id,
                db.code AS batch_code,
                db.customer_group_id,
                db.fulfillment_status,
                ca.allocation_status
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE ca.folio_contract_id = $1
         ORDER BY db.code ASC`,
        [contractId],
      )
    ).rows

    if (allocRows.length > 0) {
      const batchMap = new Map<
        string,
        { code: string; customerGroupId: string | null; isActive: boolean }
      >()
      for (const row of allocRows) {
        allocatedBatchIds.add(row.batch_id)
        const activeRow = row.allocation_status !== 'cancelled' && row.fulfillment_status !== 'cancelled'
        const prev = batchMap.get(row.batch_id)
        if (!prev) {
          batchMap.set(row.batch_id, {
            code: row.batch_code,
            customerGroupId: row.customer_group_id ?? null,
            isActive: activeRow,
          })
        } else if (activeRow) {
          prev.isActive = true
        }
      }
      const batches = [...batchMap.values()]
      const activeCount = batches.filter((b) => b.isActive).length
      const cancelledCount = batches.length - activeCount
      const detailParts: string[] = []
      if (activeCount > 0) detailParts.push(`有效 ${activeCount} 笔`)
      if (cancelledCount > 0) detailParts.push(`已取消历史 ${cancelledCount} 笔`)
      blockers.push({
        category: 'pacta_allocations',
        label: 'Pacta 订单与制单履约',
        count: batches.length,
        summary: `已关联 ${batches.length} 笔发运/制单批次（${detailParts.join('、')}）`,
        references: batches.slice(0, 20).map((b) => ({
          code: b.code,
          status: b.isActive ? '有效' : '已取消',
          customerGroupId: b.customerGroupId,
        })),
      })
    }

    // 3. pacta_pending_unique_ref (dispatch_batches whose raw contract number uniquely matches this contract)
    const allRawBatchRows = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          customer_group_id: string | null
          attribution_status: string
          fulfillment_status: string
          raw_upstream_contract_number: string | null
          raw_downstream_contract_number: string | null
        }
      >(
        `SELECT db.id,
                db.code,
                db.customer_group_id,
                db.attribution_status,
                db.fulfillment_status,
                db.raw_upstream_contract_number,
                db.raw_downstream_contract_number
         FROM pacta.dispatch_batches db
         WHERE db.raw_upstream_contract_number IS NOT NULL
            OR db.raw_downstream_contract_number IS NOT NULL
         ORDER BY db.code ASC`,
      )
    ).rows

    let rawBatchRows = allRawBatchRows
    const uncontractedCandidateIds = allRawBatchRows
      .filter((b) => b.attribution_status === 'uncontracted_confirmed')
      .map((b) => b.id)
    if (uncontractedCandidateIds.length > 0) {
      const ph = uncontractedCandidateIds.map((_, i) => `$${i + 1}`).join(', ')
      const withAlloc = new Set(
        (
          await client.query<QueryResultRow & { dispatch_batch_id: string }>(
            `SELECT DISTINCT fl.dispatch_batch_id
             FROM pacta.fulfillment_lines fl
             JOIN pacta.contract_allocations ca ON ca.fulfillment_line_id = fl.id
             WHERE fl.dispatch_batch_id IN (${ph})`,
            uncontractedCandidateIds,
          )
        ).rows.map((r) => r.dispatch_batch_id),
      )
      rawBatchRows = allRawBatchRows.filter(
        (b) => b.attribution_status !== 'uncontracted_confirmed' || withAlloc.has(b.id),
      )
    }

    if (rawBatchRows.length > 0) {
      const liveContracts = (
        await client.query<
          QueryResultRow & {
            id: string
            code: string
            title: string
            original_contract_number: string | null
            status: 'active' | 'archived'
          }
        >(
          `SELECT id, code, title, original_contract_number, status
           FROM folio.contracts
           WHERE status IN ('active', 'archived')`,
        )
      ).rows.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        originalContractNumber: r.original_contract_number,
        status: r.status,
      }))

      const uniqueMatches: Array<{ code: string; customerGroupId: string | null; status: string }> = []
      for (const batch of rawBatchRows) {
        if (allocatedBatchIds.has(batch.id)) continue
        const refs = [batch.raw_upstream_contract_number, batch.raw_downstream_contract_number].filter(
          (v): v is string => Boolean(v && v.trim()),
        )
        let matchedThis = false
        for (const rawRef of refs) {
          const match = matchContractByRef(liveContracts, rawRef)
          if (match.status === 'matched' && match.match?.id === contractId) {
            matchedThis = true
            break
          }
        }
        if (matchedThis) {
          uniqueMatches.push({
            code: batch.code,
            customerGroupId: batch.customer_group_id ?? null,
            status: batch.fulfillment_status === 'cancelled' ? '已取消' : '待归属/制单',
          })
        }
      }

      if (uniqueMatches.length > 0) {
        blockers.push({
          category: 'pacta_pending_unique_ref',
          label: '制单批次合同号引用',
          count: uniqueMatches.length,
          summary: `被 ${uniqueMatches.length} 笔待归属或历史制单批次填写为唯一匹配合同号`,
          references: uniqueMatches.slice(0, 20),
        })
      }
    }
  }

  // 4-10. Richer public.* business references
  if (await hasTable(client, 'public', 'legal_contracts')) {
    const lcRows = (
      await client.query<
        QueryResultRow & {
          id: string
          deal_id: string | null
          status: string
          current_revision: number
          owner_auth_user_id: string | null
        }
      >(
        `SELECT id, deal_id, status, current_revision, owner_auth_user_id
         FROM public.legal_contracts
         WHERE folio_contract_id = $1`,
        [contractId],
      )
    ).rows

    if (lcRows.length > 0) {
      const lcIds = lcRows.map((r) => r.id)
      const lcPlaceholders = lcIds.map((_, i) => `$${i + 1}`).join(', ')
      const defaultOwnerId = lcRows[0]?.owner_auth_user_id ?? null

      // 4. deal_grouped
      const dealIds = [...new Set(lcRows.map((r) => r.deal_id).filter((v): v is string => Boolean(v)))]
      if (dealIds.length > 0 && (await hasTable(client, 'public', 'trade_deals'))) {
        const dealPlaceholders = dealIds.map((_, i) => `$${i + 1}`).join(', ')
        const deals = (
          await client.query<
            QueryResultRow & {
              id: string
              code: string
              name: string | null
              owner_auth_user_id: string | null
            }
          >(
            `SELECT id, code, name, owner_auth_user_id
             FROM public.trade_deals
             WHERE id IN (${dealPlaceholders})
             ORDER BY code ASC`,
            dealIds,
          )
        ).rows

        if (deals.length > 0) {
          const first = deals[0]!
          const summary =
            deals.length === 1
              ? `已划入合同归组「${first.name || first.code}」（${first.code}），请先移出归组`
              : `已划入 ${deals.length} 个合同归组，请先移出归组`
          blockers.push({
            category: 'deal_grouped',
            label: 'Richer 合同归组',
            count: deals.length,
            summary,
            references: deals.map((d) => ({
              code: d.code,
              title: d.name ?? undefined,
              ownerAuthUserId: d.owner_auth_user_id ?? defaultOwnerId,
            })),
          })
        }
      }

      // 5. contract_links
      let linkIds: string[] = []
      if (await hasTable(client, 'public', 'contract_links')) {
        const linkRows = (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.contract_links
             WHERE purchase_contract_id IN (${lcPlaceholders}) OR sale_contract_id IN (${lcPlaceholders})`,
            lcIds,
          )
        ).rows
        linkIds = linkRows.map((r) => r.id)
        if (linkIds.length > 0) {
          blockers.push({
            category: 'contract_links',
            label: 'Richer 采销配对',
            count: linkIds.length,
            summary: `已在管理会计建立 ${linkIds.length} 组采销背靠背配对关系`,
            references: [],
          })
        }
      }

      // 6. executions
      if (await hasTable(client, 'public', 'executions')) {
        const execCount = Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.executions
               WHERE purchase_contract_id IN (${lcPlaceholders}) OR sale_contract_id IN (${lcPlaceholders})`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
        if (execCount > 0) {
          blockers.push({
            category: 'executions',
            label: 'Richer 订单核算',
            count: execCount,
            summary: `已产生 ${execCount} 笔管理会计订单核算记录`,
            references: [],
          })
        }
      }

      // 7. settlements
      if (await hasTable(client, 'public', 'settlement_periods')) {
        const settlementCount = Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.settlement_periods
               WHERE legal_contract_id IN (${lcPlaceholders})`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
        if (settlementCount > 0) {
          blockers.push({
            category: 'settlements',
            label: 'Richer 对账结算',
            count: settlementCount,
            summary: `已关联 ${settlementCount} 个对账结算期间`,
            references: [],
          })
        }
      }

      // 8. other_costs
      if (await hasTable(client, 'public', 'other_cost_items')) {
        let costCount = Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.other_cost_items
               WHERE contract_id IN (${lcPlaceholders})`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
        if (linkIds.length > 0) {
          const linkPlaceholders = linkIds.map((_, i) => `$${i + 1}`).join(', ')
          const linkCostCount = Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.other_cost_items
                 WHERE contract_link_id IN (${linkPlaceholders}) AND (contract_id IS NULL OR contract_id NOT IN (${lcIds.map((_, i) => `$${linkIds.length + i + 1}`).join(', ')}))`,
                [...linkIds, ...lcIds],
              )
            ).rows[0]?.cnt ?? 0,
          )
          costCount += linkCostCount
        }
        if (costCount > 0) {
          blockers.push({
            category: 'other_costs',
            label: 'Richer 业务杂费/其他成本',
            count: costCount,
            summary: `已登记 ${costCount} 笔合同业务杂费/其他成本`,
            references: [],
          })
        }
      }

      // 9. legal_events_or_amounts
      let legalEventCount = lcRows.filter((r) => r.status === 'terminated').length
      if (await hasTable(client, 'public', 'contract_legal_events')) {
        legalEventCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.contract_legal_events WHERE contract_id IN (${lcPlaceholders})`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (await hasTable(client, 'public', 'contract_amount_items')) {
        legalEventCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.contract_amount_items WHERE contract_id IN (${lcPlaceholders})`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (legalEventCount > 0) {
        blockers.push({
          category: 'legal_events_or_amounts',
          label: 'Richer 法律事件与附加金额',
          count: legalEventCount,
          summary: '已登记合同终止/解约事件或附加金额，属法律历史不可删除',
          references: [],
        })
      }

      // 10. revisions_or_price_history
      let revEvidenceCount = lcRows.filter((r) => Number(r.current_revision) > 1).length
      if (await hasTable(client, 'public', 'execution_bases')) {
        revEvidenceCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.execution_bases
               WHERE contract_id IN (${lcPlaceholders}) AND entry_status IN ('completed', 'applied')`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (await hasTable(client, 'public', 'contract_lines')) {
        revEvidenceCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.contract_lines
               WHERE contract_id IN (${lcPlaceholders}) AND (valid_from IS NOT NULL OR valid_to IS NOT NULL)`,
              lcIds,
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (revEvidenceCount > 0) {
        blockers.push({
          category: 'revisions_or_price_history',
          label: 'Richer 正式修订与调价历史',
          count: revEvidenceCount,
          summary: '已产生正式修订或多期调价历史记录，请改用「归档」保留历史',
          references: [],
        })
      }
    }
  }

  return {
    deletable: blockers.length === 0,
    blockers,
  }
}

/**
 * Redacts downstream reference identifiers (PD-xxxxxx, TD-xxxxxx, deal names) according to
 * the caller's verified downstream module & data-scope permissions (Fail-Closed).
 */
export function redactContractReferenceBlockers(
  blockers: RawContractReferenceBlocker[],
  scope: DownstreamViewerScope,
): RedactedContractReferenceBlocker[] {
  return blockers.map((blocker) => {
    if (blocker.category === 'child_contracts') {
      return {
        category: blocker.category,
        label: blocker.label,
        count: blocker.count,
        summary: blocker.summary,
        references: blocker.references.map((ref) => ({
          code: ref.code,
          title: ref.title,
          status: ref.status,
        })),
        redactedCount: 0,
      }
    }

    if (blocker.category === 'pacta_allocations' || blocker.category === 'pacta_pending_unique_ref') {
      const canInspectPacta = scope.isPlatformAdmin || (scope.pacta.allowed && scope.pacta.canReadFulfillment)
      const allowedGroupSet = new Set(scope.pacta.customerGroupIds)
      const visibleRefs: Array<{ code?: string; title?: string; status?: string }> = []
      let redactedCount = 0

      for (const ref of blocker.references) {
        const visible =
          canInspectPacta &&
          (scope.isPlatformAdmin ||
            scope.pacta.allCustomerGroups ||
            Boolean(ref.customerGroupId && allowedGroupSet.has(ref.customerGroupId)))
        if (visible) {
          visibleRefs.push({ code: ref.code, status: ref.status })
        } else {
          redactedCount += 1
        }
      }

      const summary =
        redactedCount > 0
          ? `${blocker.summary}（其中 ${redactedCount} 笔单据不在当前账号 Pacta 查看范围内）`
          : blocker.summary

      return {
        category: blocker.category,
        label: blocker.label,
        count: blocker.count,
        summary,
        references: visibleRefs,
        redactedCount,
      }
    }

    // Richer domain categories
    const canInspectRicher = scope.isPlatformAdmin || scope.richer.allowed
    const visibleOwners = new Set(scope.richer.visibleOwnerAuthUserIds)
    const visibleRefs: Array<{ code?: string; title?: string; status?: string }> = []
    let redactedCount = 0

    for (const ref of blocker.references) {
      const visible =
        canInspectRicher &&
        (scope.isPlatformAdmin ||
          scope.richer.globalScope ||
          Boolean(ref.ownerAuthUserId && visibleOwners.has(ref.ownerAuthUserId)))
      if (visible) {
        visibleRefs.push({ code: ref.code, title: ref.title, status: ref.status })
      } else {
        redactedCount += 1
      }
    }

    let summary = blocker.summary
    if (blocker.category === 'deal_grouped' && redactedCount > 0) {
      summary = `已划入 ${blocker.count} 个合同归组（部分或全部归组不在当前账号 Richer 查看范围内），请先移出归组`
    }

    return {
      category: blocker.category,
      label: blocker.label,
      count: blocker.count,
      summary,
      references: visibleRefs,
      redactedCount,
    }
  })
}

/**
 * Soft-deletes a Folio contract under an exclusive row lock (`FOR UPDATE`).
 * - Idempotent within the 30-day window (never resets `deleted_at` or `pre_delete_status`).
 * - Returns `expired` (410 Gone) if already past the 30-day window.
 * - Re-runs `inspectFolioContractReferences` under lock and blocks if any reference exists.
 */
export async function softDeleteFolioContract(
  poolOrClient: Queryable,
  input: {
    id: string
    expectedVersion?: number
    actorAuthUserId: string
    actorDisplayName?: string | null
  },
): Promise<SoftDeleteFolioContractResult> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          title: string
          status: 'active' | 'archived' | 'deleted'
          version: number
          deleted_at: Date | string | null
          purge_at: Date | string | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, title, status, version, deleted_at,
                CASE WHEN deleted_at IS NOT NULL THEN deleted_at + interval '30 days' ELSE NULL END AS purge_at,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM folio.contracts
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }

    if (locked.status === 'deleted') {
      if (locked.is_expired) {
        return { outcome: 'expired' }
      }
      const contract = await getFolioContract(client, input.id, { includeDeleted: true })
      if (!contract) {
        return { outcome: 'expired' }
      }
      return {
        outcome: 'already_deleted',
        contract,
        deletedAt: toIso(locked.deleted_at),
        purgeAt: toIso(locked.purge_at),
      }
    }

    if (input.expectedVersion !== undefined && Number(locked.version) !== input.expectedVersion) {
      return { outcome: 'version_conflict' }
    }

    const inspection = await inspectFolioContractReferences(client, input.id)
    if (!inspection.deletable) {
      return { outcome: 'blocked', blockers: inspection.blockers }
    }

    const updated = (
      await client.query<
        QueryResultRow & {
          deleted_at: Date | string
          purge_at: Date | string
          version: number
        }
      >(
        `UPDATE folio.contracts
         SET status = 'deleted',
             pre_delete_status = status,
             deleted_at = now(),
             deleted_by_auth_user_id = $2,
             deleted_by_display_name = $3,
             version = version + 1,
             updated_at = now()
         WHERE id = $1 AND status IN ('active', 'archived')
         RETURNING deleted_at, (deleted_at + interval '30 days') AS purge_at, version`,
        [input.id, input.actorAuthUserId, input.actorDisplayName ?? null],
      )
    ).rows[0]

    if (!updated) {
      return { outcome: 'version_conflict' }
    }

    await client.query(
      `INSERT INTO folio.record_changes (
         id, record_id, kind, code, label, version, action, origin_system, origin_app,
         actor_auth_user_id, actor_display_name, field_changes, evidence
       ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'deleted', 'folio', NULL, $6, $7, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
      [
        randomUUID(),
        input.id,
        locked.code,
        locked.title,
        Number(updated.version),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
      ],
    )

    await client.query(
      `INSERT INTO folio.audit_logs (
         id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
       ) VALUES ($1, $2, $3, 'contract.soft_deleted', 'contracts', $4, $5::jsonb)`,
      [
        randomUUID(),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
        input.id,
        JSON.stringify({
          code: locked.code,
          preDeleteStatus: locked.status,
          purgeAt: toIso(updated.purge_at),
        }),
      ],
    )

    const contract = (await getFolioContract(client, input.id, { includeDeleted: true }))!
    return {
      outcome: 'deleted',
      contract,
      deletedAt: toIso(updated.deleted_at),
      purgeAt: toIso(updated.purge_at),
    }
  })
}

/**
 * Restores a soft-deleted Folio contract within the strict 30-day window (`deleted_at > now() - 30d`).
 * - Idempotent if already `active`/`archived`.
 * - Returns `expired` (410 Gone) once the 30-day deadline has passed, even if the purge worker
 *   has not yet scanned the row.
 */
export async function restoreFolioContract(
  poolOrClient: Queryable,
  input: {
    id: string
    actorAuthUserId: string
    actorDisplayName?: string | null
  },
): Promise<RestoreFolioContractResult> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          title: string
          status: 'active' | 'archived' | 'deleted'
          pre_delete_status: 'active' | 'archived' | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, title, status, pre_delete_status,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM folio.contracts
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }

    if (locked.status === 'active' || locked.status === 'archived') {
      const contract = (await getFolioContract(client, input.id))!
      return { outcome: 'already_restored', contract }
    }

    if (locked.is_expired) {
      return { outcome: 'expired' }
    }

    const updated = (
      await client.query<
        QueryResultRow & {
          status: 'active' | 'archived'
          version: number
        }
      >(
        `UPDATE folio.contracts
         SET status = pre_delete_status,
             deleted_at = NULL,
             deleted_by_auth_user_id = NULL,
             deleted_by_display_name = NULL,
             pre_delete_status = NULL,
             version = version + 1,
             updated_at = now()
         WHERE id = $1
           AND status = 'deleted'
           AND deleted_at > now() - interval '30 days'
         RETURNING status, version`,
        [input.id],
      )
    ).rows[0]

    if (!updated) {
      return { outcome: 'expired' }
    }

    await client.query(
      `INSERT INTO folio.record_changes (
         id, record_id, kind, code, label, version, action, origin_system, origin_app,
         actor_auth_user_id, actor_display_name, field_changes, evidence
       ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'restored', 'folio', NULL, $6, $7, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
      [
        randomUUID(),
        input.id,
        locked.code,
        locked.title,
        Number(updated.version),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
      ],
    )

    await client.query(
      `INSERT INTO folio.audit_logs (
         id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
       ) VALUES ($1, $2, $3, 'contract.restored', 'contracts', $4, $5::jsonb)`,
      [
        randomUUID(),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
        input.id,
        JSON.stringify({
          code: locked.code,
          restoredStatus: updated.status,
        }),
      ],
    )

    const contract = (await getFolioContract(client, input.id))!
    return { outcome: 'restored', contract }
  })
}

async function purgeRicherEmptyMirrorTree(
  client: Queryable,
  folioContractId: string,
): Promise<Array<{ storageKey: string; sha256: string }>> {
  const orphanFilesToEnqueue: Array<{ storageKey: string; sha256: string }> = []
  if (!(await hasTable(client, 'public', 'legal_contracts'))) {
    return orphanFilesToEnqueue
  }

  const lcRows = (
    await client.query<QueryResultRow & { id: string }>(
      `SELECT id FROM public.legal_contracts WHERE folio_contract_id = $1`,
      [folioContractId],
    )
  ).rows
  if (!lcRows.length) return orphanFilesToEnqueue

  const hasDocHeads = await hasTable(client, 'public', 'contract_document_heads')
  const hasDocLinks = await hasTable(client, 'public', 'document_links')
  const hasDocs = await hasTable(client, 'public', 'documents')
  const hasDirectCosts = await hasTable(client, 'public', 'direct_costs')
  const hasPriceIntervals = await hasTable(client, 'public', 'price_intervals')
  const hasExecutionBases = await hasTable(client, 'public', 'execution_bases')
  const hasFolioRefSnapshots = await hasTable(client, 'public', 'folio_reference_snapshots')
  const hasRevProducts = await hasTable(client, 'public', 'legal_contract_revision_products')
  const hasContractProducts = await hasTable(client, 'public', 'legal_contract_products')
  const hasContractLines = await hasTable(client, 'public', 'contract_lines')
  const hasRevisions = await hasTable(client, 'public', 'legal_contract_revisions')
  const hasInputDrafts = await hasTable(client, 'public', 'input_drafts')
  const hasInputDraftRequests = await hasTable(client, 'public', 'input_draft_requests')
  const hasInputDraftAttachments = await hasTable(client, 'public', 'input_draft_attachments')
  const hasIdempotency = await hasTable(client, 'public', 'idempotency_requests')
  const hasAuditEvents = await hasTable(client, 'public', 'audit_events')
  const hasLegalEvents = await hasTable(client, 'public', 'contract_legal_events')
  const hasOtherCostEntries = await hasTable(client, 'public', 'other_cost_entries')
  const hasContractAmountItems = await hasTable(client, 'public', 'contract_amount_items')

  for (const { id: lcId } of lcRows) {
    const revIds = hasRevisions
      ? (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.legal_contract_revisions WHERE contract_id = $1`,
            [lcId],
          )
        ).rows.map((r) => r.id)
      : []

    const linkedDocIds = new Set<string>()
    if (hasDocLinks) {
      const rows = (
        await client.query<QueryResultRow & { document_id: string }>(
          `SELECT document_id FROM public.document_links WHERE linked_type = 'legal_contract' AND linked_id = $1`,
          [lcId],
        )
      ).rows
      for (const r of rows) linkedDocIds.add(r.document_id)
    }
    if (hasDocs && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.documents WHERE contract_revision_id IN (${revPh})`,
          revIds,
        )
      ).rows
      for (const r of rows) linkedDocIds.add(r.id)
    }

    if (hasDocHeads) {
      await client.query(`DELETE FROM public.contract_document_heads WHERE contract_id = $1`, [lcId])
    }
    if (hasDocLinks) {
      await client.query(
        `DELETE FROM public.document_links WHERE linked_type = 'legal_contract' AND linked_id = $1`,
        [lcId],
      )
    }
    if (hasDirectCosts && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(`DELETE FROM public.direct_costs WHERE contract_revision_id IN (${revPh})`, revIds)
    }
    if (hasPriceIntervals && hasExecutionBases) {
      await client.query(
        `DELETE FROM public.price_intervals WHERE basis_id IN (SELECT id FROM public.execution_bases WHERE contract_id = $1)`,
        [lcId],
      )
    }
    if (hasExecutionBases) {
      await client.query(`DELETE FROM public.execution_bases WHERE contract_id = $1`, [lcId])
    }
    if (hasFolioRefSnapshots && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `DELETE FROM public.folio_reference_snapshots WHERE owner_type = 'legal_contract_revision' AND owner_id IN (${revPh})`,
        revIds,
      )
    }
    if (hasRevProducts && revIds.length > 0) {
      const revPh = revIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `DELETE FROM public.legal_contract_revision_products WHERE contract_revision_id IN (${revPh})`,
        revIds,
      )
    }
    if (hasContractProducts) {
      await client.query(`DELETE FROM public.legal_contract_products WHERE contract_id = $1`, [lcId])
    }
    if (hasContractLines) {
      await client.query(`DELETE FROM public.contract_lines WHERE contract_id = $1`, [lcId])
    }

    const deletedDocIds: string[] = []
    if (hasDocs && linkedDocIds.size > 0) {
      for (const docId of linkedDocIds) {
        const docRow = (
          await client.query<QueryResultRow & { id: string; storage_key: string; sha256: string | null }>(
            `SELECT id, storage_key, sha256 FROM public.documents WHERE id = $1`,
            [docId],
          )
        ).rows[0]
        if (!docRow) continue

        await acquireFileStorageLocks(client, docRow.storage_key, docRow.sha256)

        let refCount = 0
        if (hasDocLinks) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.document_links WHERE document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasExecutionBases) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.execution_bases WHERE source_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasPriceIntervals) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.price_intervals WHERE source_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasLegalEvents) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.contract_legal_events WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasOtherCostEntries) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.other_cost_entries WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasContractAmountItems) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM public.contract_amount_items WHERE evidence_document_id = $1`,
                [docId],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }

        if (refCount === 0) {
          await client.query(`DELETE FROM public.documents WHERE id = $1`, [docId])
          deletedDocIds.push(docId)
          orphanFilesToEnqueue.push({
            storageKey: docRow.storage_key,
            sha256: docRow.sha256 ?? '',
          })
        } else {
          await client.query(`UPDATE public.documents SET contract_revision_id = NULL WHERE id = $1`, [docId])
        }
      }
    }

    if (hasRevisions) {
      await client.query(`DELETE FROM public.legal_contract_revisions WHERE contract_id = $1`, [lcId])
    }

    if (hasInputDrafts) {
      const draftIds = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.input_drafts WHERE completed_resource_id = $1 OR target_id = $1`,
          [lcId],
        )
      ).rows.map((r) => r.id)
      if (draftIds.length > 0) {
        const draftPh = draftIds.map((_, i) => `$${i + 1}`).join(', ')
        if (hasInputDraftRequests) {
          await client.query(`DELETE FROM public.input_draft_requests WHERE draft_id IN (${draftPh})`, draftIds)
        }
        if (hasInputDraftAttachments) {
          const attRows = (
            await client.query<QueryResultRow & { storage_key: string }>(
              `DELETE FROM public.input_draft_attachments WHERE draft_id IN (${draftPh}) RETURNING storage_key`,
              draftIds,
            )
          ).rows
          for (const att of attRows) {
            orphanFilesToEnqueue.push({ storageKey: att.storage_key, sha256: '' })
          }
        }
        if (hasFolioRefSnapshots) {
          await client.query(
            `DELETE FROM public.folio_reference_snapshots WHERE owner_type = 'input_draft' AND owner_id IN (${draftPh})`,
            draftIds,
          )
        }
        await client.query(`DELETE FROM public.input_drafts WHERE id IN (${draftPh})`, draftIds)
      }
    }

    if (hasIdempotency) {
      await client.query(`DELETE FROM public.idempotency_requests WHERE resource_id = $1`, [lcId])
    }

    if (hasAuditEvents) {
      await client.query(
        `DELETE FROM public.audit_events WHERE target_type = 'legal_contract' AND target_id = $1`,
        [lcId],
      )
      if (deletedDocIds.length > 0) {
        const docPh = deletedDocIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(
          `DELETE FROM public.audit_events WHERE target_type = 'document' AND target_id IN (${docPh})`,
          deletedDocIds,
        )
      }
    }

    await client.query(`DELETE FROM public.legal_contracts WHERE id = $1`, [lcId])
  }

  return orphanFilesToEnqueue
}

/**
 * Physically purges soft-deleted contracts that have passed the 30-day retention window.
 * Each contract runs in its own isolated transaction with advisory + row locks,
 * secondary reference verification, Richer empty-mirror cleanup, audit erasure, and
 * locked enqueueing of zero-reference attachment cleanup jobs.
 */
export async function purgeExpiredDeletedContracts(
  poolOrClient: Queryable,
  options: {
    limit?: number
    onWarning?: (message: string) => void
  } = {},
): Promise<PurgeExpiredContractsResult> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 50))
  const result: PurgeExpiredContractsResult = {
    scanned: 0,
    purged: 0,
    skippedBlocked: 0,
    skippedChanged: 0,
    enqueuedFiles: 0,
  }

  const candidates = (
    await poolOrClient.query<QueryResultRow & { id: string }>(
      `SELECT id
       FROM folio.contracts
       WHERE status = 'deleted'
         AND deleted_at <= now() - interval '30 days'
       ORDER BY deleted_at ASC
       LIMIT $1`,
      [limit],
    )
  ).rows

  result.scanned = candidates.length

  for (const { id: contractId } of candidates) {
    const outcome = await withOptionalTransaction(poolOrClient, async (client) => {
      await acquireAdvisoryXactLock(client, `folio:expired-contract-purge:${contractId}`)

      let lockedRow:
        | (QueryResultRow & { id: string; status: string; is_expired: boolean | null })
        | undefined
      try {
        lockedRow = (
          await client.query<QueryResultRow & { id: string; status: string; is_expired: boolean | null }>(
            `SELECT id, status, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM folio.contracts
             WHERE id = $1
             FOR UPDATE SKIP LOCKED`,
            [contractId],
          )
        ).rows[0]
      } catch {
        lockedRow = (
          await client.query<QueryResultRow & { id: string; status: string; is_expired: boolean | null }>(
            `SELECT id, status, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM folio.contracts
             WHERE id = $1
             FOR UPDATE`,
            [contractId],
          )
        ).rows[0]
      }

      if (!lockedRow || lockedRow.status !== 'deleted' || !lockedRow.is_expired) {
        return { status: 'changed' as const, enqueued: 0 }
      }

      const inspection = await inspectFolioContractReferences(client, contractId)
      if (!inspection.deletable) {
        options.onWarning?.(
          `[folio-contract-purge] skipped contract due to active references (categories=${inspection.blockers.map((b) => b.category).join(',')})`,
        )
        return { status: 'blocked' as const, enqueued: 0 }
      }

      // 1. Clean Richer 1:1 empty mirror tree (if present)
      const richerOrphanFiles = await purgeRicherEmptyMirrorTree(client, contractId)

      // 2. Collect attached folio.files before deleting link rows
      const attachedFiles = (
        await client.query<QueryResultRow & { id: string; sha256: string; storage_key: string }>(
          `SELECT f.id, f.sha256, f.storage_key
           FROM folio.contract_files cf
           JOIN folio.files f ON f.id = cf.file_id
           WHERE cf.contract_id = $1`,
          [contractId],
        )
      ).rows

      // 3. Delete Folio child tables, completed drafts, change/audit history, and contract row
      await client.query(`DELETE FROM folio.contract_files WHERE contract_id = $1`, [contractId])
      await client.query(`DELETE FROM folio.contract_parties WHERE contract_id = $1`, [contractId])
      await client.query(`DELETE FROM folio.contract_products WHERE contract_id = $1`, [contractId])
      if (await hasTable(client, 'folio', 'contract_drafts')) {
        await client.query(`DELETE FROM folio.contract_drafts WHERE completed_contract_id = $1`, [contractId])
      }
      await client.query(`DELETE FROM folio.record_changes WHERE kind = 'contracts' AND record_id = $1`, [contractId])
      await client.query(`DELETE FROM folio.record_revisions WHERE record_id = $1`, [contractId])
      await client.query(`DELETE FROM folio.audit_logs WHERE target_type = 'contracts' AND target_id = $1`, [contractId])
      await client.query(`DELETE FROM folio.contracts WHERE id = $1`, [contractId])

      // 4. Check 5 reference sources under file advisory lock and enqueue zero-ref files
      const hasPactaReceipts = await hasTable(client, 'pacta', 'fulfillment_line_receipt_files')
      const hasFolioDrafts = await hasTable(client, 'folio', 'contract_drafts')
      const hasPublicDocs = await hasTable(client, 'public', 'documents')
      const hasPublicDraftAtts = await hasTable(client, 'public', 'input_draft_attachments')

      let enqueued = 0
      for (const file of attachedFiles) {
        await acquireFileStorageLocks(client, file.storage_key, file.sha256)

        let refCount = Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM folio.contract_files WHERE file_id = $1`,
              [file.id],
            )
          ).rows[0]?.cnt ?? 0,
        )
        if (refCount === 0 && hasPactaReceipts) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt FROM pacta.fulfillment_line_receipt_files WHERE file_id = $1`,
                [file.id],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasFolioDrafts) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt
                 FROM folio.contract_drafts
                 WHERE status = 'editing' AND payload::text LIKE '%' || $1 || '%'`,
                [file.id],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasPublicDocs) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt
                 FROM public.documents
                 WHERE storage_key = $1 OR sha256 = $2`,
                [file.storage_key, file.sha256],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }
        if (refCount === 0 && hasPublicDraftAtts) {
          refCount += Number(
            (
              await client.query<QueryResultRow & { cnt: string | number }>(
                `SELECT count(*) AS cnt
                 FROM public.input_draft_attachments
                 WHERE storage_key = $1`,
                [file.storage_key],
              )
            ).rows[0]?.cnt ?? 0,
          )
        }

        if (refCount === 0) {
          await client.query(`DELETE FROM folio.files WHERE id = $1`, [file.id])
          await enqueueFileCleanupJob(client, file.storage_key, file.sha256)
          enqueued += 1
        }
      }

      // Also enqueue any Richer-only orphan files that have zero remaining references
      for (const orphan of richerOrphanFiles) {
        if (!orphan.storageKey) continue
        await acquireFileStorageLocks(client, orphan.storageKey, orphan.sha256)
        const liveRefs = await countLiveFileReferencesForCleanup(
          client,
          orphan.storageKey,
          path.basename(orphan.storageKey),
          orphan.sha256,
        )
        if (liveRefs === 0) {
          await enqueueFileCleanupJob(client, orphan.storageKey, orphan.sha256)
          enqueued += 1
        }
      }

      return { status: 'purged' as const, enqueued }
    })

    if (outcome.status === 'purged') {
      result.purged += 1
      result.enqueuedFiles += outcome.enqueued
    } else if (outcome.status === 'blocked') {
      result.skippedBlocked += 1
    } else {
      result.skippedChanged += 1
    }
  }

  return result
}
