import { randomUUID } from 'node:crypto'
import type { Pool, QueryResultRow } from 'pg'
import {
  inspectBusinessCostFinanceLock,
  isExecutionMonthLocked,
  safeCoreTableColumns,
  safeCoreTableExists,
} from './businessCosts.js'
import {
  acquireFileStorageLocks,
  enqueueFileCleanupJob,
  restoreFolioContract,
} from './contractDeletion.js'
import { acquireAdvisoryXactLock, type Queryable } from './sequences.js'

export const PACTA_ORDER_RETENTION_DAYS = 30

export type PactaBatchRestoreMode =
  | 'default'
  | 'restore_with_contracts'
  | 'restore_as_pending_attribution'

export interface MissingOrderContractInfo {
  contractId: string | null
  code: string
  title: string | null
  state: 'in_recycle_bin' | 'purged_or_expired'
  canRestore: boolean
}

export type SoftDeletePactaBatchResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'blocked'; batchId: string; batchCode: string; reason: string }
  | {
      outcome: 'already_deleted'
      batchId: string
      batchCode: string
      deletedAt: string
      purgeAt: string
    }
  | {
      outcome: 'deleted'
      batchId: string
      batchCode: string
      deletedAt: string
      purgeAt: string
    }

export type RestorePactaBatchResult =
  | { outcome: 'not_found' }
  | { outcome: 'expired' }
  | { outcome: 'already_restored'; batchId: string; batchCode: string }
  | {
      outcome: 'contracts_missing'
      batchId: string
      batchCode: string
      missingContracts: MissingOrderContractInfo[]
    }
  | {
      outcome: 'restored'
      batchId: string
      batchCode: string
      restoredContractIds: string[]
      detachedToPendingAttribution: boolean
      clearedDuplicateSourceExportKey: boolean
    }

export type PurgeSinglePactaBatchResult =
  | { outcome: 'not_found' }
  | { outcome: 'not_deleted' }
  | { outcome: 'not_expired' }
  | { outcome: 'blocked'; reason: string }
  | { outcome: 'purged'; enqueuedFiles: number }

export interface PurgePactaBatchesBatchResult {
  requested: number
  purged: number
  skippedChanged: number
  enqueuedFiles: number
}

export interface PurgeExpiredPactaBatchesResult {
  scanned: number
  purged: number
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
  return safeCoreTableExists(client, schema, tableName)
}

async function hasColumn(client: Queryable, table: string, column: string): Promise<boolean> {
  return client
    .query(`SELECT ${column} FROM ${table} LIMIT 0`)
    .then(() => true)
    .catch(() => false)
}

async function collectBatchSubIds(
  client: Queryable,
  batchId: string,
): Promise<{ lineIds: string[]; vehicleGroupIds: string[] }> {
  const lineIds = (
    await client.query<QueryResultRow & { id: string }>(
      `SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`,
      [batchId],
    )
  ).rows.map((r) => r.id)

  const vehicleGroupIds = (
    await client.query<QueryResultRow & { id: string }>(
      `SELECT id FROM pacta.vehicle_groups WHERE dispatch_batch_id = $1`,
      [batchId],
    )
  ).rows.map((r) => r.id)

  return { lineIds, vehicleGroupIds }
}

async function findRicherExecutionIdsForBatch(
  client: Queryable,
  lineIds: string[],
  vehicleGroupIds: string[],
): Promise<string[]> {
  if (!(await hasTable(client, 'public', 'executions'))) return []
  const ids = new Set<string>()
  if (lineIds.length > 0 && (await hasColumn(client, 'public.executions', 'pacta_fulfillment_line_id'))) {
    const ph = lineIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { id: string }>(
        `SELECT id FROM public.executions WHERE pacta_fulfillment_line_id IN (${ph})`,
        lineIds,
      )
    ).rows
    for (const r of rows) ids.add(r.id)
  }
  if (vehicleGroupIds.length > 0 && (await hasColumn(client, 'public.executions', 'pacta_vehicle_group_id'))) {
    const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { id: string }>(
        `SELECT id FROM public.executions WHERE pacta_vehicle_group_id IN (${ph})`,
        vehicleGroupIds,
      )
    ).rows
    for (const r of rows) ids.add(r.id)
  }
  return [...ids]
}

interface RelatedBatchBusinessCost {
  id: string
  deletedAt: string | null
  deletedReason: string | null
  isSharedAcrossBatches: boolean
}

