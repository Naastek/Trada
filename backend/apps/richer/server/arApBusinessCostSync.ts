import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  allocateFenByWeights,
  computeBusinessCostOrderAllocations,
  findExecutionIdsForBusinessCost,
  formatFenToMoney,
  inspectBusinessCostFinanceLock,
  parseMoneyToFen,
  recordBusinessCostAllocationLedgerDiffs,
  refreshUnsealedSnapshotsForExecutions,
  resolveCanonicalBusinessCostSource,
  safeCoreTableColumns,
  safeCoreTableExists,
  type BusinessCostAllocationBasis,
  type BusinessCostCurrency,
} from '@trada/core-db'
import { HttpError } from './httpError.js'

type Queryable = Pick<Pool | PoolClient, 'query'>

const VALID_CURRENCIES = new Set(['CNY', 'USD', 'HKD', 'EUR'])

function toCurrency(value: unknown): BusinessCostCurrency {
  return typeof value === 'string' && VALID_CURRENCIES.has(value) ? (value as BusinessCostCurrency) : 'CNY'
}

/**
 * Classifies current net actual vs remaining un-offset estimate accurately across
 * confirm -> reopen -> re-confirm cycles by inspecting entry idempotency keys & reversal links.
 */
function summarizeBusinessCostEntries(
  entries: ReadonlyArray<{
    id: string
    entry_type: string
    amount: string
    idempotency_key: string | null
    reversal_of_entry_id?: string | null
  }>,
): {
  netEstimateFen: bigint
  netActualFen: bigint
  effectiveFen: bigint
} {
  const byId = new Map(entries.map((e) => [e.id, e]))
  let estFen = 0n
  let actFen = 0n
  let estOffsetFen = 0n
  let actOffsetFen = 0n

  for (const e of entries) {
    const fen = parseMoneyToFen(e.amount)
    const key = e.idempotency_key ?? ''
    if (e.entry_type === 'estimate') {
      estFen += fen
    } else if (e.entry_type === 'actual') {
      actFen += fen
    } else if (e.entry_type === 'offset') {
      // Determine whether this offset reduced an actual entry or an estimate entry
      const reversedOriginal = e.reversal_of_entry_id ? byId.get(e.reversal_of_entry_id) : null
      const isActualOffset =
        key.includes(':act_offset') ||
        key.includes(':reopen_rev_actual:') ||
        key.includes(':void_rev_actual:') ||
        reversedOriginal?.entry_type === 'actual'
      if (isActualOffset) {
        actOffsetFen += fen
      } else {
        estOffsetFen += fen
      }
    }
  }

  const netEstimateFen = estFen > estOffsetFen ? estFen - estOffsetFen : 0n
  const netActualFen = actFen - actOffsetFen
  const effectiveFen = estFen + actFen - estOffsetFen - actOffsetFen
  return { netEstimateFen, netActualFen, effectiveFen }
}

/**
 * Hard Constraints #1 & #2:
 * Executes inside Richer's `confirmStatement` transaction ONLY (`allowInsideStatementConfirmId = statementId`).
 * - Validates payee_party_id, own_entity_id, and closed periods.
 * - Converts estimated business costs into actual + offsets remaining estimate in one atomic step
 *   (including equal-amount confirmations 100 -> 100!).
 * - Posts delta-only entries for already-actual business costs.
 * - Recomputes `other_cost_order_allocations`, appends immutable cross-month delta rows into
 *   `other_cost_allocation_ledger` (NEVER overwriting locked prior months), and refreshes unsealed snapshots.
 */
