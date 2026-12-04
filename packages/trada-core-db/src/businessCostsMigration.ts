import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import {
  allocateFenByWeights,
  computeSameCurrencyOrderCostsForExecution,
  formatFenToMoney,
  parseMoneyToFen,
  parseWeightToTenThousandths,
  recordBusinessCostAllocationLedgerDiffs,
  refreshUnsealedSnapshotsForExecutions,
  safeCoreTableColumns,
  safeCoreTableExists,
  type BusinessCostCurrency,
} from './businessCosts.js'
import { acquireAdvisoryXactLock, ensureUnifiedBusinessCostSchema, nextPactaCode, type Queryable } from './sequences.js'

export interface LegacyFreightBaselineRow {
  freightOrderId: string
  currency: string
  borneBy: string
  amount: string
  deleted: boolean
  carrierPartyId: string
  pactaVehicleGroupId: string | null
  allocations: Array<{ executionId: string; amount: string }>
}

export interface LegacyOtherCostBaselineRow {
  costItemId: string
  currency: string
  effectiveAmount: string
  deleted: boolean
}

export interface ExecutionSnapshotBaselineRow {
  executionId: string
  currency: string
  revenueAmount: string
  purchaseCostAmount: string
  freightCostAmount: string
  allocatedDirectCostAmount: string
  contributionMarginAmount: string
  expectedSameCurrencyFreightAfterFix: string
}

export interface ArApSourceLedgerBaselineRow {
  legacyFreightOrderId: string
  currency: string
  reconciledAmount: string
  invoicedAmount: string
  directPaidAmount: string
  invoicePaidAmount: string
  remainingAmount: string
}

export interface BusinessCostMigrationBaseline {
  capturedAt: string
  freightOrders: LegacyFreightBaselineRow[]
  existingOtherCosts: LegacyOtherCostBaselineRow[]
  executionSnapshots: ExecutionSnapshotBaselineRow[]
  arApFreightLedgers: ArApSourceLedgerBaselineRow[]
}

export interface MigrationRunResult {
  migrationCutoffAt: string
  backfilledExistingCostItems: number
  migratedFreightOrders: number
  skippedAlreadyMigratedFreightOrders: number
  copiedReminderSettlements: number
  updatedCanonicalStatementLines: number
  refreshedExecutionSnapshots: string[]
  skippedLockedExecutionSnapshots: string[]
}

export interface MigrationConservationReport {
  passed: boolean
  freightItemMismatches: Array<{ freightOrderId: string; reason: string }>
  freightAllocationMismatches: Array<{ freightOrderId: string; executionId: string; expected: string; actual: string }>
  orderAllocationSumMismatches: Array<{ costItemId: string; code: string | null; effectiveAmount: string; allocatedSum: string }>
  existingOtherCostMismatches: Array<{ costItemId: string; reason: string }>
  arApLedgerMismatches: Array<{ legacyFreightOrderId: string; currency: string; reason: string }>
  approvedSnapshotCorrections: Array<{
    executionId: string
    currency: string
    reason: 'pacta_missed_snapshot_refresh' | 'cross_currency_freight_isolation'
    beforeFreight: string
    afterFreight: string
    beforeMargin: string
    afterMargin: string
  }>
  unexpectedSnapshotDiffs: Array<{
    executionId: string
    currency: string
    beforeFreight: string
    afterFreight: string
    beforeMargin: string
    afterMargin: string
  }>
}

export interface MigrationRollbackResult {
  rolledBack: boolean
  blocked: boolean
  reason: string | null
  deletedMigratedCostItems: number
  restoredStatementLines: number
  incrementalRecords: Array<{
    kind:
      | 'other_cost_entry'
      | 'ar_ap_statement_line'
      | 'ar_ap_invoice_allocation'
      | 'ar_ap_payment_allocation'
      | 'pacta_invoice_submission'
      | 'payment_reminder_settlement'
      | 'cost_item_modified'
    costItemId: string
    recordId: string
    detail: string
  }>
}