async function collectRelatedBusinessCostsForBatch(
  client: Queryable,
  batchId: string,
  lineIds: string[],
  vehicleGroupIds: string[],
  execIds: string[],
): Promise<RelatedBatchBusinessCost[]> {
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_items'))) return []
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const costIds = new Set<string>()

  if (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')) {
    const conds: string[] = ['dispatch_batch_id = $1']
    const params: unknown[] = [batchId]
    if (lineIds.length > 0) {
      const ph = lineIds.map((_, i) => `$${params.length + i + 1}`).join(', ')
      conds.push(`fulfillment_line_id IN (${ph})`)
      params.push(...lineIds)
    }
    if (execIds.length > 0) {
      const ph = execIds.map((_, i) => `$${params.length + i + 1}`).join(', ')
      conds.push(`legacy_execution_id IN (${ph})`)
      params.push(...execIds)
    }
    const rows = (
      await client.query<QueryResultRow & { cost_item_id: string }>(
        `SELECT DISTINCT cost_item_id
         FROM public.other_cost_order_allocations
         WHERE ${conds.join(' OR ')}`,
        params,
      )
    ).rows
    for (const r of rows) costIds.add(String(r.cost_item_id))
  }

  if (await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')) {
    const conds: string[] = ['dispatch_batch_id = $1']
    const params: unknown[] = [batchId]
    if (lineIds.length > 0) {
      const ph = lineIds.map((_, i) => `$${params.length + i + 1}`).join(', ')
      conds.push(`fulfillment_line_id IN (${ph})`)
      params.push(...lineIds)
    }
    if (execIds.length > 0) {
      const ph = execIds.map((_, i) => `$${params.length + i + 1}`).join(', ')
      conds.push(`execution_id IN (${ph})`)
      params.push(...execIds)
    }
    const rows = (
      await client.query<QueryResultRow & { cost_item_id: string }>(
        `SELECT DISTINCT cost_item_id
         FROM public.other_cost_allocation_ledger
         WHERE ${conds.join(' OR ')}`,
        params,
      )
    ).rows
    for (const r of rows) costIds.add(String(r.cost_item_id))
  }

  if (vehicleGroupIds.length > 0 && itemCols.has('legacy_vehicle_group_id')) {
    const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { id: string }>(
        `SELECT id FROM public.other_cost_items WHERE legacy_vehicle_group_id IN (${ph})`,
        vehicleGroupIds,
      )
    ).rows
    for (const r of rows) costIds.add(String(r.id))
  }

  if (execIds.length > 0 && itemCols.has('legacy_execution_id')) {
    const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { id: string }>(
        `SELECT id FROM public.other_cost_items WHERE legacy_execution_id IN (${ph})`,
        execIds,
      )
    ).rows
    for (const r of rows) costIds.add(String(r.id))
  }

  if (costIds.size === 0) return []
  const ids = [...costIds]
  const cPh = ids.map((_, i) => `$${i + 1}`).join(', ')
  const items = (
    await client.query<
      QueryResultRow & {
        id: string
        deleted_at?: Date | string | null
        deleted_reason?: string | null
        external_shared_tonnage?: string | number | null
      }
    >(
      `SELECT id
              ${itemCols.has('deleted_at') ? ', deleted_at' : ''}
              ${itemCols.has('deleted_reason') ? ', deleted_reason' : ''}
              ${itemCols.has('external_shared_tonnage') ? ', external_shared_tonnage' : ''}
       FROM public.other_cost_items
       WHERE id IN (${cPh})`,
      ids,
    )
  ).rows

  const lineIdSet = new Set(lineIds)
  const execIdSet = new Set(execIds)
  const allocsByCost = new Map<
    string,
    Array<{ dispatch_batch_id: string | null; fulfillment_line_id: string | null; legacy_execution_id: string | null }>
  >()
  if (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')) {
    const allocRows = (
      await client.query<
        QueryResultRow & {
          cost_item_id: string
          dispatch_batch_id: string | null
          fulfillment_line_id: string | null
          legacy_execution_id: string | null
        }
      >(
        `SELECT cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id
         FROM public.other_cost_order_allocations
         WHERE cost_item_id IN (${cPh})`,
        ids,
      )
    ).rows
    for (const r of allocRows) {
      const list = allocsByCost.get(r.cost_item_id) ?? []
      list.push(r)
      allocsByCost.set(r.cost_item_id, list)
    }
  }

  const ledgerByCost = new Map<
    string,
    Array<{ dispatch_batch_id: string | null; fulfillment_line_id: string | null; execution_id: string | null }>
  >()
  if (await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')) {
    const ledgerRows = (
      await client.query<
        QueryResultRow & {
          cost_item_id: string
          dispatch_batch_id: string | null
          fulfillment_line_id: string | null
          execution_id: string | null
        }
      >(
        `SELECT cost_item_id, dispatch_batch_id, fulfillment_line_id, execution_id
         FROM public.other_cost_allocation_ledger
         WHERE cost_item_id IN (${cPh})`,
        ids,
      )
    ).rows
    for (const r of ledgerRows) {
      const list = ledgerByCost.get(r.cost_item_id) ?? []
      list.push(r)
      ledgerByCost.set(r.cost_item_id, list)
    }
  }

  const results: RelatedBatchBusinessCost[] = []
  for (const item of items) {
    const allocs = allocsByCost.get(item.id) ?? []
    const ledgerEntries = ledgerByCost.get(item.id) ?? []
    let isSharedAcrossBatches = Number(item.external_shared_tonnage ?? 0) > 0
    if (!isSharedAcrossBatches) {
      for (const a of allocs) {
        if (a.dispatch_batch_id && a.dispatch_batch_id !== batchId) {
          isSharedAcrossBatches = true
          break
        }
        if (a.fulfillment_line_id && !lineIdSet.has(a.fulfillment_line_id)) {
          isSharedAcrossBatches = true
          break
        }
        if (!a.dispatch_batch_id && !a.fulfillment_line_id && a.legacy_execution_id && !execIdSet.has(a.legacy_execution_id)) {
          isSharedAcrossBatches = true
          break
        }
      }
    }
    // Hard Constraint #5: Also inspect ALL historical allocation ledger rows!
    // If this cost item EVER belonged to another batch/line/execution (e.g. shared A+B then reallocated to B),
    // deleting or purging B MUST NOT soft-delete the cost item or wipe A's historical ledger & reversal rows!
    if (!isSharedAcrossBatches) {
      for (const l of ledgerEntries) {
        if (l.dispatch_batch_id && l.dispatch_batch_id !== batchId) {
          isSharedAcrossBatches = true
          break
        }
        if (l.fulfillment_line_id && !lineIdSet.has(l.fulfillment_line_id)) {
          isSharedAcrossBatches = true
          break
        }
        if (l.execution_id && !execIdSet.has(l.execution_id)) {
          isSharedAcrossBatches = true
          break
        }
      }
    }
    results.push({
      id: item.id,
      deletedAt: item.deleted_at ? toIso(item.deleted_at) : null,
      deletedReason: item.deleted_reason ?? null,
      isSharedAcrossBatches,
    })
  }
  return results
}

async function hideRicherDerivedRowsForBatch(
  client: Queryable,
  batchId: string,
  reason: 'batch_recycle_bin' | 'batch_cancelled',
): Promise<void> {
  const { lineIds, vehicleGroupIds } = await collectBatchSubIds(client, batchId)
  const execIds = await findRicherExecutionIdsForBatch(client, lineIds, vehicleGroupIds)

  if (execIds.length > 0 && (await hasColumn(client, 'public.executions', 'deleted_at'))) {
    const ph = execIds.map((_, i) => `$${i + 2}`).join(', ')
    await client.query(
      `UPDATE public.executions
       SET deleted_at = now(), deleted_reason = $1
       WHERE id IN (${ph}) AND deleted_at IS NULL`,
      [reason, ...execIds],
    )

    if (
      (await hasTable(client, 'public', 'contract_amount_items')) &&
      (await hasColumn(client, 'public.contract_amount_items', 'deleted_at'))
    ) {
      await client.query(
        `UPDATE public.contract_amount_items
         SET deleted_at = now(), deleted_reason = $1
         WHERE execution_id IN (${ph}) AND deleted_at IS NULL`,
        [reason, ...execIds],
      )
    }
  }

  if (
    vehicleGroupIds.length > 0 &&
    (await hasTable(client, 'public', 'freight_orders')) &&
    (await hasColumn(client, 'public.freight_orders', 'deleted_at')) &&
    (await hasColumn(client, 'public.freight_orders', 'pacta_vehicle_group_id'))
  ) {
    const ph = vehicleGroupIds.map((_, i) => `$${i + 2}`).join(', ')
    await client.query(
      `UPDATE public.freight_orders
       SET deleted_at = now(), deleted_reason = $1
       WHERE pacta_vehicle_group_id IN (${ph}) AND deleted_at IS NULL`,
      [reason, ...vehicleGroupIds],
    )
  }

  // Soft-delete only batch-exclusive, non-shared business costs (never touch cross-batch shared costs)
  const relatedCosts = await collectRelatedBusinessCostsForBatch(client, batchId, lineIds, vehicleGroupIds, execIds)
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  if (relatedCosts.length > 0 && itemCols.has('deleted_at') && itemCols.has('deleted_reason')) {
    const exclusiveActiveIds = relatedCosts
      .filter((c) => !c.deletedAt && !c.isSharedAcrossBatches)
      .map((c) => c.id)
    if (exclusiveActiveIds.length > 0) {
      const ph = exclusiveActiveIds.map((_, i) => `$${i + 2}`).join(', ')
      await client.query(
        `UPDATE public.other_cost_items
         SET deleted_at = now(), deleted_reason = $1
         WHERE id IN (${ph}) AND deleted_at IS NULL`,
        [reason, ...exclusiveActiveIds],
      )
    }
  }
}