export async function reconcileBusinessCostsOnStatementConfirm(
  client: Queryable,
  input: {
    statementId: string
    revisionNumber: number
    confirmDate: string
    statementOwnEntityId: string
    statementPartyId: string
    actorAuthUserId: string
    lines: ReadonlyArray<{
      sourceType: string
      sourceId: string
      confirmedLineAmount: string
    }>
  },
): Promise<{ touchedCostItemIds: string[] }> {
  const touchedCostItemIds: string[] = []
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_items'))) {
    return { touchedCostItemIds }
  }
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const entryCols = await safeCoreTableColumns(client, 'public', 'other_cost_entries')
  const hasOrderAllocs = await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')
  const hasStatementTracking =
    entryCols.has('source_statement_id') && entryCols.has('source_statement_revision')

  for (const line of input.lines) {
    if (line.sourceType !== 'other_cost_item' && line.sourceType !== 'freight_order') continue
    const canon = await resolveCanonicalBusinessCostSource(client, line.sourceType, line.sourceId)
    if (!canon.costItemId) continue
    const costItemId = canon.costItemId

    const item = (
      await client.query<QueryResultRow>(
        `SELECT oci.*, lc.own_entity_id AS contract_own_entity_id
         FROM public.other_cost_items oci
         LEFT JOIN public.legal_contracts lc ON lc.id = oci.contract_id
         WHERE oci.id = $1
         FOR UPDATE OF oci`,
        [costItemId],
      )
    ).rows[0]
    if (!item) continue
    if (itemCols.has('deleted_at') && item.deleted_at) {
      throw new HttpError(409, `业务费用 ${item.label || costItemId} 已删除，无法确认对账`)
    }
    if (itemCols.has('borne_by') && item.borne_by !== 'company') {
      throw new HttpError(409, `业务费用 ${item.label || costItemId} 非我方承担，不能进入我方应付对账确认`)
    }

    // Hard Constraint #1: Strictly validate payee_party_id, own_entity_id, and closed period
    const effectivePayeeId = item.payee_party_id ? String(item.payee_party_id) : null
    const effectiveOwnEntityId = item.own_entity_id
      ? String(item.own_entity_id)
      : item.contract_own_entity_id
        ? String(item.contract_own_entity_id)
        : null
    if (!effectivePayeeId) {
      throw new HttpError(409, `业务费用“${item.label}”缺少收款服务商，禁止对账确认入账`)
    }
    if (!effectiveOwnEntityId) {
      throw new HttpError(409, `业务费用“${item.label}”缺少我方付款主体，禁止对账确认入账`)
    }
    if (effectivePayeeId !== input.statementPartyId || effectiveOwnEntityId !== input.statementOwnEntityId) {
      throw new HttpError(409, `业务费用“${item.label}”的服务商或我方付款主体与当前对账单不一致`)
    }

    // Hard Constraint #1: Unique self-lock exception strictly scoped to THIS statement confirmation
    const lock = await inspectBusinessCostFinanceLock(client, costItemId, {
      allowInsideStatementConfirmId: input.statementId,
      occurredOn: input.confirmDate,
      checkInvoiceSubmissionLock: false,
    })
    if (lock.locked) {
      throw new HttpError(409, lock.reason ?? `业务费用“${item.label}”已锁定，禁止确认对账`)
    }

    // Idempotency guard per (costItemId, statementId, revisionNumber)
    if (hasStatementTracking) {
      const existingRevEntries = await client.query(
        `SELECT 1 FROM public.other_cost_entries
         WHERE cost_item_id = $1
           AND source_statement_id = $2
           AND source_statement_revision = $3
           AND reversal_of_entry_id IS NULL
         LIMIT 1`,
        [costItemId, input.statementId, input.revisionNumber],
      )
      if (existingRevEntries.rowCount) {
        touchedCostItemIds.push(costItemId)
        continue
      }
    }

    const entries = (
      await client.query<
        QueryResultRow & {
          id: string
          entry_type: string
          amount: string
          idempotency_key: string | null
          reversal_of_entry_id?: string | null
        }
      >(
        `SELECT id, entry_type, amount, idempotency_key
                ${entryCols.has('reversal_of_entry_id') ? ', reversal_of_entry_id' : ''}
         FROM public.other_cost_entries
         WHERE cost_item_id = $1
         ORDER BY created_at ASC, id ASC`,
        [costItemId],
      )
    ).rows

    const { netEstimateFen, netActualFen, effectiveFen } = summarizeBusinessCostEntries(entries)
    const targetActualFen = parseMoneyToFen(line.confirmedLineAmount)
    if (targetActualFen < 0n) {
      throw new HttpError(400, `业务费用“${item.label}”的对账确认金额不能为负数`)
    }

    const keyPrefix = `ar_ap:stmt:${input.statementId}:rev:${input.revisionNumber}:item:${costItemId}`
    let primaryEntryId: string | null = null

    const insertCostEntry = async (
      entryType: 'estimate' | 'actual' | 'offset',
      amountFen: bigint,
      keySuffix: string,
      notes: string,
    ): Promise<string> => {
      const id = randomUUID()
      const idemKey = `${keyPrefix}:${keySuffix}`
      if (hasStatementTracking) {
        await client.query(
          `INSERT INTO public.other_cost_entries (
             id, cost_item_id, entry_type, amount, occurred_on, notes,
             created_by_auth_user_id, idempotency_key, source_statement_id, source_statement_revision
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            id,
            costItemId,
            entryType,
            formatFenToMoney(amountFen),
            input.confirmDate,
            notes,
            input.actorAuthUserId,
            idemKey,
            input.statementId,
            input.revisionNumber,
          ],
        )
      } else {
        await client.query(
          `INSERT INTO public.other_cost_entries (
             id, cost_item_id, entry_type, amount, occurred_on, notes,
             created_by_auth_user_id, idempotency_key
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            id,
            costItemId,
            entryType,
            formatFenToMoney(amountFen),
            input.confirmDate,
            notes,
            input.actorAuthUserId,
            idemKey,
          ],
        )
      }
      return id
    }

    if (netActualFen === 0n) {
      // Estimate -> Actual (including equal-amount 100 -> 100!):
      // Append actual = targetActualFen AND offset ALL remaining estimate = netEstimateFen in one step.
      if (targetActualFen > 0n) {
        primaryEntryId = await insertCostEntry(
          'actual',
          targetActualFen,
          'actual',
          `应付对账单确认锁定实际金额（v${input.revisionNumber}）`,
        )
      }
      if (netEstimateFen > 0n) {
        const offId = await insertCostEntry(
          'offset',
          netEstimateFen,
          'est_offset',
          `应付对账单确认自动冲抵原预估（v${input.revisionNumber}）`,
        )
        if (!primaryEntryId) primaryEntryId = offId
      }
    } else {
      // Already actual: offset any residual estimate first if present, then post exact delta against targetActualFen
      if (netEstimateFen > 0n) {
        await insertCostEntry(
          'offset',
          netEstimateFen,
          'est_offset',
          `应付对账单确认结清残余预估（v${input.revisionNumber}）`,
        )
      }
      const deltaFen = targetActualFen - netActualFen
      if (deltaFen > 0n) {
        primaryEntryId = await insertCostEntry(
          'actual',
          deltaFen,
          'actual_delta',
          `应付对账单确认调增实际金额（v${input.revisionNumber}）`,
        )
      } else if (deltaFen < 0n) {
        primaryEntryId = await insertCostEntry(
          'offset',
          -deltaFen,
          'act_offset',
          `应付对账单确认调减实际金额（v${input.revisionNumber}）`,
        )
      }
    }

    // Keep item gross_amount / own_entity_id aligned with confirmed amount
    const extAmtFen = item.external_shared_amount != null ? parseMoneyToFen(item.external_shared_amount) : 0n
    const nextGrossFen = targetActualFen + (extAmtFen > 0n ? extAmtFen : 0n)
    if (itemCols.has('gross_amount') && itemCols.has('own_entity_id')) {
      await client.query(
        `UPDATE public.other_cost_items
         SET own_entity_id = COALESCE(own_entity_id, $2),
             gross_amount = $3,
             updated_at = now()
         WHERE id = $1`,
        [costItemId, effectiveOwnEntityId, formatFenToMoney(nextGrossFen)],
      )
    }

    // Recompute order allocations & append cross-month delta ledger rows (Hard Constraint #2)
    const allocationScope = itemCols.has('allocation_scope') ? String(item.allocation_scope ?? 'contract_only') : 'contract_only'
    if (allocationScope === 'order_allocated' && hasOrderAllocs) {
      const existingAllocs = (
        await client.query<
          QueryResultRow & {
            id: string
            dispatch_batch_id: string | null
            fulfillment_line_id: string | null
            legacy_execution_id: string | null
            weight_ton: string | null
            weight_source: string
            allocated_amount: string
            is_manual_override: boolean
            deal_id: string | null
            ordered_qty_ton?: string | number | null
            pickup_qty_ton?: string | number | null
            received_qty_ton?: string | number | null
            receipt_status?: string | null
          }
        >(
          `SELECT a.id, a.dispatch_batch_id, a.fulfillment_line_id, a.legacy_execution_id,
                  a.weight_ton, a.weight_source, a.allocated_amount, a.is_manual_override,
                  e.deal_id,
                  fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton, fl.receipt_status
           FROM public.other_cost_order_allocations a
           LEFT JOIN public.executions e ON e.id = a.legacy_execution_id
           LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
           WHERE a.cost_item_id = $1
           ORDER BY a.id ASC`,
          [costItemId],
        )
      ).rows

      if (existingAllocs.length > 0) {
        const basis = (item.allocation_basis as BusinessCostAllocationBasis | null) ?? 'auto_tonnage'
        const hasLiveLineTonnage = existingAllocs.every(
          (a) =>
            a.fulfillment_line_id &&
            (a.received_qty_ton != null || a.pickup_qty_ton != null || a.ordered_qty_ton != null),
        )

        let nextAllocRows: Array<{
          targetKey: string
          dispatchBatchId: string | null
          fulfillmentLineId: string | null
          executionId: string | null
          dealId: string | null
          weightTon: string | null
          weightSource: string
          allocatedFen: bigint
          isManualOverride: boolean
        }>

        if (basis !== 'manual_override' && basis !== 'quantity' && hasLiveLineTonnage) {
          // Re-evaluate using live tonnage from Pacta fulfillment lines (supports tonnage changes across months!)
          const computed = computeBusinessCostOrderAllocations({
            grossAmount: formatFenToMoney(targetActualFen),
            allocationBasis: basis,
            externalSharedTonnage: null, // targetActualFen is already the effective business-side confirmed amount
            rows: existingAllocs.map((a) => ({
              key: a.fulfillment_line_id ? `line:${a.fulfillment_line_id}` : a.legacy_execution_id ? `exec:${a.legacy_execution_id}` : a.id,
              dispatchBatchId: a.dispatch_batch_id,
              fulfillmentLineId: a.fulfillment_line_id,
              legacyExecutionId: a.legacy_execution_id,
              orderedQtyTon: a.ordered_qty_ton,
              pickupQtyTon: a.pickup_qty_ton,
              receivedQtyTon: a.received_qty_ton,
              receiptStatus: a.receipt_status,
            })),
          })
          const dealByKey = new Map(
            existingAllocs.map((a) => [
              a.fulfillment_line_id ? `line:${a.fulfillment_line_id}` : a.legacy_execution_id ? `exec:${a.legacy_execution_id}` : a.id,
              a.deal_id ?? (item.deal_id ? String(item.deal_id) : null),
            ]),
          )
          nextAllocRows = computed.allocations.map((c) => ({
            targetKey: c.key,
            dispatchBatchId: c.dispatchBatchId,
            fulfillmentLineId: c.fulfillmentLineId,
            executionId: c.legacyExecutionId,
            dealId: dealByKey.get(c.key) ?? null,
            weightTon: c.weightTon,
            weightSource: c.weightSource,
            allocatedFen: c.allocatedFen,
            isManualOverride: false,
          }))
        } else {
          // Proportional scaling by existing weight/allocation so total strictly equals targetActualFen
          const weightInputs = existingAllocs.map((a) => {
            const key = a.fulfillment_line_id
              ? `line:${a.fulfillment_line_id}`
              : a.legacy_execution_id
                ? `exec:${a.legacy_execution_id}`
                : a.id
            const wFromTon = a.weight_ton != null && Number(a.weight_ton) > 0 ? BigInt(Math.round(Number(a.weight_ton) * 10_000)) : 0n
            const wFromAmt = parseMoneyToFen(a.allocated_amount)
            const weight = wFromAmt > 0n ? wFromAmt : wFromTon > 0n ? wFromTon : 1n
            return { key, weight, row: a }
          })
          const shares = allocateFenByWeights(
            targetActualFen,
            weightInputs.map((w) => ({ key: w.key, weight: w.weight })),
          )
          nextAllocRows = weightInputs.map((w) => ({
            targetKey: w.key,
            dispatchBatchId: w.row.dispatch_batch_id,
            fulfillmentLineId: w.row.fulfillment_line_id,
            executionId: w.row.legacy_execution_id,
            dealId: w.row.deal_id ?? (item.deal_id ? String(item.deal_id) : null),
            weightTon: w.row.weight_ton,
            weightSource: w.row.weight_source,
            allocatedFen: shares.get(w.key) ?? 0n,
            isManualOverride: w.row.is_manual_override,
          }))
        }

        // Update current allocations table
        await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id = $1`, [costItemId])
        for (const a of nextAllocRows) {
          await client.query(
            `INSERT INTO public.other_cost_order_allocations (
               id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
               weight_ton, weight_source, allocated_amount, is_manual_override
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              randomUUID(),
              costItemId,
              a.dispatchBatchId,
              a.fulfillmentLineId,
              a.executionId,
              a.weightTon,
              a.weightSource,
              formatFenToMoney(a.allocatedFen),
              a.isManualOverride,
            ],
          )
        }

        // Append immutable delta rows in confirmDate's month (prior locked months remain 100% untouched!)
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toCurrency(item.currency),
          effectiveMonth: input.confirmDate.slice(0, 7),
          entryKind: 'reconcile_delta',
          idempotencyKey: `${keyPrefix}:ledger`,
          sourceEntryId: primaryEntryId,
          sourceStatementId: input.statementId,
          sourceStatementRevision: input.revisionNumber,
          nextTargets: nextAllocRows.map((a) => ({
            targetKey: a.targetKey,
            dispatchBatchId: a.dispatchBatchId,
            fulfillmentLineId: a.fulfillmentLineId,
            executionId: a.executionId,
            dealId: a.dealId,
            targetFen: a.allocatedFen,
          })),
        })

        // Refresh unsealed profit snapshots only (locked months are skipped automatically)
        const execIds = await findExecutionIdsForBusinessCost(client, costItemId)
        await refreshUnsealedSnapshotsForExecutions(client, execIds)
      }
    }

    // Touch touchedCostItemIds even if effectiveFen === targetActualFen (e.g. equal-amount confirm 100 -> 100)
    if (effectiveFen !== targetActualFen || netActualFen === 0n || primaryEntryId !== null) {
      touchedCostItemIds.push(costItemId)
    } else {
      touchedCostItemIds.push(costItemId)
    }
  }

  return { touchedCostItemIds: [...new Set(touchedCostItemIds)] }
}

