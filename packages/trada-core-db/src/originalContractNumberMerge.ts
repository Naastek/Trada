import crypto from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  mergeOriginalContractNumberIntoTitle,
  type OriginalContractMergeCategory,
} from './contractRef.js'
import type { Queryable } from './sequences.js'

export interface OriginalContractMergePreviewRow {
  id: string
  code: string
  status: string
  category: OriginalContractMergeCategory
  titleBefore: string
  originalContractNumberBefore: string | null
  titleAfter: string
  changed: boolean
}

export interface OriginalContractMergeSummary {
  scannedContracts: number
  mergedContracts: number
  conflictContractsKeptTitle: string[]
  updatedDrafts: number
  syncedRicherContracts: number
}

const MERGE_ADVISORY_LOCK_KEY = 4570102026

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPoolLike(client: Queryable): client is Pool {
  return typeof (client as Partial<Pool>).connect === 'function'
}

async function supportsAdvisoryXactLock(client: Queryable): Promise<boolean> {
  return client
    .query(`SELECT 1 FROM pg_proc WHERE proname = 'pg_advisory_xact_lock' LIMIT 1`)
    .then((res) => Boolean(res.rowCount))
    .catch(() => false)
}

async function tableExists(client: Queryable, schemaName: string, tableName: string): Promise<boolean> {
  return client
    .query(`SELECT 1 FROM ${schemaName}.${tableName} LIMIT 0`)
    .then(() => true)
    .catch(() => false)
}

async function columnExists(
  client: Queryable,
  schemaName: string,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  return client
    .query(`SELECT ${columnName} FROM ${schemaName}.${tableName} LIMIT 0`)
    .then(() => true)
    .catch(() => false)
}

async function runInExplicitTransaction<T>(
  client: Queryable,
  fn: (tx: Queryable) => Promise<T>,
): Promise<T> {
  if (isPoolLike(client)) {
    const conn: PoolClient = await client.connect()
    try {
      await conn.query('BEGIN')
      const result = await fn(conn)
      await conn.query('COMMIT')
      return result
    } catch (error) {
      await conn.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      conn.release()
    }
  }
  return fn(client)
}

/**
 * Read-only preview of how all rows in `folio.contracts` would be classified and merged
 * when folding `original_contract_number` into `title`.
 */
export async function previewOriginalContractNumberMerge(
  client: Queryable,
  options?: { keepTitleOnConflict?: boolean },
): Promise<OriginalContractMergePreviewRow[]> {
  const hasColumn = await columnExists(client, 'folio', 'contracts', 'original_contract_number')
  if (!hasColumn) return []

  const res = await client.query<{
    id: string
    code: string
    status: string
    title: string
    original_contract_number: string | null
  }>(
    `SELECT id, code, status, title, original_contract_number
     FROM folio.contracts
     ORDER BY code ASC`,
  )

  return res.rows.map((row) => {
    const result = mergeOriginalContractNumberIntoTitle(
      row.title,
      row.original_contract_number,
      row.code,
      options,
    )
    return {
      id: row.id,
      code: row.code,
      status: row.status,
      category: result.category,
      titleBefore: row.title,
      originalContractNumberBefore: row.original_contract_number,
      titleAfter: result.mergedTitle,
      changed: result.changed,
    }
  })
}

/**
 * Step-1 idempotent migration:
 * 1. Acquires a transaction-scoped advisory lock on a single dedicated connection
 *    before reading or mutating any rows.
 * 2. Merges non-empty `folio.contracts.original_contract_number` into `title`
 *    (keeping `title` on conflict rows so typos are never concatenated),
 *    writes before/after audit snapshots in `folio.record_changes`, and clears
 *    `original_contract_number` to `NULL` without dropping the column.
 *    Any audit or sync failure rolls back the entire transaction.
 * 3. Merges `payload.originalContractNumber` in editing `folio.contract_drafts`
 *    using optimistic version checking (`AND version = $4`).
 * 4. Aligns linked `public.legal_contracts` (`title` and unlocked `contract_number`).
 *
 * Fast-paths in O(1) once no pending rows remain.
 */