/**
 * Hides Richer derived rows (`executions`, `freight_orders`, `contract_amount_items`) when a Pacta
 * dispatch batch is cancelled so cancelled batches never leave stale executions behind.
 */
export async function hideRicherDerivedRowsForCancelledBatch(
  client: Queryable,
  batchId: string,
): Promise<void> {
  await hideRicherDerivedRowsForBatch(client, batchId, 'batch_cancelled')
}

async function restoreRicherDerivedRowsForBatch(
  client: Queryable,
  batchId: string,
  fulfillmentStatus: string,
): Promise<void> {
  // Never resurrect derived rows for batches that were already cancelled before soft-delete
  if (fulfillmentStatus === 'cancelled') return

  const { lineIds, vehicleGroupIds } = await collectBatchSubIds(client, batchId)
  const execIds = await findRicherExecutionIdsForBatch(client, lineIds, vehicleGroupIds)

  if (execIds.length > 0 && (await hasColumn(client, 'public.executions', 'deleted_at'))) {
    const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
    await client.query(
      `UPDATE public.executions
       SET deleted_at = NULL, deleted_reason = NULL
       WHERE id IN (${ph}) AND deleted_reason = 'batch_recycle_bin'`,
      execIds,
    )

    if (
      (await hasTable(client, 'public', 'contract_amount_items')) &&
      (await hasColumn(client, 'public.contract_amount_items', 'deleted_at'))
    ) {
      await client.query(
        `UPDATE public.contract_amount_items
         SET deleted_at = NULL, deleted_reason = NULL
         WHERE execution_id IN (${ph}) AND deleted_reason = 'batch_recycle_bin'`,
        execIds,
      )
    }
  }

  if (
    vehicleGroupIds.length > 0 &&
    (await hasTable(client, 'public', 'freight_orders')) &&
    (await hasColumn(client, 'public.freight_orders', 'deleted_at')) &&
    (await hasColumn(client, 'public.freight_orders', 'pacta_vehicle_group_id'))
  ) {
    const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
    await client.query(
      `UPDATE public.freight_orders
       SET deleted_at = NULL, deleted_reason = NULL
       WHERE pacta_vehicle_group_id IN (${ph}) AND deleted_reason = 'batch_recycle_bin'`,
      vehicleGroupIds,
    )
  }

  const relatedCosts = await collectRelatedBusinessCostsForBatch(client, batchId, lineIds, vehicleGroupIds, execIds)
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  if (relatedCosts.length > 0 && itemCols.has('deleted_at') && itemCols.has('deleted_reason')) {
    const restorableIds = relatedCosts
      .filter((c) => c.deletedReason === 'batch_recycle_bin' && !c.isSharedAcrossBatches)
      .map((c) => c.id)
    if (restorableIds.length > 0) {
      const ph = restorableIds.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `UPDATE public.other_cost_items
         SET deleted_at = NULL, deleted_reason = NULL
         WHERE id IN (${ph}) AND deleted_reason = 'batch_recycle_bin'`,
        restorableIds,
      )
    }
  }
}

async function purgeRicherDerivedRowsForBatch(
  client: Queryable,
  batchId: string,
  lineIds: string[],
  vehicleGroupIds: string[],
  onlyRecycleBin = false,
): Promise<void> {
  const execIds = await findRicherExecutionIdsForBatch(client, lineIds, vehicleGroupIds)
  const relatedCosts = await collectRelatedBusinessCostsForBatch(client, batchId, lineIds, vehicleGroupIds, execIds)

  // Clean batch-exclusive, non-shared business costs before deleting executions
  if (relatedCosts.length > 0) {
    const hasLedger = await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')
    const hasOrderAllocs = await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')
    const hasContracts = await safeCoreTableExists(client, 'public', 'other_cost_contracts')
    const hasEntries = await safeCoreTableExists(client, 'public', 'other_cost_entries')

    for (const cost of relatedCosts) {
      if (cost.isSharedAcrossBatches) continue
      if (onlyRecycleBin && cost.deletedReason !== 'batch_recycle_bin') continue
      const lock = await inspectBusinessCostFinanceLock(client, cost.id)
      if (lock.locked) continue

      if (hasLedger) {
        await client.query(`DELETE FROM public.other_cost_allocation_ledger WHERE cost_item_id = $1`, [cost.id])
      }
      if (hasOrderAllocs) {
        await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id = $1`, [cost.id])
      }
      if (hasContracts) {
        await client.query(`DELETE FROM public.other_cost_contracts WHERE cost_item_id = $1`, [cost.id])
      }
      if (hasEntries) {
        await client.query(`DELETE FROM public.other_cost_entries WHERE cost_item_id = $1`, [cost.id])
      }
      await client.query(`DELETE FROM public.other_cost_items WHERE id = $1`, [cost.id])
    }
  }

  if (execIds.length > 0) {
    let targetExecIds = execIds
    if (onlyRecycleBin && (await hasColumn(client, 'public.executions', 'deleted_reason'))) {
      const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
      targetExecIds = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.executions WHERE id IN (${ph}) AND deleted_reason = 'batch_recycle_bin'`,
          execIds,
        )
      ).rows.map((r) => r.id)
    }

    // Hard Constraint #5: Never physically delete executions still anchored by preserved cross-batch cost ledgers/allocations
    if (targetExecIds.length > 0) {
      const anchoredExecIds = new Set<string>()
      const tPh = targetExecIds.map((_, i) => `$${i + 1}`).join(', ')
      if (await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')) {
        const rows = (
          await client.query<QueryResultRow & { execution_id: string }>(
            `SELECT DISTINCT execution_id FROM public.other_cost_allocation_ledger WHERE execution_id IN (${tPh})`,
            targetExecIds,
          )
        ).rows
        for (const r of rows) anchoredExecIds.add(String(r.execution_id))
      }
      if (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')) {
        const rows = (
          await client.query<QueryResultRow & { legacy_execution_id: string }>(
            `SELECT DISTINCT legacy_execution_id FROM public.other_cost_order_allocations WHERE legacy_execution_id IN (${tPh})`,
            targetExecIds,
          )
        ).rows
        for (const r of rows) anchoredExecIds.add(String(r.legacy_execution_id))
      }
      if (anchoredExecIds.size > 0) {
        targetExecIds = targetExecIds.filter((id) => !anchoredExecIds.has(id))
      }
    }

    if (targetExecIds.length > 0) {
      const ph = targetExecIds.map((_, i) => `$${i + 1}`).join(', ')
      if (await hasTable(client, 'public', 'settlement_lines')) {
        await client.query(`DELETE FROM public.settlement_lines WHERE execution_id IN (${ph})`, targetExecIds)
      }
      if (await hasTable(client, 'public', 'adjustments')) {
        await client.query(`DELETE FROM public.adjustments WHERE execution_id IN (${ph})`, targetExecIds)
      }
      if (await hasTable(client, 'public', 'contract_amount_items')) {
        await client.query(`DELETE FROM public.contract_amount_items WHERE execution_id IN (${ph})`, targetExecIds)
      }
      if (await hasTable(client, 'public', 'profit_snapshots')) {
        await client.query(`DELETE FROM public.profit_snapshots WHERE execution_id IN (${ph})`, targetExecIds)
      }
      if (await hasTable(client, 'public', 'freight_allocations')) {
        await client.query(`DELETE FROM public.freight_allocations WHERE execution_id IN (${ph})`, targetExecIds)
      }
      await client.query(`DELETE FROM public.executions WHERE id IN (${ph})`, targetExecIds)
    }
  }

  if (
    !onlyRecycleBin &&
    vehicleGroupIds.length > 0 &&
    (await hasTable(client, 'public', 'freight_orders')) &&
    (await hasColumn(client, 'public.freight_orders', 'pacta_vehicle_group_id'))
  ) {
    const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
    const freightIds = (
      await client.query<QueryResultRow & { id: string }>(
        `SELECT id FROM public.freight_orders WHERE pacta_vehicle_group_id IN (${ph})`,
        vehicleGroupIds,
      )
    ).rows.map((r) => r.id)
    if (freightIds.length > 0) {
      const fPh = freightIds.map((_, i) => `$${i + 1}`).join(', ')
      if (await hasTable(client, 'public', 'freight_allocations')) {
        await client.query(`DELETE FROM public.freight_allocations WHERE freight_order_id IN (${fPh})`, freightIds)
      }
      await client.query(`DELETE FROM public.freight_orders WHERE id IN (${fPh})`, freightIds)
    }
  }
}