/**
 * Hard Constraint #1:
 * Posts exact reversal entries into `other_cost_entries` and exact reversal allocation deltas into
 * `other_cost_allocation_ledger` when a confirmed statement is reopened or voided, restoring both
 * the business cost balance/status and unsealed execution profit snapshots cleanly.
 */
export async function reverseBusinessCostsOnStatementReopenOrVoid(
  client: Queryable,
  input: {
    statementId: string
    revisionNumber: number | null
    occurredOn: string
    mode: 'reopen' | 'void'
    actorAuthUserId: string
    reason: string
  },
): Promise<{ reversedCostItemIds: string[] }> {
  const reversedCostItemIds: string[] = []
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_entries'))) {
    return { reversedCostItemIds }
  }
  const entryCols = await safeCoreTableColumns(client, 'public', 'other_cost_entries')
  if (
    !entryCols.has('source_statement_id') ||
    !entryCols.has('source_statement_revision') ||
    !entryCols.has('reversal_of_entry_id')
  ) {
    return { reversedCostItemIds }
  }

  const params: unknown[] = [input.statementId]
  const revClause = input.revisionNumber !== null ? (params.push(input.revisionNumber), `AND e.source_statement_revision = $2`) : ''

  const allStmtEntries = (
    await client.query<
      QueryResultRow & {
        id: string
        cost_item_id: string
        entry_type: 'estimate' | 'actual' | 'offset'
        amount: string
        idempotency_key: string | null
        source_statement_revision: number | null
        reversal_of_entry_id: string | null
      }
    >(
      `SELECT id, cost_item_id, entry_type, amount, idempotency_key, source_statement_revision, reversal_of_entry_id
       FROM public.other_cost_entries
       WHERE source_statement_id = $1
         ${revClause.replace('e.source_statement_revision', 'source_statement_revision')}
       ORDER BY created_at ASC, id ASC`,
      params,
    )
  ).rows

  const reversedOriginalIds = new Set(
    allStmtEntries
      .map((r) => r.reversal_of_entry_id)
      .filter((id): id is string => Boolean(id)),
  )
  const originalEntries = allStmtEntries.filter(
    (e) => e.reversal_of_entry_id === null && !reversedOriginalIds.has(e.id),
  )

  if (originalEntries.length === 0) {
    return { reversedCostItemIds }
  }

  const touchedCosts = new Map<string, number | null>()

  for (const orig of originalEntries) {
    const revNum = orig.source_statement_revision ?? input.revisionNumber ?? 0
    const origKey = orig.idempotency_key ?? ''
    let reversalType: 'estimate' | 'actual' | 'offset'
    let suffix: string
    if (orig.entry_type === 'actual') {
      reversalType = 'offset'
      suffix = `${input.mode}_rev_actual:${orig.id}`
    } else if (orig.entry_type === 'offset') {
      if (origKey.includes(':est_offset')) {
        reversalType = 'estimate'
        suffix = `${input.mode}_rev_est_offset:${orig.id}`
      } else {
        reversalType = 'actual'
        suffix = `${input.mode}_rev_act_offset:${orig.id}`
      }
    } else {
      reversalType = 'offset'
      suffix = `${input.mode}_rev_estimate:${orig.id}`
    }

    const revIdemKey = `ar_ap:stmt:${input.statementId}:rev:${revNum}:${suffix}`
    await client.query(
      `INSERT INTO public.other_cost_entries (
         id, cost_item_id, entry_type, amount, occurred_on, notes,
         created_by_auth_user_id, idempotency_key,
         source_statement_id, source_statement_revision, reversal_of_entry_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        randomUUID(),
        orig.cost_item_id,
        reversalType,
        orig.amount,
        input.occurredOn,
        `${input.mode === 'reopen' ? '对账单重开反向分录' : '对账单作废反向分录'}（${input.reason}）`,
        input.actorAuthUserId,
        revIdemKey,
        input.statementId,
        revNum,
        orig.id,
      ],
    )
    touchedCosts.set(orig.cost_item_id, orig.source_statement_revision)
  }

  // Reverse allocation ledger diffs & restore current allocations + unsealed snapshots for order_allocated costs
  const hasLedger = await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')
  const hasOrderAllocs = await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')

  for (const [costItemId, revNum] of touchedCosts.entries()) {
    reversedCostItemIds.push(costItemId)
    const item = (
      await client.query<QueryResultRow>(`SELECT * FROM public.other_cost_items WHERE id = $1`, [costItemId])
    ).rows[0]
    if (!item) continue

    // Recompute current effective amount to keep gross_amount synced
    const allEntries = (
      await client.query<
        QueryResultRow & { id: string; entry_type: string; amount: string; idempotency_key: string | null; reversal_of_entry_id: string | null }
      >(
        `SELECT id, entry_type, amount, idempotency_key, reversal_of_entry_id
         FROM public.other_cost_entries
         WHERE cost_item_id = $1`,
        [costItemId],
      )
    ).rows
    const { effectiveFen } = summarizeBusinessCostEntries(allEntries)
    const extFen = item.external_shared_amount != null ? parseMoneyToFen(item.external_shared_amount) : 0n
    if (itemCols.has('gross_amount')) {
      await client.query(
        `UPDATE public.other_cost_items SET gross_amount = $2, updated_at = now() WHERE id = $1`,
        [costItemId, formatFenToMoney(effectiveFen + (extFen > 0n ? extFen : 0n))],
      )
    }

    const allocationScope = itemCols.has('allocation_scope') ? String(item.allocation_scope ?? 'contract_only') : 'contract_only'
    if (allocationScope === 'order_allocated' && hasLedger && hasOrderAllocs) {
      const ledgerParams: unknown[] = [costItemId, input.statementId]
      const revFilter = revNum !== null ? (ledgerParams.push(revNum), `AND source_statement_revision = $3`) : ''
      const deltaRows = (
        await client.query<
          QueryResultRow & {
            target_key: string
            delta_amount: string
          }
        >(
          `SELECT target_key, delta_amount
           FROM public.other_cost_allocation_ledger
           WHERE cost_item_id = $1
             AND source_statement_id = $2
             ${revFilter}
             AND entry_kind = 'reconcile_delta'`,
          ledgerParams,
        )
      ).rows

      const deltaByKey = new Map<string, bigint>()
      for (const d of deltaRows) {
        deltaByKey.set(d.target_key, (deltaByKey.get(d.target_key) ?? 0n) + parseMoneyToFen(d.delta_amount))
      }

      if (deltaByKey.size > 0) {
        const curAllocs = (
          await client.query<
            QueryResultRow & {
              id: string
              dispatch_batch_id: string | null
              fulfillment_line_id: string | null
              legacy_execution_id: string | null
              allocated_amount: string
              deal_id: string | null
            }
          >(
            `SELECT a.id, a.dispatch_batch_id, a.fulfillment_line_id, a.legacy_execution_id, a.allocated_amount, e.deal_id
             FROM public.other_cost_order_allocations a
             LEFT JOIN public.executions e ON e.id = a.legacy_execution_id
             WHERE a.cost_item_id = $1
             ORDER BY a.id ASC`,
            [costItemId],
          )
        ).rows

        const restoredTargets: Array<{
          targetKey: string
          dispatchBatchId: string | null
          fulfillmentLineId: string | null
          executionId: string | null
          dealId: string | null
          targetFen: bigint
        }> = []

        for (const a of curAllocs) {
          const key = a.fulfillment_line_id
            ? `line:${a.fulfillment_line_id}`
            : a.legacy_execution_id
              ? `exec:${a.legacy_execution_id}`
              : a.id
          const prevDelta = deltaByKey.get(key) ?? 0n
          const restoredFen = parseMoneyToFen(a.allocated_amount) - prevDelta
          const safeFen = restoredFen >= 0n ? restoredFen : 0n
          await client.query(
            `UPDATE public.other_cost_order_allocations SET allocated_amount = $2 WHERE id = $1`,
            [a.id, formatFenToMoney(safeFen)],
          )
          restoredTargets.push({
            targetKey: key,
            dispatchBatchId: a.dispatch_batch_id,
            fulfillmentLineId: a.fulfillment_line_id,
            executionId: a.legacy_execution_id,
            dealId: a.deal_id ?? (item.deal_id ? String(item.deal_id) : null),
            targetFen: safeFen,
          })
        }

        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toCurrency(item.currency),
          effectiveMonth: input.occurredOn.slice(0, 7),
          entryKind: input.mode === 'reopen' ? 'reopen_reversal' : 'void_reversal',
          idempotencyKey: `ar_ap:stmt:${input.statementId}:rev:${revNum ?? 0}:${input.mode}_ledger_rev:${Date.now()}`,
          sourceStatementId: input.statementId,
          sourceStatementRevision: revNum ?? 0,
          nextTargets: restoredTargets,
        })

        const execIds = await findExecutionIdsForBusinessCost(client, costItemId)
        await refreshUnsealedSnapshotsForExecutions(client, execIds)
      }
    }
  }

  return { reversedCostItemIds }
}