export async function ensureOriginalContractNumberMerged(
  client: Queryable,
  options?: { keepTitleOnConflict?: boolean },
): Promise<OriginalContractMergeSummary> {
  const summary: OriginalContractMergeSummary = {
    scannedContracts: 0,
    mergedContracts: 0,
    conflictContractsKeptTitle: [],
    updatedDrafts: 0,
    syncedRicherContracts: 0,
  }

  const hasOrigCol = await columnExists(client, 'folio', 'contracts', 'original_contract_number')
  if (!hasOrigCol) return summary

  // Fast-path read-only check before opening a write transaction
  const quickContractCheck = await client.query<{ id: string }>(
    `SELECT id FROM folio.contracts WHERE original_contract_number IS NOT NULL LIMIT 1`,
  )
  const hasDraftsTable = await tableExists(client, 'folio', 'contract_drafts')
  const quickDraftCheck = hasDraftsTable
    ? await client.query<{ id: string; payload: unknown }>(
        `SELECT id, payload FROM folio.contract_drafts WHERE status = 'editing'`,
      )
    : { rows: [] }
  const hasPendingDrafts = quickDraftCheck.rows.some(
    (row) => isPlainObject(row.payload) && Object.prototype.hasOwnProperty.call(row.payload, 'originalContractNumber'),
  )

  if (quickContractCheck.rows.length === 0 && !hasPendingDrafts) {
    return summary
  }

  // Probe optional Richer tables & advisory lock capability outside the transaction
  // so missing tables/functions in pg-mem never abort the explicit transaction.
  const canUseAdvisoryLock = await supportsAdvisoryXactLock(client)
  const hasLegalContracts = await tableExists(client, 'public', 'legal_contracts')
  const hasSettlementLockCheck = hasLegalContracts
    ? await client
        .query(`SELECT legal_contract_id, status FROM public.settlement_periods LIMIT 0`)
        .then(() => true)
        .catch(() => false)
    : false

  return runInExplicitTransaction(client, async (tx) => {
    // 1. Lock first inside the explicit transaction on real PostgreSQL
    if (canUseAdvisoryLock) {
      await tx.query(`SELECT pg_advisory_xact_lock($1)`, [MERGE_ADVISORY_LOCK_KEY])
    }

    // 2. Re-read pending contracts and drafts under the lock
    const pendingContracts = await tx.query<{
      id: string
      code: string
      title: string
      original_contract_number: string | null
      version: number
    }>(
      `SELECT id, code, title, original_contract_number, version
       FROM folio.contracts
       WHERE original_contract_number IS NOT NULL
       ORDER BY code ASC`,
    )

    const editingDrafts = hasDraftsTable
      ? await tx.query<{
          id: string
          title: string
          payload: unknown
          version: number
        }>(
          `SELECT id, title, payload, version
           FROM folio.contract_drafts
           WHERE status = 'editing'`,
        )
      : { rows: [] }

    const pendingDrafts = editingDrafts.rows.filter(
      (row) => isPlainObject(row.payload) && Object.prototype.hasOwnProperty.call(row.payload, 'originalContractNumber'),
    )

    if (pendingContracts.rows.length === 0 && pendingDrafts.length === 0) {
      return summary
    }

    const updatedContractIds: Array<{ id: string; code: string; title: string }> = []
    summary.scannedContracts = pendingContracts.rows.length

    for (const row of pendingContracts.rows) {
      const trimmedOrig = row.original_contract_number?.trim() ?? ''
      if (!trimmedOrig) {
        await tx.query(
          `UPDATE folio.contracts
           SET original_contract_number = NULL
           WHERE id = $1 AND original_contract_number IS NOT NULL`,
          [row.id],
        )
        continue
      }

      const merged = mergeOriginalContractNumberIntoTitle(
        row.title,
        trimmedOrig,
        row.code,
        { keepTitleOnConflict: options?.keepTitleOnConflict ?? true },
      )
      if (merged.category === 'C_conflict' && (options?.keepTitleOnConflict ?? true)) {
        summary.conflictContractsKeptTitle.push(row.code)
      }

      const nextVersion = Number(row.version ?? 1) + 1
      const fieldChanges: Array<{ field: string; before: unknown; after: unknown }> = []
      if (merged.mergedTitle !== row.title) {
        fieldChanges.push({ field: 'title', before: row.title, after: merged.mergedTitle })
      }
      fieldChanges.push({
        field: 'originalContractNumber',
        before: trimmedOrig,
        after: null,
      })

      // Write audit snapshot before mutating the contract row inside the same transaction;
      // any failure aborts and rolls back the entire transaction.
      await tx.query(
        `INSERT INTO folio.record_changes (
          id, record_id, kind, code, label, version, action,
          origin_system, origin_app, actor_auth_user_id, actor_display_name,
          occurred_at, field_changes, evidence
        ) VALUES ($1, $2, 'contracts', $3, $4, $5, 'update', 'folio', 'core_db_migration', NULL, 'system', now(), $6::jsonb, $7::jsonb)`,
        [
          crypto.randomUUID(),
          row.id,
          row.code,
          merged.mergedTitle,
          nextVersion,
          JSON.stringify(fieldChanges),
          JSON.stringify({
            migration: 'merge_original_contract_number_into_title',
            category: merged.category,
            titleBefore: row.title,
            originalContractNumberBefore: trimmedOrig,
            titleAfter: merged.mergedTitle,
          }),
        ],
      )

      const updateRes = await tx.query(
        `UPDATE folio.contracts
         SET title = $2,
             original_contract_number = NULL,
             version = $3,
             updated_at = now()
         WHERE id = $1 AND original_contract_number IS NOT NULL`,
        [row.id, merged.mergedTitle, nextVersion],
      )
      if (!updateRes.rowCount) continue

      summary.mergedContracts += 1
      updatedContractIds.push({ id: row.id, code: row.code, title: merged.mergedTitle })
    }

    for (const draft of pendingDrafts) {
      const payloadObj = isPlainObject(draft.payload) ? { ...draft.payload } : {}
      const draftOrig =
        typeof payloadObj.originalContractNumber === 'string' ? payloadObj.originalContractNumber : ''
      const draftTitle = typeof payloadObj.title === 'string' ? payloadObj.title : draft.title
      const merged = mergeOriginalContractNumberIntoTitle(draftTitle, draftOrig, '', {
        keepTitleOnConflict: options?.keepTitleOnConflict ?? true,
      })
      delete payloadObj.originalContractNumber
      const nextDraftTitle = merged.mergedTitle
      payloadObj.title = nextDraftTitle

      const draftUpdateRes = await tx.query(
        `UPDATE folio.contract_drafts
         SET title = $2,
             payload = $3::jsonb,
             version = version + 1,
             updated_at = now()
         WHERE id = $1 AND status = 'editing' AND version = $4`,
        [draft.id, nextDraftTitle, JSON.stringify(payloadObj), draft.version],
      )
      if (draftUpdateRes.rowCount) {
        summary.updatedDrafts += 1
      }
    }

    if (updatedContractIds.length > 0 && hasLegalContracts) {
      for (const item of updatedContractIds) {
        const nextTitle = item.title.trim() || item.code
        const linkedRows = (
          await tx.query<{ id: string; status: string }>(
            `SELECT id, status FROM public.legal_contracts WHERE folio_contract_id = $1`,
            [item.id],
          )
        ).rows
        for (const lc of linkedRows) {
          let isLocked = lc.status === 'terminated'
          if (!isLocked && hasSettlementLockCheck) {
            const lockedRes = await tx.query(
              `SELECT 1 FROM public.settlement_periods WHERE legal_contract_id = $1 AND status = 'confirmed' LIMIT 1`,
              [lc.id],
            )
            isLocked = Boolean(lockedRes.rowCount)
          }
          const res = isLocked
            ? await tx.query(`UPDATE public.legal_contracts SET title = $2, updated_at = now() WHERE id = $1`, [
                lc.id,
                nextTitle,
              ])
            : await tx.query(
                `UPDATE public.legal_contracts SET title = $2, contract_number = $2, updated_at = now() WHERE id = $1`,
                [lc.id, nextTitle],
              )
          summary.syncedRicherContracts += Number(res.rowCount ?? 0)
        }
      }
    }

    return summary
  })
}