const FINANCE_LOCK_BLOCK_MESSAGE =
  '该订单已进入财务对账或开票核销流程，如需变更请联系财务先在 Richer 解除对应关联或重开对账单'

/**
 * Checks whether a Pacta dispatch batch (or any of its fulfillment lines / vehicle groups)
 * is financially locked by Richer AR/AP, legacy confirmed settlements, or active invoice submissions.
 * Always returns a zero-amount redacted reason when blocked.
 */
export async function inspectDispatchBatchFinanceLock(
  client: Queryable,
  batchId: string,
): Promise<{ locked: boolean; reason: string | null }> {
  const { lineIds, vehicleGroupIds } = await collectBatchSubIds(client, batchId)

  // 1. Check zero-amount Pacta finance micro-status projection table
  if (await hasTable(client, 'pacta', 'order_finance_status_projections')) {
    if (lineIds.length > 0) {
      const ph = lineIds.map((_, i) => `$${i + 1}`).join(', ')
      const row = await client
        .query(
          `SELECT 1 FROM pacta.order_finance_status_projections
           WHERE target_kind = 'fulfillment_line' AND target_id IN (${ph}) AND is_locked = true
           LIMIT 1`,
          lineIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (row.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
    if (vehicleGroupIds.length > 0) {
      const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
      const row = await client
        .query(
          `SELECT 1 FROM pacta.order_finance_status_projections
           WHERE target_kind = 'vehicle_group' AND target_id IN (${ph}) AND is_locked = true
           LIMIT 1`,
          vehicleGroupIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (row.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
  }

  // 2. Check active Pacta invoice submissions referencing this batch, its lines, or vehicle groups
  if (await hasTable(client, 'pacta', 'invoice_submission_links')) {
    const batchSub = await client
      .query(
        `SELECT 1 FROM pacta.invoice_submission_links l
         JOIN pacta.invoice_submissions s ON s.id = l.submission_id
         WHERE l.link_kind = 'dispatch_batch' AND l.target_id = $1 AND s.is_active_submission = true
         LIMIT 1`,
        [batchId],
      )
      .catch(() => ({ rowCount: 0 }))
    if (batchSub.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }

    if (lineIds.length > 0) {
      const ph = lineIds.map((_, i) => `$${i + 1}`).join(', ')
      const lineSub = await client
        .query(
          `SELECT 1 FROM pacta.invoice_submission_links l
           JOIN pacta.invoice_submissions s ON s.id = l.submission_id
           WHERE l.link_kind = 'fulfillment_line' AND l.target_id IN (${ph}) AND s.is_active_submission = true
           LIMIT 1`,
          lineIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (lineSub.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
    if (vehicleGroupIds.length > 0) {
      const ph = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
      const vgSub = await client
        .query(
          `SELECT 1 FROM pacta.invoice_submission_links l
           JOIN pacta.invoice_submissions s ON s.id = l.submission_id
           WHERE l.link_kind = 'vehicle_group' AND l.target_id IN (${ph}) AND s.is_active_submission = true
           LIMIT 1`,
          vehicleGroupIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (vgSub.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
  }

  // 3. Check Richer AR/AP ledger and legacy confirmed settlement locks on derived executions / freight orders
  const execIds = await findRicherExecutionIdsForBatch(client, lineIds, vehicleGroupIds)
  if (execIds.length > 0) {
    const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
    if (await hasTable(client, 'public', 'ar_ap_statement_lines')) {
      const stmtRow = await client
        .query(
          `SELECT 1 FROM public.ar_ap_statement_lines
           WHERE is_active_head = true
             AND source_type IN ('execution_sale', 'execution_purchase')
             AND source_id IN (${ph})
           LIMIT 1`,
          execIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (stmtRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
    if (await hasTable(client, 'public', 'ar_ap_invoice_allocations')) {
      const invRow = await client
        .query(
          `SELECT 1 FROM public.ar_ap_invoice_allocations
           WHERE is_active = true
             AND source_type IN ('execution_sale', 'execution_purchase')
             AND source_id IN (${ph})
           LIMIT 1`,
          execIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (invRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
    if (await hasTable(client, 'public', 'ar_ap_payment_allocations')) {
      const payRow = await client
        .query(
          `SELECT 1 FROM public.ar_ap_payment_allocations
           WHERE is_active = true
             AND source_type IN ('execution_sale', 'execution_purchase')
             AND source_id IN (${ph})
           LIMIT 1`,
          execIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (payRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
    if (await hasTable(client, 'public', 'settlement_lines')) {
      const legacyRow = await client
        .query(
          `SELECT 1 FROM public.settlement_lines sl
           JOIN public.settlement_revisions sr ON sr.id = sl.revision_id
           JOIN public.settlement_periods sp ON sp.id = sr.period_id
           WHERE sl.execution_id IN (${ph}) AND sp.status = 'confirmed'
           LIMIT 1`,
          execIds,
        )
        .catch(() => ({ rowCount: 0 }))
      if (legacyRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }
  }

  if (
    vehicleGroupIds.length > 0 &&
    (await hasTable(client, 'public', 'freight_orders')) &&
    (await hasColumn(client, 'public.freight_orders', 'pacta_vehicle_group_id'))
  ) {
    const vPh = vehicleGroupIds.map((_, i) => `$${i + 1}`).join(', ')
    const freightIds = (
      await client
        .query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.freight_orders WHERE pacta_vehicle_group_id IN (${vPh})`,
          vehicleGroupIds,
        )
        .catch(() => ({ rows: [] as Array<{ id: string }> }))
    ).rows.map((r) => r.id)
    if (freightIds.length > 0) {
      const fPh = freightIds.map((_, i) => `$${i + 1}`).join(', ')
      if (await hasTable(client, 'public', 'ar_ap_statement_lines')) {
        const row = await client
          .query(
            `SELECT 1 FROM public.ar_ap_statement_lines
             WHERE is_active_head = true AND source_type = 'freight_order' AND source_id IN (${fPh})
             LIMIT 1`,
            freightIds,
          )
          .catch(() => ({ rowCount: 0 }))
        if (row.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
      }
      if (await hasTable(client, 'public', 'ar_ap_invoice_allocations')) {
        const row = await client
          .query(
            `SELECT 1 FROM public.ar_ap_invoice_allocations
             WHERE is_active = true AND source_type = 'freight_order' AND source_id IN (${fPh})
             LIMIT 1`,
            freightIds,
          )
          .catch(() => ({ rowCount: 0 }))
        if (row.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
      }
      if (await hasTable(client, 'public', 'ar_ap_payment_allocations')) {
        const row = await client
          .query(
            `SELECT 1 FROM public.ar_ap_payment_allocations
             WHERE is_active = true AND source_type = 'freight_order' AND source_id IN (${fPh})
             LIMIT 1`,
            freightIds,
          )
          .catch(() => ({ rowCount: 0 }))
        if (row.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
      }
    }
  }

  // 4. Hard Constraint #5: Execution-level check for locked accounting/verified periods,
  //    cross-batch shared business cost allocations, and historical finance references on unified business costs.
  if (execIds.length > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
    const execCols = await safeCoreTableColumns(client, 'public', 'executions')
    const hasLegalContracts = await safeCoreTableExists(client, 'public', 'legal_contracts')
    if (execCols.has('execution_date')) {
      const ePh = execIds.map((_, i) => `$${i + 1}`).join(', ')
      const selectCols = [
        'e.id',
        execCols.has('deal_id') ? 'e.deal_id' : 'NULL::text AS deal_id',
        execCols.has('purchase_contract_id') ? 'e.purchase_contract_id' : 'NULL::text AS purchase_contract_id',
        execCols.has('sale_contract_id') ? 'e.sale_contract_id' : 'NULL::text AS sale_contract_id',
        'e.execution_date',
        hasLegalContracts && execCols.has('sale_contract_id') && execCols.has('purchase_contract_id')
          ? `COALESCE(sc.currency, pc.currency, 'CNY') AS currency`
          : `'CNY'::text AS currency`,
      ]
      const joinClause =
        hasLegalContracts && execCols.has('sale_contract_id') && execCols.has('purchase_contract_id')
          ? `LEFT JOIN public.legal_contracts sc ON sc.id = e.sale_contract_id
             LEFT JOIN public.legal_contracts pc ON pc.id = e.purchase_contract_id`
          : ''
      const execRows = (
        await client.query<
          QueryResultRow & {
            id: string
            deal_id: string | null
            purchase_contract_id: string | null
            sale_contract_id: string | null
            execution_date: string | Date
            currency: string | null
          }
        >(
          `SELECT ${selectCols.join(', ')}
           FROM public.executions e
           ${joinClause}
           WHERE e.id IN (${ePh})`,
          execIds,
        )
      ).rows
      for (const ex of execRows) {
        if (!ex.execution_date) continue
        const execDateStr =
          ex.execution_date instanceof Date ? ex.execution_date.toISOString().slice(0, 10) : String(ex.execution_date).slice(0, 10)
        const lockedMonth = await isExecutionMonthLocked(client, {
          executionId: ex.id,
          dealId: ex.deal_id ?? null,
          purchaseContractId: ex.purchase_contract_id ?? null,
          saleContractId: ex.sale_contract_id ?? null,
          executionDate: execDateStr,
          currency: ex.currency ?? 'CNY',
        })
        if (lockedMonth) {
          return {
            locked: true,
            reason: '该订单已进入已关账期或已核实利润月份，禁止删除或清理',
          }
        }
      }
    }
  }

  const relatedCosts = await collectRelatedBusinessCostsForBatch(client, batchId, lineIds, vehicleGroupIds, execIds)
  if (relatedCosts.length > 0) {
    const costIds = relatedCosts.map((c) => c.id)
    const cPh = costIds.map((_, i) => `$${i + 1}`).join(', ')

    if (await safeCoreTableExists(client, 'pacta', 'order_finance_status_projections')) {
      const projRow = await client.query(
        `SELECT 1 FROM pacta.order_finance_status_projections
         WHERE target_kind = 'other_cost_item' AND target_id IN (${cPh}) AND is_locked = true
         LIMIT 1`,
        costIds,
      )
      if (projRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }

    if (await safeCoreTableExists(client, 'pacta', 'invoice_submission_links')) {
      const subRow = await client.query(
        `SELECT 1 FROM pacta.invoice_submission_links l
         JOIN pacta.invoice_submissions s ON s.id = l.submission_id
         WHERE l.link_kind = 'other_cost_item' AND l.target_id IN (${cPh}) AND s.is_active_submission = true
         LIMIT 1`,
        costIds,
      )
      if (subRow.rowCount) return { locked: true, reason: FINANCE_LOCK_BLOCK_MESSAGE }
    }

    for (const cost of relatedCosts) {
      if (!cost.deletedAt && cost.isSharedAcrossBatches) {
        return {
          locked: true,
          reason: '该订单关联跨单共享分摊的业务费用，请先在业务费用中移除本订单并重算剩余分摊后再删除',
        }
      }
      const lock = await inspectBusinessCostFinanceLock(client, cost.id)
      if (lock.locked) {
        return {
          locked: true,
          reason: lock.reason ?? FINANCE_LOCK_BLOCK_MESSAGE,
        }
      }
    }
  }

  return { locked: false, reason: null }
}

/**
 * Soft-deletes a Pacta dispatch batch into the 30-day recycle bin.
 * Enforces finance lock checks under the shared `pacta:batch-lifecycle:<batchId>` lock.
 */
export async function softDeletePactaDispatchBatch(
  poolOrClient: Queryable,
  input: {
    id: string
    actorAuthUserId: string
    actorDisplayName?: string | null
  },
): Promise<SoftDeletePactaBatchResult> {
  return withOptionalTransaction(poolOrClient, async (client) => {
    await acquireAdvisoryXactLock(client, `pacta:batch-lifecycle:${input.id}`)

    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          fulfillment_status: string
          deleted_at: Date | string | null
          purge_at: Date | string | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, fulfillment_status, deleted_at,
                CASE WHEN deleted_at IS NOT NULL THEN deleted_at + interval '30 days' ELSE NULL END AS purge_at,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM pacta.dispatch_batches
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }

    if (locked.deleted_at) {
      if (locked.is_expired) {
        return { outcome: 'expired' }
      }
      return {
        outcome: 'already_deleted',
        batchId: locked.id,
        batchCode: locked.code,
        deletedAt: toIso(locked.deleted_at),
        purgeAt: toIso(locked.purge_at),
      }
    }

    const financeLock = await inspectDispatchBatchFinanceLock(client, input.id)
    if (financeLock.locked) {
      return {
        outcome: 'blocked',
        batchId: locked.id,
        batchCode: locked.code,
        reason: financeLock.reason ?? FINANCE_LOCK_BLOCK_MESSAGE,
      }
    }

    // Ensure contract snapshots on allocations are populated before soft-deleting
    await client
      .query(
        `UPDATE pacta.contract_allocations ca
         SET contract_code_snapshot = COALESCE(ca.contract_code_snapshot, fc.code),
             contract_title_snapshot = COALESCE(ca.contract_title_snapshot, fc.title)
         FROM folio.contracts fc
         WHERE ca.folio_contract_id = fc.id
           AND ca.fulfillment_line_id IN (SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1)
           AND (ca.contract_code_snapshot IS NULL OR ca.contract_title_snapshot IS NULL)`,
        [input.id],
      )
      .catch(() => {})

    const updated = (
      await client.query<QueryResultRow & { deleted_at: Date | string; purge_at: Date | string }>(
        `UPDATE pacta.dispatch_batches
         SET deleted_at = now(),
             deleted_by_auth_user_id = $2,
             deleted_by_display_name = $3,
             updated_by_auth_user_id = $2,
             updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING deleted_at, (deleted_at + interval '30 days') AS purge_at`,
        [input.id, input.actorAuthUserId, input.actorDisplayName ?? null],
      )
    ).rows[0]!

    await hideRicherDerivedRowsForBatch(client, input.id, 'batch_recycle_bin')

    if (await hasTable(client, 'pacta', 'audit_logs')) {
      await client
        .query(
          `INSERT INTO pacta.audit_logs (
             id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
           ) VALUES ($1, $2, $3, 'batch.soft_deleted', 'dispatch_batch', $4, $5::jsonb)`,
          [
            randomUUID(),
            input.actorAuthUserId,
            input.actorDisplayName ?? null,
            input.id,
            JSON.stringify({
              code: locked.code,
              fulfillmentStatus: locked.fulfillment_status,
              purgeAt: toIso(updated.purge_at),
            }),
          ],
        )
        .catch(() => {})
    }

    return {
      outcome: 'deleted',
      batchId: locked.id,
      batchCode: locked.code,
      deletedAt: toIso(updated.deleted_at),
      purgeAt: toIso(updated.purge_at),
    }
  })
}

/**
 * Restores a soft-deleted Pacta dispatch batch within the 30-day window.
 * Handles missing/recycled contracts cleanly and never resurrects Richer rows for cancelled batches.
 */
export async function restorePactaDispatchBatch(
  poolOrClient: Queryable,
  input: {
    id: string
    actorAuthUserId: string
    actorDisplayName?: string | null
    mode?: PactaBatchRestoreMode
    canRestoreContracts?: boolean
  },
): Promise<RestorePactaBatchResult> {
  const mode: PactaBatchRestoreMode = input.mode ?? 'default'

  return withOptionalTransaction(poolOrClient, async (client) => {
    await acquireAdvisoryXactLock(client, `pacta:batch-lifecycle:${input.id}`)

    const locked = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string
          source_export_key: string | null
          fulfillment_status: string
          attribution_status: string
          deleted_at: Date | string | null
          is_expired: boolean | null
        }
      >(
        `SELECT id, code, source_export_key, fulfillment_status, attribution_status, deleted_at,
                (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
         FROM pacta.dispatch_batches
         WHERE id = $1
         FOR UPDATE`,
        [input.id],
      )
    ).rows[0]

    if (!locked) {
      return { outcome: 'not_found' }
    }
    if (!locked.deleted_at) {
      return { outcome: 'already_restored', batchId: locked.id, batchCode: locked.code }
    }
    if (locked.is_expired) {
      return { outcome: 'expired' }
    }

    // Inspect contract allocations & contract states
    const allocRows = (
      await client.query<
        QueryResultRow & {
          allocation_id: string
          folio_contract_id: string | null
          contract_code_snapshot: string | null
          contract_title_snapshot: string | null
          contract_code: string | null
          contract_title: string | null
          contract_status: string | null
          contract_is_expired: boolean | null
        }
      >(
        `SELECT ca.id AS allocation_id,
                ca.folio_contract_id,
                ca.contract_code_snapshot,
                ca.contract_title_snapshot,
                fc.code AS contract_code,
                fc.title AS contract_title,
                fc.status AS contract_status,
                (fc.deleted_at IS NOT NULL AND fc.deleted_at <= now() - interval '30 days') AS contract_is_expired
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         LEFT JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
         WHERE fl.dispatch_batch_id = $1`,
        [input.id],
      )
    ).rows

    const missingByKey = new Map<string, MissingOrderContractInfo>()
    const invalidAllocationIds = new Set<string>()
    const purgedAllocationIds = new Set<string>()
    const restorableContractIds = new Set<string>()

    for (const row of allocRows) {
      if (row.folio_contract_id && (row.contract_status === 'active' || row.contract_status === 'archived')) {
        continue
      }
      invalidAllocationIds.add(row.allocation_id)
      const isInRecycleBin =
        Boolean(row.folio_contract_id) &&
        row.contract_status === 'deleted' &&
        !row.contract_is_expired
      if (isInRecycleBin && row.folio_contract_id) {
        restorableContractIds.add(row.folio_contract_id)
        const key = row.folio_contract_id
        if (!missingByKey.has(key)) {
          missingByKey.set(key, {
            contractId: row.folio_contract_id,
            code: row.contract_code || row.contract_code_snapshot || '已删除合同',
            title: row.contract_title ?? row.contract_title_snapshot ?? null,
            state: 'in_recycle_bin',
            canRestore: input.canRestoreContracts !== false,
          })
        }
      } else {
        purgedAllocationIds.add(row.allocation_id)
        const key = row.folio_contract_id || row.contract_code_snapshot || row.allocation_id
        if (!missingByKey.has(key)) {
          missingByKey.set(key, {
            contractId: row.folio_contract_id,
            code: row.contract_code || row.contract_code_snapshot || '已清理合同',
            title: row.contract_title ?? row.contract_title_snapshot ?? null,
            state: 'purged_or_expired',
            canRestore: false,
          })
        }
      }
    }

    const missingContracts = [...missingByKey.values()]
    if (missingContracts.length > 0 && mode === 'default') {
      return {
        outcome: 'contracts_missing',
        batchId: locked.id,
        batchCode: locked.code,
        missingContracts,
      }
    }

    const restoredContractIds: string[] = []
    let detachedToPendingAttribution = false

    if (missingContracts.length > 0) {
      if (mode === 'restore_with_contracts') {
        for (const cid of restorableContractIds) {
          const res = await restoreFolioContract(client, {
            id: cid,
            actorAuthUserId: input.actorAuthUserId,
            actorDisplayName: input.actorDisplayName,
          })
          if (res.outcome === 'restored' || res.outcome === 'already_restored') {
            restoredContractIds.push(cid)
          }
        }
        // Any purged/expired allocations still must be detached
        if (purgedAllocationIds.size > 0) {
          const ids = [...purgedAllocationIds]
          const ph = ids.map((_, i) => `$${i + 1}`).join(', ')
          if (locked.fulfillment_status === 'cancelled') {
            await client.query(
              `UPDATE pacta.contract_allocations SET folio_contract_id = NULL, updated_at = now() WHERE id IN (${ph})`,
              ids,
            )
          } else {
            await client.query(`DELETE FROM pacta.contract_allocations WHERE id IN (${ph})`, ids)
            detachedToPendingAttribution = true
          }
        }
      } else if (mode === 'restore_as_pending_attribution') {
        const ids = [...invalidAllocationIds]
        if (ids.length > 0) {
          const ph = ids.map((_, i) => `$${i + 1}`).join(', ')
          if (locked.fulfillment_status === 'cancelled') {
            await client.query(
              `UPDATE pacta.contract_allocations SET folio_contract_id = NULL, updated_at = now() WHERE id IN (${ph})`,
              ids,
            )
          } else {
            await client.query(`DELETE FROM pacta.contract_allocations WHERE id IN (${ph})`, ids)
            detachedToPendingAttribution = true
          }
        }
      }
    }

    // Check if another active batch already occupies the same source_export_key; if so, clear it on this restored batch
    let clearedDuplicateSourceExportKey = false
    if (locked.source_export_key) {
      const dup = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM pacta.dispatch_batches
           WHERE source_export_key = $1 AND deleted_at IS NULL AND id <> $2
           LIMIT 1`,
          [locked.source_export_key, locked.id],
        )
      ).rows[0]
      if (dup) {
        clearedDuplicateSourceExportKey = true
      }
    }

    const nextAttributionStatus =
      detachedToPendingAttribution && locked.fulfillment_status !== 'cancelled'
        ? 'pending_attribution'
        : locked.attribution_status

    await client.query(
      `UPDATE pacta.dispatch_batches
       SET deleted_at = NULL,
           deleted_by_auth_user_id = NULL,
           deleted_by_display_name = NULL,
           attribution_status = $2,
           source_export_key = CASE WHEN $3 THEN NULL ELSE source_export_key END,
           updated_by_auth_user_id = $4,
           updated_at = now()
       WHERE id = $1`,
      [locked.id, nextAttributionStatus, clearedDuplicateSourceExportKey, input.actorAuthUserId],
    )

    if (detachedToPendingAttribution) {
      const { lineIds, vehicleGroupIds } = await collectBatchSubIds(client, locked.id)
      await purgeRicherDerivedRowsForBatch(client, locked.id, lineIds, vehicleGroupIds, true)
    } else {
      await restoreRicherDerivedRowsForBatch(client, locked.id, locked.fulfillment_status)
    }

    if (await hasTable(client, 'pacta', 'audit_logs')) {
      await client
        .query(
          `INSERT INTO pacta.audit_logs (
             id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
           ) VALUES ($1, $2, $3, 'batch.restored', 'dispatch_batch', $4, $5::jsonb)`,
          [
            randomUUID(),
            input.actorAuthUserId,
            input.actorDisplayName ?? null,
            locked.id,
            JSON.stringify({
              code: locked.code,
              mode,
              restoredContractIds,
              detachedToPendingAttribution,
              clearedDuplicateSourceExportKey,
            }),
          ],
        )
        .catch(() => {})
    }

    return {
      outcome: 'restored',
      batchId: locked.id,
      batchCode: locked.code,
      restoredContractIds,
      detachedToPendingAttribution,
      clearedDuplicateSourceExportKey,
    }
  })
}

/**
 * Physically purges a single soft-deleted Pacta dispatch batch and enqueues orphan receipt/PDF file cleanup.
 */
export async function purgeDeletedDispatchBatchById(
  poolOrClient: Queryable,
  batchId: string,
  options: {
    bypassRetentionWindow?: boolean
    skipLocked?: boolean
  } = {},
): Promise<PurgeSinglePactaBatchResult> {
  const bypassRetention = Boolean(options.bypassRetentionWindow)

  return withOptionalTransaction(poolOrClient, async (client) => {
    await acquireAdvisoryXactLock(client, `pacta:batch-lifecycle:${batchId}`)

    type LockedBatchRow = QueryResultRow & {
      id: string
      deleted_at: Date | string | null
      is_expired: boolean | null
    }
    let lockedRow: LockedBatchRow | undefined
    if (options.skipLocked) {
      try {
        lockedRow = (
          await client.query<LockedBatchRow>(
            `SELECT id, deleted_at, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM pacta.dispatch_batches
             WHERE id = $1
             FOR UPDATE SKIP LOCKED`,
            [batchId],
          )
        ).rows[0]
      } catch {
        lockedRow = (
          await client.query<LockedBatchRow>(
            `SELECT id, deleted_at, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
             FROM pacta.dispatch_batches
             WHERE id = $1
             FOR UPDATE`,
            [batchId],
          )
        ).rows[0]
      }
    } else {
      lockedRow = (
        await client.query<LockedBatchRow>(
          `SELECT id, deleted_at, (deleted_at IS NOT NULL AND deleted_at <= now() - interval '30 days') AS is_expired
           FROM pacta.dispatch_batches
           WHERE id = $1
           FOR UPDATE`,
          [batchId],
        )
      ).rows[0]
    }

    if (!lockedRow) {
      return { outcome: 'not_found' }
    }
    if (!lockedRow.deleted_at) {
      return { outcome: 'not_deleted' }
    }
    if (!bypassRetention && !lockedRow.is_expired) {
      return { outcome: 'not_expired' }
    }

    const financeLock = await inspectDispatchBatchFinanceLock(client, batchId)
    if (financeLock.locked) {
      return {
        outcome: 'blocked',
        reason: financeLock.reason ?? FINANCE_LOCK_BLOCK_MESSAGE,
      }
    }

    const { lineIds, vehicleGroupIds } = await collectBatchSubIds(client, batchId)

    // 1. Collect receipt folio.files & exported PDF storage keys before deleting rows
    const receiptFiles = (await hasTable(client, 'pacta', 'fulfillment_line_receipt_files'))
      ? (
          await client.query<QueryResultRow & { id: string; sha256: string; storage_key: string }>(
            `SELECT DISTINCT f.id, f.sha256, f.storage_key
             FROM pacta.fulfillment_line_receipt_files rf
             JOIN folio.files f ON f.id = rf.file_id
             WHERE rf.dispatch_batch_id = $1`,
            [batchId],
          )
        ).rows
      : []

    const exportDocs = (await hasTable(client, 'pacta', 'dispatch_documents'))
      ? (
          await client.query<QueryResultRow & { storage_key: string; sha256: string | null }>(
            `SELECT DISTINCT storage_key, sha256
             FROM pacta.dispatch_documents
             WHERE dispatch_batch_id = $1 AND storage_key IS NOT NULL AND storage_key <> ''`,
            [batchId],
          )
        ).rows
      : []

    // 2. Clean Richer derived rows
    await purgeRicherDerivedRowsForBatch(client, batchId, lineIds, vehicleGroupIds, false)

    // 3. Delete Pacta batch (cascades vehicle_groups, fulfillment_lines, contract_allocations, dispatch_documents, receipt_files)
    if (await hasTable(client, 'pacta', 'fulfillment_line_receipt_files')) {
      await client.query(`DELETE FROM pacta.fulfillment_line_receipt_files WHERE dispatch_batch_id = $1`, [batchId])
    }
    if (await hasTable(client, 'pacta', 'audit_logs')) {
      await client
        .query(`DELETE FROM pacta.audit_logs WHERE target_type = 'dispatch_batch' AND target_id = $1`, [batchId])
        .catch(() => {})
    }
    await client.query(`DELETE FROM pacta.dispatch_batches WHERE id = $1`, [batchId])

    // 4. Enqueue zero-ref receipt files & exported PDFs for physical disk cleanup
    const hasFolioDrafts = await hasTable(client, 'folio', 'contract_drafts')
    const hasPublicDocs = await hasTable(client, 'public', 'documents')
    const hasPublicDraftAtts = await hasTable(client, 'public', 'input_draft_attachments')
    const hasPactaReceipts = await hasTable(client, 'pacta', 'fulfillment_line_receipt_files')

    let enqueuedFiles = 0
    for (const file of receiptFiles) {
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
              `SELECT count(*) AS cnt FROM folio.contract_drafts WHERE status = 'editing' AND payload::text LIKE '%' || $1 || '%'`,
              [file.id],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0 && hasPublicDocs) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.documents WHERE storage_key = $1 OR sha256 = $2`,
              [file.storage_key, file.sha256],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0 && hasPublicDraftAtts) {
        refCount += Number(
          (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM public.input_draft_attachments WHERE storage_key = $1`,
              [file.storage_key],
            )
          ).rows[0]?.cnt ?? 0,
        )
      }
      if (refCount === 0) {
        await client.query(`DELETE FROM folio.files WHERE id = $1`, [file.id])
        await enqueueFileCleanupJob(client, file.storage_key, file.sha256, 'folio_shared')
        enqueuedFiles += 1
      }
    }

    for (const doc of exportDocs) {
      if (!doc.storage_key) continue
      await acquireFileStorageLocks(client, doc.storage_key, doc.sha256)
      const stillReferenced = Number(
        (
          await client.query<QueryResultRow & { cnt: string | number }>(
            `SELECT count(*) AS cnt FROM pacta.dispatch_documents WHERE storage_key = $1`,
            [doc.storage_key],
          )
        ).rows[0]?.cnt ?? 0,
      )
      if (stillReferenced === 0) {
        await enqueueFileCleanupJob(client, doc.storage_key, doc.sha256 ?? '', 'pacta_export_pdf')
        enqueuedFiles += 1
      }
    }

    return { outcome: 'purged', enqueuedFiles }
  })
}

/**
 * Batch immediate physical purge for caller-scoped soft-deleted Pacta dispatch batches (empty recycle bin).
 */
export async function purgeDeletedDispatchBatchesBatch(
  poolOrClient: Queryable,
  batchIds: string[],
): Promise<PurgePactaBatchesBatchResult> {
  const uniqueIds = [...new Set(batchIds.filter(Boolean))].slice(0, 100)
  const result: PurgePactaBatchesBatchResult = {
    requested: uniqueIds.length,
    purged: 0,
    skippedChanged: 0,
    enqueuedFiles: 0,
  }
  for (const id of uniqueIds) {
    const outcome = await purgeDeletedDispatchBatchById(poolOrClient, id, {
      bypassRetentionWindow: true,
    })
    if (outcome.outcome === 'purged') {
      result.purged += 1
      result.enqueuedFiles += outcome.enqueuedFiles
    } else {
      result.skippedChanged += 1
    }
  }
  return result
}

/**
 * Physically purges soft-deleted Pacta dispatch batches that have passed the 30-day retention window.
 */
export async function purgeExpiredPactaDispatchBatches(
  poolOrClient: Queryable,
  options: { limit?: number } = {},
): Promise<PurgeExpiredPactaBatchesResult> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 50))
  const result: PurgeExpiredPactaBatchesResult = {
    scanned: 0,
    purged: 0,
    skippedChanged: 0,
    enqueuedFiles: 0,
  }

  const candidates = (
    await poolOrClient.query<QueryResultRow & { id: string }>(
      `SELECT id
       FROM pacta.dispatch_batches
       WHERE deleted_at IS NOT NULL
         AND deleted_at <= now() - interval '30 days'
       ORDER BY deleted_at ASC
       LIMIT $1`,
      [limit],
    )
  ).rows

  result.scanned = candidates.length
  for (const { id } of candidates) {
    const outcome = await purgeDeletedDispatchBatchById(poolOrClient, id, {
      bypassRetentionWindow: false,
      skipLocked: true,
    })
    if (outcome.outcome === 'purged') {
      result.purged += 1
      result.enqueuedFiles += outcome.enqueuedFiles
    } else {
      result.skippedChanged += 1
    }
  }
  return result
}