function toDateOnlyStr(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const s = String(value).trim()
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

/**
 * Hard Constraint #4: Captures an exact row-by-row pre-migration baseline BEFORE running
 * legacy freight migration so verification checks every item, allocation, (execution, currency)
 * snapshot, and per-source/per-currency AR/AP balance instead of aggregate sums that hide cancelling errors.
 */
export async function capturePreMigrationBaseline(client: Queryable): Promise<BusinessCostMigrationBaseline> {
  const capturedAt = new Date().toISOString()
  const freightOrders: LegacyFreightBaselineRow[] = []
  const existingOtherCosts: LegacyOtherCostBaselineRow[] = []
  const executionSnapshots: ExecutionSnapshotBaselineRow[] = []
  const arApFreightLedgers: ArApSourceLedgerBaselineRow[] = []

  const hasFo = await safeCoreTableExists(client, 'public', 'freight_orders')
  const hasFa = await safeCoreTableExists(client, 'public', 'freight_allocations')
  if (hasFo) {
    const foCols = await safeCoreTableColumns(client, 'public', 'freight_orders')
    const foRows = (
      await client.query<
        QueryResultRow & {
          id: string
          currency: string
          borne_by: string
          amount: string
          deleted_at?: Date | string | null
          carrier_party_id: string
          pacta_vehicle_group_id?: string | null
        }
      >(
        `SELECT id, currency, borne_by, amount, carrier_party_id
                ${foCols.has('deleted_at') ? ', deleted_at' : ''}
                ${foCols.has('pacta_vehicle_group_id') ? ', pacta_vehicle_group_id' : ''}
         FROM public.freight_orders
         ORDER BY id ASC`,
      )
    ).rows

    const faRows = hasFa
      ? (
          await client.query<QueryResultRow & { freight_order_id: string; execution_id: string; amount: string }>(
            `SELECT freight_order_id, execution_id, amount
             FROM public.freight_allocations
             ORDER BY freight_order_id ASC, execution_id ASC`,
          )
        ).rows
      : []

    const allocsByFo = new Map<string, Array<{ executionId: string; amount: string }>>()
    for (const fa of faRows) {
      const list = allocsByFo.get(String(fa.freight_order_id)) ?? []
      list.push({ executionId: String(fa.execution_id), amount: formatFenToMoney(parseMoneyToFen(fa.amount)) })
      allocsByFo.set(String(fa.freight_order_id), list)
    }

    for (const fo of foRows) {
      freightOrders.push({
        freightOrderId: String(fo.id),
        currency: String(fo.currency || 'CNY'),
        borneBy: String(fo.borne_by || 'company'),
        amount: formatFenToMoney(parseMoneyToFen(fo.amount)),
        deleted: Boolean(fo.deleted_at),
        carrierPartyId: String(fo.carrier_party_id),
        pactaVehicleGroupId: fo.pacta_vehicle_group_id ? String(fo.pacta_vehicle_group_id) : null,
        allocations: allocsByFo.get(String(fo.id)) ?? [],
      })
    }
  }

  if (await safeCoreTableExists(client, 'public', 'other_cost_items')) {
    const ociCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
    const ociRows = (
      await client.query<
        QueryResultRow & {
          id: string
          currency: string
          deleted_at?: Date | string | null
        }
      >(
        `SELECT id, currency
                ${ociCols.has('deleted_at') ? ', deleted_at' : ''}
         FROM public.other_cost_items
         ${ociCols.has('legacy_freight_order_id') ? 'WHERE legacy_freight_order_id IS NULL' : ''}
         ORDER BY id ASC`,
      )
    ).rows

    const oceRows = (await safeCoreTableExists(client, 'public', 'other_cost_entries'))
      ? (
          await client.query<QueryResultRow & { cost_item_id: string; entry_type: string; amount: string }>(
            `SELECT cost_item_id, entry_type, amount FROM public.other_cost_entries`,
          )
        ).rows
      : []
    const effByItem = new Map<string, bigint>()
    for (const e of oceRows) {
      const fen = parseMoneyToFen(e.amount)
      const delta = e.entry_type === 'offset' ? -fen : fen
      effByItem.set(String(e.cost_item_id), (effByItem.get(String(e.cost_item_id)) ?? 0n) + delta)
    }
    for (const oci of ociRows) {
      existingOtherCosts.push({
        costItemId: String(oci.id),
        currency: String(oci.currency),
        effectiveAmount: formatFenToMoney(effByItem.get(String(oci.id)) ?? 0n),
        deleted: Boolean(oci.deleted_at),
      })
    }
  }

  // Per-(execution, currency) latest profit snapshot baseline
  if (
    (await safeCoreTableExists(client, 'public', 'executions')) &&
    (await safeCoreTableExists(client, 'public', 'profit_snapshots'))
  ) {
    const execCols = await safeCoreTableColumns(client, 'public', 'executions')
    const execRows = (
      await client.query<QueryResultRow & { id: string; currency: string }>(
        `SELECT e.id, COALESCE(sc.currency, pc.currency, td.currency, 'CNY') AS currency
         FROM public.executions e
         LEFT JOIN public.legal_contracts sc ON sc.id = e.sale_contract_id
         LEFT JOIN public.legal_contracts pc ON pc.id = e.purchase_contract_id
         LEFT JOIN public.trade_deals td ON td.id = e.deal_id
         ${execCols.has('deleted_at') ? 'WHERE e.deleted_at IS NULL' : ''}
         ORDER BY e.id ASC`,
      )
    ).rows

    // Compute expected same-currency company freight per execution from legacy freight_orders
    const expectedSameCurrencyFreightByExec = new Map<string, bigint>()
    const execCurMap = new Map(execRows.map((r) => [String(r.id), String(r.currency)]))
    for (const fo of freightOrders) {
      if (fo.deleted || fo.borneBy !== 'company') continue
      for (const alloc of fo.allocations) {
        const execCur = execCurMap.get(alloc.executionId)
        if (execCur && execCur === fo.currency) {
          expectedSameCurrencyFreightByExec.set(
            alloc.executionId,
            (expectedSameCurrencyFreightByExec.get(alloc.executionId) ?? 0n) + parseMoneyToFen(alloc.amount),
          )
        }
      }
    }

    for (const e of execRows) {
      const snap = (
        await client.query<
          QueryResultRow & {
            revenue_amount: string
            purchase_cost_amount: string
            freight_cost_amount: string
            allocated_direct_cost_amount: string
            contribution_margin_amount: string
          }
        >(
          `SELECT revenue_amount, purchase_cost_amount, freight_cost_amount,
                  allocated_direct_cost_amount, contribution_margin_amount
           FROM public.profit_snapshots
           WHERE execution_id = $1
           ORDER BY revision DESC
           LIMIT 1`,
          [e.id],
        )
      ).rows[0]
      if (!snap) continue
      executionSnapshots.push({
        executionId: String(e.id),
        currency: String(e.currency),
        revenueAmount: formatFenToMoney(parseMoneyToFen(snap.revenue_amount)),
        purchaseCostAmount: formatFenToMoney(parseMoneyToFen(snap.purchase_cost_amount)),
        freightCostAmount: formatFenToMoney(parseMoneyToFen(snap.freight_cost_amount)),
        allocatedDirectCostAmount: formatFenToMoney(parseMoneyToFen(snap.allocated_direct_cost_amount)),
        contributionMarginAmount: formatFenToMoney(parseMoneyToFen(snap.contribution_margin_amount)),
        expectedSameCurrencyFreightAfterFix: formatFenToMoney(expectedSameCurrencyFreightByExec.get(String(e.id)) ?? 0n),
      })
    }
  }

  // Per-source, per-currency AR/AP ledger baseline for legacy freight_order entries
  if (hasFo && (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines'))) {
    for (const fo of freightOrders) {
      const ledger = await computeRawArApFreightBalance(client, [{ sourceType: 'freight_order', sourceId: fo.freightOrderId }], fo.amount)
      if (
        ledger.reconciledFen !== 0n ||
        ledger.invoicedFen !== 0n ||
        ledger.directPaidFen !== 0n ||
        ledger.invoicePaidFen !== 0n
      ) {
        arApFreightLedgers.push({
          legacyFreightOrderId: fo.freightOrderId,
          currency: fo.currency,
          reconciledAmount: formatFenToMoney(ledger.reconciledFen),
          invoicedAmount: formatFenToMoney(ledger.invoicedFen),
          directPaidAmount: formatFenToMoney(ledger.directPaidFen),
          invoicePaidAmount: formatFenToMoney(ledger.invoicePaidFen),
          remainingAmount: formatFenToMoney(ledger.remainingFen),
        })
      }
    }
  }

  return {
    capturedAt,
    freightOrders,
    existingOtherCosts,
    executionSnapshots,
    arApFreightLedgers,
  }
}

async function computeRawArApFreightBalance(
  client: Queryable,
  aliases: ReadonlyArray<{ sourceType: string; sourceId: string }>,
  baseAmount: string,
): Promise<{
  reconciledFen: bigint
  invoicedFen: bigint
  directPaidFen: bigint
  invoicePaidFen: bigint
  remainingFen: bigint
}> {
  const buildWhere = (alias: string) => {
    const conds: string[] = []
    const params: unknown[] = []
    for (const a of aliases) {
      params.push(a.sourceType, a.sourceId)
      conds.push(`(${alias}.source_type = $${params.length - 1} AND ${alias}.source_id = $${params.length})`)
    }
    return { clause: conds.join(' OR '), params }
  }

  let reconciledFen = 0n
  let effectiveFen = parseMoneyToFen(baseAmount)
  const stmtIds = new Set<string>()
  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const { clause, params } = buildWhere('sl')
    const rows = (
      await client.query<QueryResultRow & { statement_id: string; confirmed_line_amount: string }>(
        `SELECT sl.statement_id, sl.confirmed_line_amount
         FROM public.ar_ap_statement_lines sl
         JOIN public.ar_ap_statements s ON s.id = sl.statement_id
         WHERE sl.is_active_head = true AND s.status <> 'voided' AND (${clause})`,
        params,
      )
    ).rows
    for (const r of rows) {
      stmtIds.add(String(r.statement_id))
      reconciledFen += parseMoneyToFen(r.confirmed_line_amount)
      effectiveFen = parseMoneyToFen(r.confirmed_line_amount)
    }
  }

  let invoicedFen = 0n
  const invoiceIds = new Set<string>()
  if (await safeCoreTableExists(client, 'public', 'ar_ap_invoice_allocations')) {
    const { clause, params } = buildWhere('a')
    const rows = (
      await client.query<QueryResultRow & { invoice_id: string; allocated_amount: string }>(
        `SELECT a.invoice_id, a.allocated_amount
         FROM public.ar_ap_invoice_allocations a
         JOIN public.ar_ap_invoices i ON i.id = a.invoice_id
         WHERE a.is_active = true AND i.status <> 'voided' AND (${clause})`,
        params,
      )
    ).rows
    for (const r of rows) {
      invoiceIds.add(String(r.invoice_id))
      invoicedFen += parseMoneyToFen(r.allocated_amount)
    }
  }

  const aliasSet = new Set(aliases.map((a) => `${a.sourceType}:${a.sourceId}`))
  const isAliasMatch = (sourceType: string | null | undefined, sourceId: string | null | undefined): boolean =>
    Boolean(sourceType && sourceId && aliasSet.has(`${sourceType}:${sourceId}`))

  let directPaidFen = 0n
  let invoicePaidFen = 0n
  let refundedFen = 0n
  if (await safeCoreTableExists(client, 'public', 'ar_ap_payment_allocations')) {
    const paCols = await safeCoreTableColumns(client, 'public', 'ar_ap_payment_allocations')
    const hasExplicitBreakdown = paCols.has('explicit_source_breakdown')
    const { clause, params } = buildWhere('pa')

    // 1. Direct payments targeting this source (`source_direct`, not transferred to invoice)
    const directRows = (
      await client.query<QueryResultRow & { allocated_amount: string }>(
        `SELECT pa.allocated_amount
         FROM public.ar_ap_payment_allocations pa
         JOIN public.ar_ap_payments p ON p.id = pa.payment_id
         WHERE pa.is_active = true AND p.status <> 'voided'
           AND pa.target_kind = 'source_direct'
           AND pa.transferred_to_allocation_id IS NULL
           AND (${clause})`,
        params,
      )
    ).rows
    for (const r of directRows) directPaidFen += parseMoneyToFen(r.allocated_amount)

    // 2. Direct payments targeting a statement containing this source (`statement_direct`, allocated per source!)
    if (stmtIds.size > 0 && paCols.has('statement_id')) {
      const stmtList = [...stmtIds]
      const sPh = stmtList.map((_, i) => `$${i + 1}`).join(', ')
      const stmtPayRows = (
        await client.query<
          QueryResultRow & {
            statement_id: string
            allocated_amount: string
            explicit_source_breakdown?: Array<{ sourceType?: string; sourceId?: string; amount?: string | number }> | null
          }
        >(
          `SELECT pa.statement_id, pa.allocated_amount
                  ${hasExplicitBreakdown ? ', pa.explicit_source_breakdown' : ''}
           FROM public.ar_ap_payment_allocations pa
           JOIN public.ar_ap_payments p ON p.id = pa.payment_id
           WHERE pa.is_active = true AND p.status <> 'voided'
             AND pa.target_kind = 'statement_direct'
             AND pa.transferred_to_allocation_id IS NULL
             AND pa.statement_id IN (${sPh})`,
          stmtList,
        )
      ).rows

      if (stmtPayRows.length > 0) {
        const implicitStmtPaid = new Map<string, bigint>()
        for (const r of stmtPayRows) {
          const breakdown = Array.isArray(r.explicit_source_breakdown) ? r.explicit_source_breakdown : null
          if (breakdown && breakdown.length > 0) {
            for (const b of breakdown) {
              if (isAliasMatch(b.sourceType, b.sourceId) && b.amount != null) {
                directPaidFen += parseMoneyToFen(b.amount)
              }
            }
          } else {
            const sid = String(r.statement_id)
            implicitStmtPaid.set(sid, (implicitStmtPaid.get(sid) ?? 0n) + parseMoneyToFen(r.allocated_amount))
          }
        }
        // Deterministically split implicit statement-level payments across all active lines on each statement
        for (const [sid, implicitFen] of implicitStmtPaid.entries()) {
          if (implicitFen <= 0n) continue
          const allStmtLines = (
            await client.query<QueryResultRow & { source_type: string; source_id: string; confirmed_line_amount: string }>(
              `SELECT source_type, source_id, confirmed_line_amount
               FROM public.ar_ap_statement_lines
               WHERE statement_id = $1 AND is_active_head = true`,
              [sid],
            )
          ).rows
          const weightByKey = new Map<string, bigint>()
          for (const sl of allStmtLines) {
            const key = isAliasMatch(sl.source_type, sl.source_id)
              ? '__target__'
              : `${sl.source_type}:${sl.source_id}`
            const w = parseMoneyToFen(sl.confirmed_line_amount)
            if (w > 0n) weightByKey.set(key, (weightByKey.get(key) ?? 0n) + w)
          }
          const weights = [...weightByKey.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, weight]) => ({ key, weight }))
          if (weights.length > 0 && weightByKey.has('__target__')) {
            const split = allocateFenByWeights(implicitFen, weights)
            directPaidFen += split.get('__target__') ?? 0n
          }
        }
      }
    }

    // 3. Invoice payments strictly allocated per source on each shared invoice (NEVER double-count across sibling sources!)
    if (invoiceIds.size > 0 && (await safeCoreTableExists(client, 'public', 'ar_ap_invoice_allocations'))) {
      const invList = [...invoiceIds]
      const ph = invList.map((_, i) => `$${i + 1}`).join(', ')
      const allInvAllocRows = (
        await client.query<QueryResultRow & { invoice_id: string; source_type: string; source_id: string; allocated_amount: string }>(
          `SELECT invoice_id, source_type, source_id, allocated_amount
           FROM public.ar_ap_invoice_allocations
           WHERE is_active = true AND invoice_id IN (${ph})`,
          invList,
        )
      ).rows
      const invSourcesByInv = new Map<string, Map<string, bigint>>()
      for (const a of allInvAllocRows) {
        const iid = String(a.invoice_id)
        const key = isAliasMatch(a.source_type, a.source_id) ? '__target__' : `${a.source_type}:${a.source_id}`
        let srcMap = invSourcesByInv.get(iid)
        if (!srcMap) {
          srcMap = new Map()
          invSourcesByInv.set(iid, srcMap)
        }
        srcMap.set(key, (srcMap.get(key) ?? 0n) + parseMoneyToFen(a.allocated_amount))
      }

      const invPayRows = (
        await client.query<
          QueryResultRow & {
            invoice_id: string
            allocated_amount: string
            explicit_source_breakdown?: Array<{ sourceType?: string; sourceId?: string; amount?: string | number }> | null
          }
        >(
          `SELECT pa.invoice_id, pa.allocated_amount
                  ${hasExplicitBreakdown ? ', pa.explicit_source_breakdown' : ''}
           FROM public.ar_ap_payment_allocations pa
           JOIN public.ar_ap_payments p ON p.id = pa.payment_id
           WHERE pa.is_active = true AND p.status <> 'voided'
             AND pa.target_kind = 'invoice'
             AND pa.invoice_id IN (${ph})`,
          invList,
        )
      ).rows

      const implicitByInv = new Map<string, bigint>()
      const explicitByInvSource = new Map<string, bigint>()
      for (const r of invPayRows) {
        const iid = String(r.invoice_id)
        const breakdown = Array.isArray(r.explicit_source_breakdown) ? r.explicit_source_breakdown : null
        if (breakdown && breakdown.length > 0) {
          for (const b of breakdown) {
            if (!b.sourceType || !b.sourceId || b.amount == null) continue
            const amtFen = parseMoneyToFen(b.amount)
            const key = isAliasMatch(b.sourceType, b.sourceId) ? '__target__' : `${b.sourceType}:${b.sourceId}`
            explicitByInvSource.set(`${iid}::${key}`, (explicitByInvSource.get(`${iid}::${key}`) ?? 0n) + amtFen)
            if (key === '__target__') {
              invoicePaidFen += amtFen
            }
          }
        } else {
          implicitByInv.set(iid, (implicitByInv.get(iid) ?? 0n) + parseMoneyToFen(r.allocated_amount))
        }
      }

      for (const [iid, implicitFen] of implicitByInv.entries()) {
        if (implicitFen <= 0n) continue
        const srcMap = invSourcesByInv.get(iid)
        if (!srcMap || !srcMap.has('__target__')) continue
        const remWeights: Array<{ key: string; weight: bigint }> = []
        const grossWeights: Array<{ key: string; weight: bigint }> = []
        for (const [key, allocFen] of [...srcMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          if (allocFen > 0n) grossWeights.push({ key, weight: allocFen })
          const alreadyExplicit = explicitByInvSource.get(`${iid}::${key}`) ?? 0n
          const rem = allocFen > alreadyExplicit ? allocFen - alreadyExplicit : 0n
          if (rem > 0n) remWeights.push({ key, weight: rem })
        }
        const weights = remWeights.length > 0 ? remWeights : grossWeights
        if (weights.length > 0 && weights.some((w) => w.key === '__target__')) {
          const split = allocateFenByWeights(implicitFen, weights)
          invoicePaidFen += split.get('__target__') ?? 0n
        }
      }
    }

    // 4. Subtract active refunds linked to this source
    const refundRows = (
      await client.query<
        QueryResultRow & {
          source_type: string | null
          source_id: string | null
          allocated_amount: string
          explicit_source_breakdown?: Array<{ sourceType?: string; sourceId?: string; amount?: string | number }> | null
        }
      >(
        `SELECT pa.source_type, pa.source_id, pa.allocated_amount
                ${hasExplicitBreakdown ? ', pa.explicit_source_breakdown' : ''}
         FROM public.ar_ap_payment_allocations pa
         JOIN public.ar_ap_payments p ON p.id = pa.payment_id
         WHERE pa.is_active = true AND p.status <> 'voided'
           AND pa.target_kind = 'payment_refund'`,
      )
    ).rows
    for (const r of refundRows) {
      const breakdown = Array.isArray(r.explicit_source_breakdown) ? r.explicit_source_breakdown : null
      if (breakdown && breakdown.length > 0) {
        for (const b of breakdown) {
          if (isAliasMatch(b.sourceType, b.sourceId) && b.amount != null) {
            refundedFen += parseMoneyToFen(b.amount)
          }
        }
      } else if (isAliasMatch(r.source_type, r.source_id)) {
        refundedFen += parseMoneyToFen(r.allocated_amount)
      }
    }
  }

  const grossPaid = directPaidFen + invoicePaidFen
  const netPaid = grossPaid > refundedFen ? grossPaid - refundedFen : 0n
  const remainingFen = effectiveFen > netPaid ? effectiveFen - netPaid : 0n
  return { reconciledFen, invoicedFen, directPaidFen, invoicePaidFen, remainingFen }
}

/**
 * Idempotent single-pass data migration:
 * Step 1: In-place backfill of existing `other_cost_items` (BC codes, own_entity_id, other_cost_contracts incl. contract_link_id endpoints).
 * Step 2: 1:1 idempotent migration of `freight_orders` into `other_cost_items` + `other_cost_entries` + `other_cost_order_allocations` + `other_cost_allocation_ledger` + `other_cost_contracts`.
 * Step 3: Bridge `payment_reminder_settlements`, backfill `ar_ap_statement_lines.canonical_source_key` (preserving legacy source_type/source_id), and refresh unlocked profit snapshots.
 */
export async function migrateLegacyFreightToBusinessCosts(client: Queryable): Promise<MigrationRunResult> {
  await ensureUnifiedBusinessCostSchema(client)

  let backfilledExistingCostItems = 0
  let migratedFreightOrders = 0
  let skippedAlreadyMigratedFreightOrders = 0
  let copiedReminderSettlements = 0
  let updatedCanonicalStatementLines = 0
  const affectedExecIds = new Set<string>()

  // Step 1: Backfill existing other_cost_items (0 row moves, in-place enrichment)
  if (await safeCoreTableExists(client, 'public', 'other_cost_items')) {
    const existingRows = (
      await client.query<
        QueryResultRow & {
          id: string
          code: string | null
          contract_id: string | null
          contract_link_id: string | null
          own_entity_id: string | null
        }
      >(
        `SELECT id, code, contract_id, contract_link_id, own_entity_id
         FROM public.other_cost_items
         WHERE legacy_freight_order_id IS NULL
         ORDER BY created_at ASC, id ASC`,
      )
    ).rows

    for (const row of existingRows) {
      let updated = false
      if (!row.code) {
        const nextCode = await nextPactaCode(client, 'businessCosts')
        await client.query(`UPDATE public.other_cost_items SET code = $2 WHERE id = $1 AND code IS NULL`, [row.id, nextCode])
        updated = true
      }

      // Collect linked contracts from BOTH direct contract_id AND legacy contract_link_id endpoints (Hard Constraint #5)
      const linkedContractIds = new Set<string>()
      if (row.contract_id) linkedContractIds.add(String(row.contract_id))
      if (row.contract_link_id && (await safeCoreTableExists(client, 'public', 'contract_links'))) {
        const linkRow = (
          await client.query<QueryResultRow & { purchase_contract_id: string; sale_contract_id: string }>(
            `SELECT purchase_contract_id, sale_contract_id FROM public.contract_links WHERE id = $1`,
            [row.contract_link_id],
          )
        ).rows[0]
        if (linkRow) {
          linkedContractIds.add(String(linkRow.purchase_contract_id))
          linkedContractIds.add(String(linkRow.sale_contract_id))
        }
      }

      if (linkedContractIds.size > 0 && (await safeCoreTableExists(client, 'public', 'legal_contracts'))) {
        const lcIds = [...linkedContractIds]
        const ph = lcIds.map((_, i) => `$${i + 1}`).join(', ')
        const lcRows = (
          await client.query<QueryResultRow & { id: string; folio_contract_id: string | null; own_entity_id: string | null }>(
            `SELECT id, folio_contract_id, own_entity_id FROM public.legal_contracts WHERE id IN (${ph})`,
            lcIds,
          )
        ).rows
        const ownEntityIds = new Set<string>()
        for (const lc of lcRows) {
          if (lc.own_entity_id) ownEntityIds.add(String(lc.own_entity_id))
          await client.query(
            `INSERT INTO public.other_cost_contracts (cost_item_id, legal_contract_id, folio_contract_id, source_role)
             VALUES ($1, $2, $3, 'explicit_contract')
             ON CONFLICT (cost_item_id, legal_contract_id) DO NOTHING`,
            [row.id, lc.id, lc.folio_contract_id ?? null],
          )
        }
        // Only backfill own_entity_id when uniquely determined; NEVER guess payee_party_id!
        if (!row.own_entity_id && ownEntityIds.size === 1) {
          await client.query(`UPDATE public.other_cost_items SET own_entity_id = $2 WHERE id = $1 AND own_entity_id IS NULL`, [
            row.id,
            [...ownEntityIds][0]!,
          ])
          updated = true
        }
      }
      if (updated) backfilledExistingCostItems += 1
    }
  }

  // Step 2: 1:1 idempotent migration of legacy freight_orders
  const legacyToNewCostId = new Map<string, string>()
  if (await safeCoreTableExists(client, 'public', 'freight_orders')) {
    const foCols = await safeCoreTableColumns(client, 'public', 'freight_orders')
    const hasFa = await safeCoreTableExists(client, 'public', 'freight_allocations')
    const hasExecs = await safeCoreTableExists(client, 'public', 'executions')
    const hasPactaLines = await safeCoreTableExists(client, 'pacta', 'fulfillment_lines')
    const hasPactaAllocations = await safeCoreTableExists(client, 'pacta', 'contract_allocations')

    const foRows = (
      await client.query<
        QueryResultRow & {
          id: string
          carrier_party_id: string
          reference: string
          amount: string
          currency: string
          borne_by: string
          expected_payment_date: Date | string | null
          allocation_basis: string | null
          pacta_vehicle_group_id?: string | null
          pacta_vehicle_group_code?: string | null
          gross_vehicle_amount?: string | null
          external_shared_tonnage?: string | null
          external_shared_amount?: string | null
          external_tonnage_note?: string | null
          deleted_at?: Date | string | null
          deleted_reason?: string | null
          created_at: Date | string
        }
      >(
        `SELECT id, carrier_party_id, reference, amount, currency, borne_by,
                expected_payment_date, allocation_basis, created_at
                ${foCols.has('pacta_vehicle_group_id') ? ', pacta_vehicle_group_id' : ''}
                ${foCols.has('pacta_vehicle_group_code') ? ', pacta_vehicle_group_code' : ''}
                ${foCols.has('gross_vehicle_amount') ? ', gross_vehicle_amount' : ''}
                ${foCols.has('external_shared_tonnage') ? ', external_shared_tonnage' : ''}
                ${foCols.has('external_shared_amount') ? ', external_shared_amount' : ''}
                ${foCols.has('external_tonnage_note') ? ', external_tonnage_note' : ''}
                ${foCols.has('deleted_at') ? ', deleted_at' : ''}
                ${foCols.has('deleted_reason') ? ', deleted_reason' : ''}
         FROM public.freight_orders
         ORDER BY created_at ASC, id ASC`,
      )
    ).rows

    for (const fo of foRows) {
      const existing = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM public.other_cost_items WHERE legacy_freight_order_id = $1 LIMIT 1`,
          [fo.id],
        )
      ).rows[0]

      if (existing) {
        legacyToNewCostId.set(String(fo.id), String(existing.id))
        skippedAlreadyMigratedFreightOrders += 1
        continue
      }

      const faRows = hasFa
        ? (
            await client.query<
              QueryResultRow & {
                execution_id: string
                amount: string
                basis: string | null
                weight_value: string | null
              }
            >(
              `SELECT execution_id, amount, basis, weight_value
               FROM public.freight_allocations
               WHERE freight_order_id = $1
               ORDER BY execution_id ASC`,
              [fo.id],
            )
          ).rows
        : []

      // Inspect linked executions for occurredOn, dealId, ownEntityId, contracts, fulfillment_lines
      const execIds = faRows.map((r) => String(r.execution_id))
      for (const eid of execIds) affectedExecIds.add(eid)

      const execInfoMap = new Map<
        string,
        {
          id: string
          dealId: string | null
          purchaseContractId: string | null
          saleContractId: string | null
          pactaFulfillmentLineId: string | null
          executionDate: string | null
          ownEntityId: string | null
          dispatchBatchId: string | null
        }
      >()
      const ownEntityIds = new Set<string>()
      const dealIds = new Set<string>()
      const legalContractIds = new Set<string>()
      let earliestDate: string | null = null

      if (execIds.length > 0 && hasExecs) {
        const execCols = await safeCoreTableColumns(client, 'public', 'executions')
        const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
        const execRows = (
          await client.query<
            QueryResultRow & {
              id: string
              deal_id: string | null
              purchase_contract_id: string | null
              sale_contract_id: string | null
              pacta_fulfillment_line_id?: string | null
              execution_date: Date | string | null
              own_entity_id: string | null
            }
          >(
            `SELECT e.id, e.deal_id, e.purchase_contract_id, e.sale_contract_id, e.execution_date,
                    ${execCols.has('pacta_fulfillment_line_id') ? 'e.pacta_fulfillment_line_id' : 'NULL AS pacta_fulfillment_line_id'},
                    COALESCE(sc.own_entity_id, pc.own_entity_id) AS own_entity_id
             FROM public.executions e
             LEFT JOIN public.legal_contracts sc ON sc.id = e.sale_contract_id
             LEFT JOIN public.legal_contracts pc ON pc.id = e.purchase_contract_id
             WHERE e.id IN (${ph})`,
            execIds,
          )
        ).rows

        const lineIdSet = new Set<string>()
        for (const r of execRows) {
          if (r.pacta_fulfillment_line_id) lineIdSet.add(String(r.pacta_fulfillment_line_id))
        }
        const batchByLine = new Map<string, string>()
        if (lineIdSet.size > 0 && hasPactaLines) {
          const lList = [...lineIdSet]
          const lPh = lList.map((_, i) => `$${i + 1}`).join(', ')
          const lRows = (
            await client.query<QueryResultRow & { id: string; dispatch_batch_id: string }>(
              `SELECT id, dispatch_batch_id FROM pacta.fulfillment_lines WHERE id IN (${lPh})`,
              lList,
            )
          ).rows
          for (const lr of lRows) batchByLine.set(String(lr.id), String(lr.dispatch_batch_id))
        }

        for (const r of execRows) {
          const d = toDateOnlyStr(r.execution_date)
          if (d && (!earliestDate || d < earliestDate)) earliestDate = d
          if (r.deal_id) dealIds.add(String(r.deal_id))
          if (r.own_entity_id) ownEntityIds.add(String(r.own_entity_id))
          if (r.purchase_contract_id) legalContractIds.add(String(r.purchase_contract_id))
          if (r.sale_contract_id) legalContractIds.add(String(r.sale_contract_id))
          execInfoMap.set(String(r.id), {
            id: String(r.id),
            dealId: r.deal_id ? String(r.deal_id) : null,
            purchaseContractId: r.purchase_contract_id ? String(r.purchase_contract_id) : null,
            saleContractId: r.sale_contract_id ? String(r.sale_contract_id) : null,
            pactaFulfillmentLineId: r.pacta_fulfillment_line_id ? String(r.pacta_fulfillment_line_id) : null,
            executionDate: d,
            ownEntityId: r.own_entity_id ? String(r.own_entity_id) : null,
            dispatchBatchId: r.pacta_fulfillment_line_id
              ? batchByLine.get(String(r.pacta_fulfillment_line_id)) ?? null
              : null,
          })
        }
      }

      // If no freight_allocations exist yet, inspect pacta.fulfillment_lines under legacy vehicle group
      const pendingVgLines: Array<{
        lineId: string
        dispatchBatchId: string
        weight: bigint
        weightSource: 'received_tonnage' | 'dispatched_tonnage' | 'ordered_tonnage'
      }> = []
      if (faRows.length === 0 && fo.pacta_vehicle_group_id && hasPactaLines) {
        const lRows = (
          await client.query<
            QueryResultRow & {
              id: string
              dispatch_batch_id: string
              ordered_qty_ton: string | null
              pickup_qty_ton: string | null
              received_qty_ton: string | null
              receipt_status: string
              pickup_date: Date | string | null
              order_date: Date | string | null
            }
          >(
            `SELECT fl.id, fl.dispatch_batch_id, fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton,
                    fl.receipt_status, db.pickup_date, db.order_date
             FROM pacta.fulfillment_lines fl
             JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
             WHERE fl.vehicle_group_id = $1
             ORDER BY fl.id ASC`,
            [fo.pacta_vehicle_group_id],
          )
        ).rows
        for (const lr of lRows) {
          const d = toDateOnlyStr(lr.pickup_date) ?? toDateOnlyStr(lr.order_date)
          if (d && (!earliestDate || d < earliestDate)) earliestDate = d
          const rec = lr.received_qty_ton != null ? parseWeightToTenThousandths(lr.received_qty_ton) : 0n
          const pick = lr.pickup_qty_ton != null ? parseWeightToTenThousandths(lr.pickup_qty_ton) : 0n
          const ord = lr.ordered_qty_ton != null ? parseWeightToTenThousandths(lr.ordered_qty_ton) : 0n
          const useRec = fo.allocation_basis !== 'dispatched_tonnage' && lr.receipt_status !== 'pending_receipt' && rec > 0n
          const w = useRec ? rec : pick > 0n ? pick : ord > 0n ? ord : 10_000n
          pendingVgLines.push({
            lineId: String(lr.id),
            dispatchBatchId: String(lr.dispatch_batch_id),
            weight: w,
            weightSource: useRec ? 'received_tonnage' : pick > 0n ? 'dispatched_tonnage' : 'ordered_tonnage',
          })
        }
        if (pendingVgLines.length > 0 && hasPactaAllocations && (await safeCoreTableExists(client, 'public', 'legal_contracts'))) {
          const lIds = pendingVgLines.map((l) => l.lineId)
          const lPh = lIds.map((_, i) => `$${i + 1}`).join(', ')
          const cRows = (
            await client.query<QueryResultRow & { id: string; deal_id: string | null; own_entity_id: string | null }>(
              `SELECT DISTINCT lc.id, lc.deal_id, lc.own_entity_id
               FROM pacta.contract_allocations ca
               JOIN public.legal_contracts lc ON lc.folio_contract_id = ca.folio_contract_id
               WHERE ca.fulfillment_line_id IN (${lPh}) AND ca.allocation_status <> 'cancelled'`,
              lIds,
            )
          ).rows
          for (const cr of cRows) {
            legalContractIds.add(String(cr.id))
            if (cr.deal_id) dealIds.add(String(cr.deal_id))
            if (cr.own_entity_id) ownEntityIds.add(String(cr.own_entity_id))
          }
        }
      }

      const costItemId = randomUUID()
      const code = await nextPactaCode(client, 'businessCosts')
      const resolvedDealId = dealIds.size === 1 ? [...dealIds][0]! : null
      const resolvedContractId = legalContractIds.size === 1 ? [...legalContractIds][0]! : null
      const resolvedOwnEntityId = ownEntityIds.size === 1 ? [...ownEntityIds][0]! : null
      const label = fo.pacta_vehicle_group_code
        ? `${fo.reference} (${fo.pacta_vehicle_group_code})`
        : fo.reference
      const occurredOn =
        earliestDate ??
        toDateOnlyStr(fo.created_at) ??
        new Date().toISOString().slice(0, 10)
      const effectiveMonth = occurredOn.slice(0, 7)
      const allocationScope = faRows.length > 0 || pendingVgLines.length > 0 ? 'order_allocated' : 'contract_only'
      const allocationBasis =
        fo.allocation_basis && ['received_tonnage', 'dispatched_tonnage', 'quantity'].includes(fo.allocation_basis)
          ? fo.allocation_basis
          : 'quantity'
      const currency = (fo.currency || 'CNY') as BusinessCostCurrency

      await client.query(
        `INSERT INTO public.other_cost_items (
           id, code, reference_no, deal_id, contract_id, contract_link_id,
           cost_type, label, currency, allocation_scope, allocation_basis,
           borne_by, own_entity_id, payee_party_id,
           gross_amount, external_shared_tonnage, external_shared_amount, external_tonnage_note,
           legacy_freight_order_id, legacy_vehicle_group_id,
           expected_payment_date, notes, created_by_auth_user_id,
           deleted_at, deleted_reason, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,NULL,
           'freight',$6,$7,$8,$9,
           $10,$11,$12,
           $13,$14,$15,$16,
           $17,$18,
           $19,'','system',
           $20,$21,$22,$22
         )`,
        [
          costItemId,
          code,
          fo.reference || '',
          resolvedDealId,
          resolvedContractId,
          label.slice(0, 160),
          currency,
          allocationScope,
          allocationBasis,
          fo.borne_by || 'company',
          resolvedOwnEntityId,
          fo.carrier_party_id,
          fo.gross_vehicle_amount ?? fo.amount,
          fo.external_shared_tonnage ?? null,
          fo.external_shared_amount ?? null,
          fo.external_tonnage_note ?? null,
          fo.id,
          fo.pacta_vehicle_group_id ?? null,
          toDateOnlyStr(fo.expected_payment_date),
          fo.deleted_at ?? null,
          fo.deleted_reason ?? null,
          fo.created_at,
        ],
      )

      const entryId = randomUUID()
      const entryIdemKey = `legacy-freight:${fo.id}`
      await client.query(
        `INSERT INTO public.other_cost_entries (
           id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key, created_at
         ) VALUES ($1,$2,'actual',$3,$4,'历史运费无损迁入','system',$5,$6)`,
        [entryId, costItemId, formatFenToMoney(parseMoneyToFen(fo.amount)), occurredOn, entryIdemKey, fo.created_at],
      )

      // Write other_cost_contracts
      if (legalContractIds.size > 0 && (await safeCoreTableExists(client, 'public', 'legal_contracts'))) {
        const lcList = [...legalContractIds]
        const lcPh = lcList.map((_, i) => `$${i + 1}`).join(', ')
        const lcRows = (
          await client.query<QueryResultRow & { id: string; folio_contract_id: string | null }>(
            `SELECT id, folio_contract_id FROM public.legal_contracts WHERE id IN (${lcPh})`,
            lcList,
          )
        ).rows
        for (const lc of lcRows) {
          await client.query(
            `INSERT INTO public.other_cost_contracts (cost_item_id, legal_contract_id, folio_contract_id, source_role)
             VALUES ($1,$2,$3,'derived_from_order')
             ON CONFLICT (cost_item_id, legal_contract_id) DO NOTHING`,
            [costItemId, lc.id, lc.folio_contract_id ?? null],
          )
        }
      }

      // Write other_cost_order_allocations + immutable ledger
      const ledgerTargets: Array<{
        targetKey: string
        dispatchBatchId: string | null
        fulfillmentLineId: string | null
        executionId: string | null
        dealId: string | null
        targetFen: bigint
      }> = []

      if (faRows.length > 0) {
        // Group by pacta_fulfillment_line_id when present; preserve exact execution_id for legacy Richer manual executions
        const byLine = new Map<
          string,
          {
            dispatchBatchId: string | null
            fulfillmentLineId: string
            dealId: string | null
            weightSum: bigint
            amountFen: bigint
            weightSource: string
            firstExecId: string
          }
        >()
        for (const fa of faRows) {
          const info = execInfoMap.get(String(fa.execution_id))
          const amtFen = parseMoneyToFen(fa.amount)
          const weightScaled = fa.weight_value != null ? parseWeightToTenThousandths(fa.weight_value) : 0n
          const wSrc =
            fa.basis === 'received_tonnage'
              ? 'received_tonnage'
              : fa.basis === 'dispatched_tonnage'
                ? 'dispatched_tonnage'
                : 'legacy_quantity'

          if (info?.pactaFulfillmentLineId) {
            const key = info.pactaFulfillmentLineId
            const prev = byLine.get(key)
            if (prev) {
              prev.amountFen += amtFen
              prev.weightSum += weightScaled
            } else {
              byLine.set(key, {
                dispatchBatchId: info.dispatchBatchId,
                fulfillmentLineId: info.pactaFulfillmentLineId,
                dealId: info.dealId,
                weightSum: weightScaled,
                amountFen: amtFen,
                weightSource: wSrc,
                firstExecId: info.id,
              })
            }
          } else {
            await client.query(
              `INSERT INTO public.other_cost_order_allocations (
                 id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
                 weight_ton, weight_source, allocated_amount, is_manual_override, effective_month
               ) VALUES ($1,$2,NULL,NULL,$3,$4,$5,$6,false,$7)`,
              [
                randomUUID(),
                costItemId,
                fa.execution_id,
                fa.weight_value ?? null,
                wSrc,
                formatFenToMoney(amtFen),
                effectiveMonth,
              ],
            )
            ledgerTargets.push({
              targetKey: `exec:${fa.execution_id}`,
              dispatchBatchId: null,
              fulfillmentLineId: null,
              executionId: String(fa.execution_id),
              dealId: info?.dealId ?? resolvedDealId,
              targetFen: amtFen,
            })
          }
        }

        for (const lineAlloc of byLine.values()) {
          await client.query(
            `INSERT INTO public.other_cost_order_allocations (
               id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
               weight_ton, weight_source, allocated_amount, is_manual_override, effective_month
             ) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,false,$8)`,
            [
              randomUUID(),
              costItemId,
              lineAlloc.dispatchBatchId,
              lineAlloc.fulfillmentLineId,
              lineAlloc.weightSum > 0n ? (Number(lineAlloc.weightSum) / 10_000).toFixed(4) : null,
              lineAlloc.weightSource,
              formatFenToMoney(lineAlloc.amountFen),
              effectiveMonth,
            ],
          )
          ledgerTargets.push({
            targetKey: `line:${lineAlloc.fulfillmentLineId}`,
            dispatchBatchId: lineAlloc.dispatchBatchId,
            fulfillmentLineId: lineAlloc.fulfillmentLineId,
            executionId: lineAlloc.firstExecId,
            dealId: lineAlloc.dealId ?? resolvedDealId,
            targetFen: lineAlloc.amountFen,
          })
        }
      } else if (pendingVgLines.length > 0) {
        const shares = allocateFenByWeights(
          parseMoneyToFen(fo.amount),
          pendingVgLines.map((l) => ({ key: l.lineId, weight: l.weight })),
        )
        for (const pl of pendingVgLines) {
          const shareFen = shares.get(pl.lineId) ?? 0n
          await client.query(
            `INSERT INTO public.other_cost_order_allocations (
               id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
               weight_ton, weight_source, allocated_amount, is_manual_override, effective_month
             ) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,false,$8)`,
            [
              randomUUID(),
              costItemId,
              pl.dispatchBatchId,
              pl.lineId,
              (Number(pl.weight) / 10_000).toFixed(4),
              pl.weightSource,
              formatFenToMoney(shareFen),
              effectiveMonth,
            ],
          )
          ledgerTargets.push({
            targetKey: `line:${pl.lineId}`,
            dispatchBatchId: pl.dispatchBatchId,
            fulfillmentLineId: pl.lineId,
            executionId: null,
            dealId: resolvedDealId,
            targetFen: shareFen,
          })
        }
      }

      if (ledgerTargets.length > 0) {
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency,
          effectiveMonth,
          entryKind: 'migration',
          idempotencyKey: entryIdemKey,
          sourceEntryId: entryId,
          nextTargets: ledgerTargets,
        })
      }

      legacyToNewCostId.set(String(fo.id), costItemId)
      migratedFreightOrders += 1
    }
  }

  // Step 3a: Bridge payment_reminder_settlements
  if (legacyToNewCostId.size > 0 && (await safeCoreTableExists(client, 'public', 'payment_reminder_settlements'))) {
    for (const [legacyId, newId] of legacyToNewCostId.entries()) {
      const legacyKey = `freight:${legacyId}`
      const newKey = `cost:${newId}`
      const src = (
        await client.query<
          QueryResultRow & { direction: string; settled_at: Date | string; settled_by_auth_user_id: string; note: string }
        >(
          `SELECT direction, settled_at, settled_by_auth_user_id, note
           FROM public.payment_reminder_settlements
           WHERE reminder_key = $1`,
          [legacyKey],
        )
      ).rows[0]
      if (src) {
        const ins = await client.query(
          `INSERT INTO public.payment_reminder_settlements (reminder_key, direction, settled_at, settled_by_auth_user_id, note)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (reminder_key) DO NOTHING`,
          [newKey, src.direction, src.settled_at, src.settled_by_auth_user_id, src.note ?? ''],
        )
        if (ins.rowCount) copiedReminderSettlements += 1
      }
    }
  }

  // Step 3b: Backfill ar_ap_statement_lines.canonical_source_key (preserve legacy source_type/source_id verbatim!)
  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const slCols = await safeCoreTableColumns(client, 'public', 'ar_ap_statement_lines')
    if (slCols.has('canonical_source_key')) {
      for (const [legacyId, newId] of legacyToNewCostId.entries()) {
        const res = await client.query(
          `UPDATE public.ar_ap_statement_lines
           SET canonical_source_key = $1
           WHERE source_type = 'freight_order'
             AND source_id = $2
             AND (canonical_source_key IS NULL OR canonical_source_key <> $1)`,
          [`other_cost_item:${newId}`, legacyId],
        )
        updatedCanonicalStatementLines += res.rowCount ?? 0
      }
      const resRest = await client.query(
        `UPDATE public.ar_ap_statement_lines
         SET canonical_source_key = source_type || ':' || source_id
         WHERE canonical_source_key IS NULL`,
      )
      updatedCanonicalStatementLines += resRest.rowCount ?? 0
    }
  }

  // Step 3c: Refresh unlocked snapshots for affected executions (fixing Pacta missed refresh & cross-currency isolation)
  const snapRefresh = await refreshUnsealedSnapshotsForExecutions(client, [...affectedExecIds], {
    preserveExistingDirectBase: true,
  })

  return {
    migrationCutoffAt: new Date().toISOString(),
    backfilledExistingCostItems,
    migratedFreightOrders,
    skippedAlreadyMigratedFreightOrders,
    copiedReminderSettlements,
    updatedCanonicalStatementLines,
    refreshedExecutionSnapshots: snapRefresh.refreshedExecutionIds,
    skippedLockedExecutionSnapshots: snapRefresh.skippedLockedExecutionIds,
  }
}

/**
 * Hard Constraint #4: Row-by-row migration conservation verifier comparing against the pre-migration baseline.
 * Checks every freight order's currency/borne_by/soft-delete/effective amount, every execution allocation,
 * every existing other cost, every (execution, currency) profit snapshot (isolating approved corrections from unexpected diffs),
 * and every per-source/per-currency AR/AP ledger balance.
 */
export async function verifyBusinessCostMigrationConservation(
  client: Queryable,
  baseline: BusinessCostMigrationBaseline,
): Promise<MigrationConservationReport> {
  const freightItemMismatches: MigrationConservationReport['freightItemMismatches'] = []
  const freightAllocationMismatches: MigrationConservationReport['freightAllocationMismatches'] = []
  const orderAllocationSumMismatches: MigrationConservationReport['orderAllocationSumMismatches'] = []
  const existingOtherCostMismatches: MigrationConservationReport['existingOtherCostMismatches'] = []
  const arApLedgerMismatches: MigrationConservationReport['arApLedgerMismatches'] = []
  const approvedSnapshotCorrections: MigrationConservationReport['approvedSnapshotCorrections'] = []
  const unexpectedSnapshotDiffs: MigrationConservationReport['unexpectedSnapshotDiffs'] = []

  // Load all migrated and existing other_cost_items + entries
  const ociRows = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string | null
        currency: string
        borne_by: string
        allocation_scope: string
        legacy_freight_order_id: string | null
        deleted_at: Date | string | null
      }
    >(
      `SELECT id, code, currency, borne_by, allocation_scope, legacy_freight_order_id, deleted_at
       FROM public.other_cost_items`,
    )
  ).rows
  const ociById = new Map(ociRows.map((r) => [String(r.id), r]))
  const ociByLegacyFo = new Map(
    ociRows.filter((r) => r.legacy_freight_order_id).map((r) => [String(r.legacy_freight_order_id), r]),
  )

  const oceRows = (
    await client.query<QueryResultRow & { cost_item_id: string; entry_type: string; amount: string }>(
      `SELECT cost_item_id, entry_type, amount FROM public.other_cost_entries`,
    )
  ).rows
  const effFenByItem = new Map<string, bigint>()
  for (const e of oceRows) {
    const fen = parseMoneyToFen(e.amount)
    const delta = e.entry_type === 'offset' ? -fen : fen
    effFenByItem.set(String(e.cost_item_id), (effFenByItem.get(String(e.cost_item_id)) ?? 0n) + delta)
  }

  // 1. Row-by-row check of every legacy freight order (currency, borne_by, deleted, amount, and every execution allocation)
  const execCols = (await safeCoreTableExists(client, 'public', 'executions'))
    ? await safeCoreTableColumns(client, 'public', 'executions')
    : new Set<string>()

  for (const baseFo of baseline.freightOrders) {
    const migrated = ociByLegacyFo.get(baseFo.freightOrderId)
    if (!migrated) {
      freightItemMismatches.push({ freightOrderId: baseFo.freightOrderId, reason: '缺失迁入的 other_cost_items 记录' })
      continue
    }
    if (migrated.currency !== baseFo.currency) {
      freightItemMismatches.push({
        freightOrderId: baseFo.freightOrderId,
        reason: `币种不一致（原 ${baseFo.currency}，新 ${migrated.currency}）`,
      })
    }
    if (migrated.borne_by !== baseFo.borneBy) {
      freightItemMismatches.push({
        freightOrderId: baseFo.freightOrderId,
        reason: `承担方不一致（原 ${baseFo.borneBy}，新 ${migrated.borne_by}）`,
      })
    }
    if (Boolean(migrated.deleted_at) !== baseFo.deleted) {
      freightItemMismatches.push({
        freightOrderId: baseFo.freightOrderId,
        reason: `软删状态不一致（原 ${String(baseFo.deleted)}，新 ${String(Boolean(migrated.deleted_at))}）`,
      })
    }
    const migratedEff = formatFenToMoney(effFenByItem.get(String(migrated.id)) ?? 0n)
    if (migratedEff !== baseFo.amount) {
      freightItemMismatches.push({
        freightOrderId: baseFo.freightOrderId,
        reason: `有效金额不一致（原 ${baseFo.amount}，新 ${migratedEff}）`,
      })
    }

    // Check every execution allocation for this freight order
    if (baseFo.allocations.length > 0) {
      const allocRows = (
        await client.query<
          QueryResultRow & {
            fulfillment_line_id: string | null
            legacy_execution_id: string | null
            allocated_amount: string
          }
        >(
          `SELECT fulfillment_line_id, legacy_execution_id, allocated_amount
           FROM public.other_cost_order_allocations
           WHERE cost_item_id = $1`,
          [migrated.id],
        )
      ).rows

      // Reconstruct per-execution allocation from migrated order_allocations
      const actualByExec = new Map<string, bigint>()
      for (const a of allocRows) {
        const amtFen = parseMoneyToFen(a.allocated_amount)
        if (a.legacy_execution_id) {
          actualByExec.set(
            String(a.legacy_execution_id),
            (actualByExec.get(String(a.legacy_execution_id)) ?? 0n) + amtFen,
          )
        } else if (a.fulfillment_line_id && execCols.has('pacta_fulfillment_line_id')) {
          const sibs = (
            await client.query<QueryResultRow & { id: string; quantity: string }>(
              `SELECT id, quantity FROM public.executions
               WHERE pacta_fulfillment_line_id = $1
               ORDER BY id ASC`,
              [a.fulfillment_line_id],
            )
          ).rows
          if (sibs.length === 1) {
            const eid = String(sibs[0]!.id)
            actualByExec.set(eid, (actualByExec.get(eid) ?? 0n) + amtFen)
          } else if (sibs.length > 1) {
            const split = allocateFenByWeights(
              amtFen,
              sibs.map((s) => ({ key: String(s.id), weight: parseWeightToTenThousandths(s.quantity) })),
            )
            for (const [eid, share] of split.entries()) {
              actualByExec.set(eid, (actualByExec.get(eid) ?? 0n) + share)
            }
          }
        }
      }

      for (const expectedAlloc of baseFo.allocations) {
        const actualStr = formatFenToMoney(actualByExec.get(expectedAlloc.executionId) ?? 0n)
        if (actualStr !== expectedAlloc.amount) {
          freightAllocationMismatches.push({
            freightOrderId: baseFo.freightOrderId,
            executionId: expectedAlloc.executionId,
            expected: expectedAlloc.amount,
            actual: actualStr,
          })
        }
      }
    }
  }

  // 2. Check all active order_allocated items conserve SUM(allocated_amount) === effective_amount
  const allocSums = (
    await client.query<QueryResultRow & { cost_item_id: string; alloc_sum: string }>(
      `SELECT cost_item_id, COALESCE(SUM(allocated_amount), 0)::text AS alloc_sum
       FROM public.other_cost_order_allocations
       GROUP BY cost_item_id`,
    )
  ).rows
  const allocSumByItem = new Map(allocSums.map((r) => [String(r.cost_item_id), parseMoneyToFen(r.alloc_sum)]))
  for (const oci of ociRows) {
    if (oci.deleted_at || oci.allocation_scope !== 'order_allocated') continue
    const effFen = effFenByItem.get(String(oci.id)) ?? 0n
    const allocFen = allocSumByItem.get(String(oci.id)) ?? 0n
    if (effFen !== allocFen) {
      orderAllocationSumMismatches.push({
        costItemId: String(oci.id),
        code: oci.code,
        effectiveAmount: formatFenToMoney(effFen),
        allocatedSum: formatFenToMoney(allocFen),
      })
    }
  }

  // 3. Row-by-row check of existing other_cost_items
  for (const baseOther of baseline.existingOtherCosts) {
    const after = ociById.get(baseOther.costItemId)
    if (!after) {
      existingOtherCostMismatches.push({ costItemId: baseOther.costItemId, reason: '存量杂费记录丢失' })
      continue
    }
    if (after.currency !== baseOther.currency) {
      existingOtherCostMismatches.push({
        costItemId: baseOther.costItemId,
        reason: `币种变化（原 ${baseOther.currency}，新 ${after.currency}）`,
      })
    }
    if (Boolean(after.deleted_at) !== baseOther.deleted) {
      existingOtherCostMismatches.push({ costItemId: baseOther.costItemId, reason: '软删状态变化' })
    }
    const afterEff = formatFenToMoney(effFenByItem.get(baseOther.costItemId) ?? 0n)
    if (afterEff !== baseOther.effectiveAmount) {
      existingOtherCostMismatches.push({
        costItemId: baseOther.costItemId,
        reason: `有效金额变化（原 ${baseOther.effectiveAmount}，新 ${afterEff}）`,
      })
    }
  }

  // 4. Per-(execution, currency) profit_snapshots check (separate approved corrections from unexpected diffs)
  if (await safeCoreTableExists(client, 'public', 'profit_snapshots')) {
    for (const baseSnap of baseline.executionSnapshots) {
      const afterSnap = (
        await client.query<
          QueryResultRow & {
            freight_cost_amount: string
            contribution_margin_amount: string
          }
        >(
          `SELECT freight_cost_amount, contribution_margin_amount
           FROM public.profit_snapshots
           WHERE execution_id = $1
           ORDER BY revision DESC
           LIMIT 1`,
          [baseSnap.executionId],
        )
      ).rows[0]
      if (!afterSnap) {
        unexpectedSnapshotDiffs.push({
          executionId: baseSnap.executionId,
          currency: baseSnap.currency,
          beforeFreight: baseSnap.freightCostAmount,
          afterFreight: 'MISSING',
          beforeMargin: baseSnap.contributionMarginAmount,
          afterMargin: 'MISSING',
        })
        continue
      }
      const afterFreight = formatFenToMoney(parseMoneyToFen(afterSnap.freight_cost_amount))
      const afterMargin = formatFenToMoney(parseMoneyToFen(afterSnap.contribution_margin_amount))
      if (afterFreight === baseSnap.freightCostAmount && afterMargin === baseSnap.contributionMarginAmount) {
        continue
      }
      // Verify whether this diff exactly equals an approved correction (Pacta missed refresh or cross-currency isolation)
      const expectedFreightFen = parseMoneyToFen(baseSnap.expectedSameCurrencyFreightAfterFix)
      const afterFreightFen = parseMoneyToFen(afterFreight)
      const expectedMarginFen =
        parseMoneyToFen(baseSnap.revenueAmount) -
        parseMoneyToFen(baseSnap.purchaseCostAmount) -
        expectedFreightFen -
        parseMoneyToFen(baseSnap.allocatedDirectCostAmount)
      if (afterFreightFen === expectedFreightFen && parseMoneyToFen(afterMargin) === expectedMarginFen) {
        const reason =
          parseMoneyToFen(baseSnap.freightCostAmount) < afterFreightFen
            ? 'pacta_missed_snapshot_refresh'
            : 'cross_currency_freight_isolation'
        approvedSnapshotCorrections.push({
          executionId: baseSnap.executionId,
          currency: baseSnap.currency,
          reason,
          beforeFreight: baseSnap.freightCostAmount,
          afterFreight,
          beforeMargin: baseSnap.contributionMarginAmount,
          afterMargin,
        })
      } else {
        unexpectedSnapshotDiffs.push({
          executionId: baseSnap.executionId,
          currency: baseSnap.currency,
          beforeFreight: baseSnap.freightCostAmount,
          afterFreight,
          beforeMargin: baseSnap.contributionMarginAmount,
          afterMargin,
        })
      }
    }
  }

  // 5. Per-source, per-currency AR/AP ledger check (reconciled, invoiced, paid, remaining)
  for (const baseArAp of baseline.arApFreightLedgers) {
    const migrated = ociByLegacyFo.get(baseArAp.legacyFreightOrderId)
    if (!migrated) {
      arApLedgerMismatches.push({
        legacyFreightOrderId: baseArAp.legacyFreightOrderId,
        currency: baseArAp.currency,
        reason: '未找到对应的迁入费用单',
      })
      continue
    }
    const afterBaseAmt = formatFenToMoney(effFenByItem.get(String(migrated.id)) ?? 0n)
    const afterLedger = await computeRawArApFreightBalance(
      client,
      [
        { sourceType: 'freight_order', sourceId: baseArAp.legacyFreightOrderId },
        { sourceType: 'other_cost_item', sourceId: String(migrated.id) },
      ],
      afterBaseAmt,
    )
    const checks: Array<[string, string, string]> = [
      ['reconciled', baseArAp.reconciledAmount, formatFenToMoney(afterLedger.reconciledFen)],
      ['invoiced', baseArAp.invoicedAmount, formatFenToMoney(afterLedger.invoicedFen)],
      ['directPaid', baseArAp.directPaidAmount, formatFenToMoney(afterLedger.directPaidFen)],
      ['invoicePaid', baseArAp.invoicePaidAmount, formatFenToMoney(afterLedger.invoicePaidFen)],
      ['remaining', baseArAp.remainingAmount, formatFenToMoney(afterLedger.remainingFen)],
    ]
    for (const [label, beforeVal, afterVal] of checks) {
      if (beforeVal !== afterVal) {
        arApLedgerMismatches.push({
          legacyFreightOrderId: baseArAp.legacyFreightOrderId,
          currency: baseArAp.currency,
          reason: `${label} 余额不一致（迁前 ${beforeVal}，迁后 ${afterVal}）`,
        })
      }
    }
  }

  const passed =
    freightItemMismatches.length === 0 &&
    freightAllocationMismatches.length === 0 &&
    orderAllocationSumMismatches.length === 0 &&
    existingOtherCostMismatches.length === 0 &&
    arApLedgerMismatches.length === 0 &&
    unexpectedSnapshotDiffs.length === 0

  return {
    passed,
    freightItemMismatches,
    freightAllocationMismatches,
    orderAllocationSumMismatches,
    existingOtherCostMismatches,
    arApLedgerMismatches,
    approvedSnapshotCorrections,
    unexpectedSnapshotDiffs,
  }
}

/**
 * Hard Constraint #4: Safe rollback boundary strictly limited to the quiescent (write-paused) window
 * with zero post-migration writes. If ANY migrated cost item received post-migration entries,
 * AR/AP statements/invoices/payments, Pacta invoice submissions, or header edits after `migrationCutoffAt`,
 * rollback immediately aborts and returns the full list of incremental records to preserve & reconcile first.
 */
export async function rollbackMigratedFreightInQuiescentWindow(
  client: Queryable,
  options: {
    migrationCutoffAt: string
    /**
     * Hard Constraint #4: Direct rollback is STRICTLY limited to a write-paused migration window.
     * Callers MUST explicitly hold and confirm write-freeze protection (`writeFreezeActive: true`).
     */
    writeFreezeActive?: boolean
    writeFreezeLockKey?: string
  },
): Promise<MigrationRollbackResult> {
  if (options.writeFreezeActive !== true) {
    return {
      rolledBack: false,
      blocked: true,
      reason: '直接回退仅允许在仍持有停写保护的迁移窗口内执行（需显式传入 writeFreezeActive: true），已中止回退',
      deletedMigratedCostItems: 0,
      restoredStatementLines: 0,
      incrementalRecords: [],
    }
  }

  // Acquire exclusive transaction advisory lock for the migration rollback window
  await acquireAdvisoryXactLock(client, options.writeFreezeLockKey ?? 'trada:business_costs_migration_window')

  const migratedRows = (
    await client.query<
      QueryResultRow & { id: string; legacy_freight_order_id: string; updated_at: Date | string }
    >(
      `SELECT id, legacy_freight_order_id, updated_at
       FROM public.other_cost_items
       WHERE legacy_freight_order_id IS NOT NULL`,
    )
  ).rows

  if (migratedRows.length === 0) {
    return {
      rolledBack: true,
      blocked: false,
      reason: null,
      deletedMigratedCostItems: 0,
      restoredStatementLines: 0,
      incrementalRecords: [],
    }
  }

  const migratedIds = migratedRows.map((r) => String(r.id))
  const expectedKeyByCostId = new Map(migratedRows.map((r) => [String(r.id), `legacy-freight:${r.legacy_freight_order_id}`]))
  const cutoffMs = new Date(options.migrationCutoffAt).getTime()
  const incrementalRecords: MigrationRollbackResult['incrementalRecords'] = []

  // 1. Detect post-migration edits on migrated cost items
  for (const r of migratedRows) {
    const updatedMs = new Date(r.updated_at).getTime()
    if (Number.isFinite(cutoffMs) && Number.isFinite(updatedMs) && updatedMs > cutoffMs) {
      incrementalRecords.push({
        kind: 'cost_item_modified',
        costItemId: String(r.id),
        recordId: String(r.id),
        detail: `迁入费用单在停写窗口后发生修改（updated_at=${new Date(updatedMs).toISOString()}）`,
      })
    }
  }

  const ph = migratedIds.map((_, i) => `$${i + 1}`).join(', ')

  // 2. Detect post-migration entries (e.g., reconciliation / actual / offset appended after cutover)
  if (await safeCoreTableExists(client, 'public', 'other_cost_entries')) {
    const entryRows = (
      await client.query<QueryResultRow & { id: string; cost_item_id: string; idempotency_key: string; entry_type: string; amount: string }>(
        `SELECT id, cost_item_id, idempotency_key, entry_type, amount
         FROM public.other_cost_entries
         WHERE cost_item_id IN (${ph})`,
        migratedIds,
      )
    ).rows
    for (const e of entryRows) {
      const expected = expectedKeyByCostId.get(String(e.cost_item_id))
      if (e.idempotency_key !== expected) {
        incrementalRecords.push({
          kind: 'other_cost_entry',
          costItemId: String(e.cost_item_id),
          recordId: String(e.id),
          detail: `新增流水 ${e.entry_type}=${e.amount} (key=${e.idempotency_key})`,
        })
      }
    }
  }

  // 3. Detect post-migration AR/AP records referencing `source_type = 'other_cost_item'`
  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const rows = (
      await client.query<QueryResultRow & { id: string; source_id: string; statement_id: string }>(
        `SELECT id, source_id, statement_id
         FROM public.ar_ap_statement_lines
         WHERE source_type = 'other_cost_item' AND source_id IN (${ph})`,
        migratedIds,
      )
    ).rows
    for (const r of rows) {
      incrementalRecords.push({
        kind: 'ar_ap_statement_line',
        costItemId: String(r.source_id),
        recordId: String(r.id),
        detail: `切换后新进入对账单 ${r.statement_id}`,
      })
    }
  }
  if (await safeCoreTableExists(client, 'public', 'ar_ap_invoice_allocations')) {
    const rows = (
      await client.query<QueryResultRow & { id: string; source_id: string; invoice_id: string }>(
        `SELECT id, source_id, invoice_id
         FROM public.ar_ap_invoice_allocations
         WHERE source_type = 'other_cost_item' AND source_id IN (${ph})`,
        migratedIds,
      )
    ).rows
    for (const r of rows) {
      incrementalRecords.push({
        kind: 'ar_ap_invoice_allocation',
        costItemId: String(r.source_id),
        recordId: String(r.id),
        detail: `切换后新关联发票 ${r.invoice_id}`,
      })
    }
  }
  if (await safeCoreTableExists(client, 'public', 'ar_ap_payment_allocations')) {
    const rows = (
      await client.query<QueryResultRow & { id: string; source_id: string; payment_id: string }>(
        `SELECT id, source_id, payment_id
         FROM public.ar_ap_payment_allocations
         WHERE source_type = 'other_cost_item' AND source_id IN (${ph})`,
        migratedIds,
      )
    ).rows
    for (const r of rows) {
      incrementalRecords.push({
        kind: 'ar_ap_payment_allocation',
        costItemId: String(r.source_id),
        recordId: String(r.id),
        detail: `切换后新关联收付款 ${r.payment_id}`,
      })
    }
  }

  // 4. Detect post-migration Pacta invoice submissions linking `other_cost_item`
  if (await safeCoreTableExists(client, 'pacta', 'invoice_submission_links')) {
    const rows = (
      await client.query<QueryResultRow & { id: string; target_id: string; submission_id: string }>(
        `SELECT id, target_id, submission_id
         FROM pacta.invoice_submission_links
         WHERE link_kind = 'other_cost_item' AND target_id IN (${ph})`,
        migratedIds,
      )
    ).rows
    for (const r of rows) {
      incrementalRecords.push({
        kind: 'pacta_invoice_submission',
        costItemId: String(r.target_id),
        recordId: String(r.id),
        detail: `切换后新关联 Pacta 发票投递单 ${r.submission_id}`,
      })
    }
  }

  // 5. Detect post-migration payment_reminder_settlements on `cost:<id>` that did NOT exist identically on `freight:<legacyId>`
  if (await safeCoreTableExists(client, 'public', 'payment_reminder_settlements')) {
    const costKeys = migratedIds.map((id) => `cost:${id}`)
    const legacyByCostId = new Map(migratedRows.map((r) => [String(r.id), String(r.legacy_freight_order_id)]))
    const legacyKeys = migratedRows.map((r) => `freight:${r.legacy_freight_order_id}`)
    const allKeys = [...costKeys, ...legacyKeys]
    const kPh = allKeys.map((_, i) => `$${i + 1}`).join(', ')
    const remRows = (
      await client.query<
        QueryResultRow & {
          reminder_key: string
          direction: string
          settled_at: Date | string
          settled_by_auth_user_id: string
          note: string | null
        }
      >(
        `SELECT reminder_key, direction, settled_at, settled_by_auth_user_id, note
         FROM public.payment_reminder_settlements
         WHERE reminder_key IN (${kPh})`,
        allKeys,
      )
    ).rows
    const remByKey = new Map(remRows.map((r) => [String(r.reminder_key), r]))
    const toTs = (v: Date | string) => {
      const ms = new Date(v).getTime()
      return Number.isFinite(ms) ? ms : String(v)
    }

    for (const cid of migratedIds) {
      const newRem = remByKey.get(`cost:${cid}`)
      if (!newRem) continue
      const legacyId = legacyByCostId.get(cid)
      const oldRem = legacyId ? remByKey.get(`freight:${legacyId}`) : undefined
      const isIdenticalCopy =
        Boolean(oldRem) &&
        oldRem!.direction === newRem.direction &&
        oldRem!.settled_by_auth_user_id === newRem.settled_by_auth_user_id &&
        (oldRem!.note ?? '') === (newRem.note ?? '') &&
        toTs(oldRem!.settled_at) === toTs(newRem.settled_at)
      if (!isIdenticalCopy) {
        incrementalRecords.push({
          kind: 'payment_reminder_settlement',
          costItemId: cid,
          recordId: `cost:${cid}`,
          detail: oldRem
            ? `切换后付款提醒结清记录被修改（cost:${cid} 与原 freight:${legacyId} 不一致）`
            : `切换后新办付款提醒结清记录（cost:${cid}）`,
        })
      }
    }
  }

  if (incrementalRecords.length > 0) {
    return {
      rolledBack: false,
      blocked: true,
      reason: `检测到 ${incrementalRecords.length} 条切换后新写入的业务费用/核平/票款增量，严禁在非停写窗口直接清理迁入行，请先保全并核对增量后再制定回切方案`,
      deletedMigratedCostItems: 0,
      restoredStatementLines: 0,
      incrementalRecords,
    }
  }

  // Quiescent window verified: safe to cleanly restore canonical keys and delete migrated rows
  let restoredStatementLines = 0
  if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
    const slCols = await safeCoreTableColumns(client, 'public', 'ar_ap_statement_lines')
    if (slCols.has('canonical_source_key')) {
      const legacyIds = migratedRows.map((r) => String(r.legacy_freight_order_id))
      const lPh = legacyIds.map((_, i) => `$${i + 1}`).join(', ')
      const res = await client.query(
        `UPDATE public.ar_ap_statement_lines
         SET canonical_source_key = 'freight_order:' || source_id
         WHERE source_type = 'freight_order' AND source_id IN (${lPh})`,
        legacyIds,
      )
      restoredStatementLines = res.rowCount ?? 0
    }
  }

  if (await safeCoreTableExists(client, 'public', 'payment_reminder_settlements')) {
    const costKeys = migratedIds.map((id) => `cost:${id}`)
    const kPh = costKeys.map((_, i) => `$${i + 1}`).join(', ')
    await client.query(`DELETE FROM public.payment_reminder_settlements WHERE reminder_key IN (${kPh})`, costKeys)
  }

  if (await safeCoreTableExists(client, 'public', 'other_cost_allocation_ledger')) {
    await client.query(`DELETE FROM public.other_cost_allocation_ledger WHERE cost_item_id IN (${ph})`, migratedIds)
  }
  if (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')) {
    await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id IN (${ph})`, migratedIds)
  }
  if (await safeCoreTableExists(client, 'public', 'other_cost_contracts')) {
    await client.query(`DELETE FROM public.other_cost_contracts WHERE cost_item_id IN (${ph})`, migratedIds)
  }
  if (await safeCoreTableExists(client, 'public', 'other_cost_entries')) {
    await client.query(`DELETE FROM public.other_cost_entries WHERE cost_item_id IN (${ph})`, migratedIds)
  }
  const delRes = await client.query(`DELETE FROM public.other_cost_items WHERE id IN (${ph})`, migratedIds)

  return {
    rolledBack: true,
    blocked: false,
    reason: null,
    deletedMigratedCostItems: delRes.rowCount ?? 0,
    restoredStatementLines,
    incrementalRecords: [],
  }
}

export { computeSameCurrencyOrderCostsForExecution }
