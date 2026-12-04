import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import {
  FolioContractError,
  getFolioContract,
  updateFolioContract,
  type FolioContract,
  type FolioContractProductQuotaInput,
} from './contracts.js'
import type { Queryable } from './sequences.js'

export interface OverrideInTransitBatchItem {
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  productId: string
  pickupDate: string | null
  allocatedBoxQty: number
  executionId: string | null
  isFinanciallyLocked: boolean
  lockReason: string | null
}

export interface OverrideProductImpactSummary {
  productId: string
  currentAgreedQuantity: number | null
  agreedUnit: string | null
  lockedBoxQty: number
  inTransitUnlockedBoxQty: number
  totalFulfilledBoxQty: number
  remainingUnshippedQty: number | null
}

export interface ParentOverrideImpactReport {
  parentContractId: string
  parentCode: string
  parentTitle: string
  products: OverrideProductImpactSummary[]
  lockedBatches: OverrideInTransitBatchItem[]
  inTransitUnlockedBatches: OverrideInTransitBatchItem[]
}

export interface OverrideRetroactiveGrant {
  id: string
  addendumContractId: string
  parentContractId: string
  executionId: string
  authorizedByAuthUserId: string
  authorizedAt: string
  consumedAt: string | null
}

function isRelationMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: string; message?: string }
  if (e.code === '42P01' || e.code === '3F000') return true
  const msg = String(e.message ?? '').toLowerCase()
  return (
    (msg.includes('relation') && msg.includes('does not exist')) ||
    (msg.includes('schema') && msg.includes('does not exist'))
  )
}

function isColumnMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: string; message?: string }
  if (e.code === '42703') return true
  const msg = String(e.message ?? '').toLowerCase()
  return msg.includes('column') && msg.includes('does not exist')
}

async function tableExists(client: Queryable, schema: string, table: string): Promise<boolean> {
  const res = await client.query<QueryResultRow & { table_schema: string }>(
    `SELECT table_schema FROM information_schema.tables WHERE table_name = $1`,
    [table],
  )
  if (res.rows.some((r) => String(r.table_schema) === schema)) return true
  if (res.rows.length === 0) return false
  // pg-mem reports non-public tables under table_schema = 'public'; verify exact schema only in that case.
  if (schema !== 'public' && res.rows.some((r) => String(r.table_schema) === 'public')) {
    try {
      await client.query(`SELECT 1 FROM ${schema}.${table} LIMIT 0`)
      return true
    } catch (err) {
      if (isRelationMissingError(err)) return false
      throw err
    }
  }
  return false
}

async function columnExists(client: Queryable, schema: string, table: string, column: string): Promise<boolean> {
  const res = await client.query<QueryResultRow & { table_schema: string }>(
    `SELECT table_schema FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
    [table, column],
  )
  if (res.rows.some((r) => String(r.table_schema) === schema)) return true
  if (res.rows.length === 0) return false
  if (schema !== 'public' && res.rows.some((r) => String(r.table_schema) === 'public')) {
    try {
      await client.query(`SELECT ${column} FROM ${schema}.${table} LIMIT 0`)
      return true
    } catch (err) {
      if (isColumnMissingError(err) || isRelationMissingError(err)) return false
      throw err
    }
  }
  return false
}

function wrapLockCheckError(err: unknown): never {
  if (err instanceof FolioContractError) throw err
  const detail = err instanceof Error ? err.message : String(err)
  throw new FolioContractError(
    'OVERRIDE_LOCK_CHECK_FAILED',
    `财务锁账状态核验失败，已中止修订覆盖以防误改已锁账批次（${detail}）`,
    503,
  )
}

async function queryFinanciallyLockedExecutionIds(
  client: Queryable,
  executionIds: string[],
  contractId: string | null,
): Promise<Map<string, string>> {
  const lockedReasons = new Map<string, string>()
  if (!executionIds.length) return lockedReasons

  try {
    const hasSettlementPeriods = await tableExists(client, 'public', 'settlement_periods')

    if (hasSettlementPeriods) {
      const placeholders = executionIds.map((_, i) => `$${i + 1}`).join(', ')
      const lineLocks = (
        await client.query<QueryResultRow & { execution_id: string }>(
          `SELECT DISTINCT sl.execution_id
           FROM settlement_lines sl
           JOIN settlement_revisions sr ON sr.id = sl.revision_id
           JOIN settlement_periods sp ON sp.id = sr.period_id
           WHERE sl.execution_id IN (${placeholders}) AND sp.status = 'confirmed'`,
          executionIds,
        )
      ).rows
      for (const row of lineLocks) {
        lockedReasons.set(String(row.execution_id), '已财务对账确认锁账')
      }

      if (contractId) {
        const execDates = (
          await client.query<QueryResultRow & { id: string; execution_date: string | Date }>(
            `SELECT id, execution_date FROM executions WHERE id IN (${placeholders})`,
            executionIds,
          )
        ).rows
        for (const ex of execDates) {
          if (lockedReasons.has(ex.id)) continue
          const dateStr =
            ex.execution_date instanceof Date
              ? ex.execution_date.toISOString().slice(0, 10)
              : String(ex.execution_date).slice(0, 10)
          const periodLock = await client.query(
            `SELECT 1 FROM settlement_periods
             WHERE legal_contract_id = $1 AND status = 'confirmed' AND $2 BETWEEN period_start AND period_end
             LIMIT 1`,
            [contractId, dateStr],
          )
          if (periodLock.rowCount) {
            lockedReasons.set(ex.id, '归属已财务确认锁账期间')
          }
        }
      }
    }

    const hasReminderSettlements = await tableExists(client, 'public', 'payment_reminder_settlements')
    if (hasReminderSettlements) {
      const reminderKeys = executionIds.flatMap((id) => [`exec-pay:${id}`, `exec-rec:${id}`])
      const keyPh = reminderKeys.map((_, i) => `$${i + 1}`).join(', ')
      const reminderLocks = (
        await client.query<QueryResultRow & { reminder_key: string }>(
          `SELECT reminder_key FROM payment_reminder_settlements WHERE reminder_key IN (${keyPh})`,
          reminderKeys,
        )
      ).rows
      for (const row of reminderLocks) {
        const execId = String(row.reminder_key).replace(/^exec-(pay|rec):/, '')
        if (!lockedReasons.has(execId)) {
          lockedReasons.set(execId, '已在收付款提醒中人工标记结清')
        }
      }
    }
  } catch (err) {
    // STRICT: NEVER swallow lock-check query failures and return an empty set!
    wrapLockCheckError(err)
  }

  return lockedReasons
}

/**
 * Inspects a parent contract's 3-segment fulfillment boundary for an `override` addendum
 * (TRADA-15 Rule 4.2 & Decision 2A):
 * - Segment A: Financially locked / settled batches (strictly forbidden to mutate)
 * - Segment B: Dispatched/in-transit unlocked batches (protected by default; only recalculated if explicitly checked)
 * - Segment C: Unshipped remaining quota (automatically takes new override terms)
 */
export async function inspectParentOverrideImpact(
  client: Queryable,
  parentContractId: string,
): Promise<ParentOverrideImpactReport> {
  const parent = await getFolioContract(client, parentContractId)
  if (!parent) {
    throw new FolioContractError('NOT_FOUND', '前序父合同不存在', 404)
  }

  let hasPacta = false
  let hasRicherExecutions = false
  try {
    hasPacta = await tableExists(client, 'pacta', 'contract_allocations')
    hasRicherExecutions = await tableExists(client, 'public', 'executions')
  } catch (err) {
    wrapLockCheckError(err)
  }

  let richerContractId: string | null = null
  if (hasRicherExecutions) {
    try {
      const hasLegalContracts = await tableExists(client, 'public', 'legal_contracts')
      if (hasLegalContracts) {
        const lcRow = (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM legal_contracts WHERE folio_contract_id = $1 LIMIT 1`,
            [parentContractId],
          )
        ).rows[0]
        richerContractId = lcRow?.id ?? null
      }
    } catch (err) {
      wrapLockCheckError(err)
    }
  }

  const lockedBatches: OverrideInTransitBatchItem[] = []
  const inTransitUnlockedBatches: OverrideInTransitBatchItem[] = []
  const lockedQtyByProduct = new Map<string, number>()
  const inTransitQtyByProduct = new Map<string, number>()
  const fulfilledQtyByProduct = new Map<string, number>()

  if (hasPacta) {
    const allocRows = (
      await client.query<
        QueryResultRow & {
          allocation_id: string
          contract_direction: 'purchase' | 'sale'
          fulfillment_line_id: string
          dispatch_batch_id: string
          batch_code: string
          product_id: string
          pickup_date: Date | string | null
          pickup_status: string
          receipt_status: string
          allocated_ordered_box_qty: number | string
          allocated_pickup_box_qty: number | string | null
          allocated_received_box_qty: number | string | null
          fulfillment_role?: string | null
        }
      >(
        `SELECT ca.id AS allocation_id,
                ca.contract_direction,
                ca.fulfillment_line_id,
                fl.dispatch_batch_id,
                db.code AS batch_code,
                ca.product_id,
                db.pickup_date,
                fl.pickup_status,
                fl.receipt_status,
                ca.allocated_ordered_box_qty,
                ca.allocated_pickup_box_qty,
                ca.allocated_received_box_qty,
                ca.fulfillment_role
         FROM pacta.contract_allocations ca
         JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE ca.folio_contract_id = $1
           AND ca.allocation_status <> 'cancelled'
           AND COALESCE(ca.fulfillment_role, 'direct_fulfillment') = 'direct_fulfillment'
           AND db.fulfillment_status <> 'cancelled'
           AND db.deleted_at IS NULL`,
        [parentContractId],
      )
    ).rows

    interface ExecMeta {
      id: string
      fulfillmentLineId: string
      purchaseAllocationId: string | null
      saleAllocationId: string | null
      quantity: number
    }

    const lineIds = [...new Set(allocRows.map((r) => r.fulfillment_line_id))]
    const execsByLineId = new Map<string, ExecMeta[]>()
    const allExecIds: string[] = []

    if (hasRicherExecutions && lineIds.length > 0) {
      try {
        const hasExecDeletedAt = await columnExists(client, 'public', 'executions', 'deleted_at')
        const hasPurchaseAllocCol = await columnExists(client, 'public', 'executions', 'pacta_purchase_allocation_id')
        const hasSaleAllocCol = await columnExists(client, 'public', 'executions', 'pacta_sale_allocation_id')
        const linePh = lineIds.map((_, i) => `$${i + 1}`).join(', ')
        const selectAllocCols = `${hasPurchaseAllocCol ? 'pacta_purchase_allocation_id' : 'NULL::text AS pacta_purchase_allocation_id'}, ${hasSaleAllocCol ? 'pacta_sale_allocation_id' : 'NULL::text AS pacta_sale_allocation_id'}`
        const execRows = (
          await client.query<
            QueryResultRow & {
              id: string
              pacta_fulfillment_line_id: string
              pacta_purchase_allocation_id: string | null
              pacta_sale_allocation_id: string | null
              quantity: string | number
            }
          >(
            `SELECT id, pacta_fulfillment_line_id, ${selectAllocCols}, quantity
             FROM executions
             WHERE pacta_fulfillment_line_id IN (${linePh})${hasExecDeletedAt ? ' AND deleted_at IS NULL' : ''}
             ORDER BY id ASC`,
            lineIds,
          )
        ).rows
        for (const ex of execRows) {
          const lineId = String(ex.pacta_fulfillment_line_id)
          const meta: ExecMeta = {
            id: String(ex.id),
            fulfillmentLineId: lineId,
            purchaseAllocationId: ex.pacta_purchase_allocation_id ? String(ex.pacta_purchase_allocation_id) : null,
            saleAllocationId: ex.pacta_sale_allocation_id ? String(ex.pacta_sale_allocation_id) : null,
            quantity: Number(ex.quantity) || 0,
          }
          const list = execsByLineId.get(lineId) ?? []
          list.push(meta)
          execsByLineId.set(lineId, list)
          allExecIds.push(meta.id)
        }
      } catch (err) {
        wrapLockCheckError(err)
      }
    }

    const lockedReasons = await queryFinanciallyLockedExecutionIds(
      client,
      [...new Set(allExecIds)],
      richerContractId,
    )

    const seenExecIds = new Set<string>()

    for (const row of allocRows) {
      const pickupDateStr =
        row.pickup_date instanceof Date
          ? row.pickup_date.toISOString().slice(0, 10)
          : typeof row.pickup_date === 'string'
            ? row.pickup_date.slice(0, 10)
            : null

      const lineExecs = execsByLineId.get(row.fulfillment_line_id) ?? []
      // Match ALL executions associated with this allocation (supports 1:N multi-execution splits per fulfillment_line!)
      const matchedExecs = lineExecs.filter((ex) => {
        if (row.contract_direction === 'purchase') {
          return ex.purchaseAllocationId === row.allocation_id || (ex.purchaseAllocationId === null && ex.saleAllocationId === null)
        }
        return ex.saleAllocationId === row.allocation_id || (ex.purchaseAllocationId === null && ex.saleAllocationId === null)
      })
      const effectiveExecs = matchedExecs.length > 0 ? matchedExecs : lineExecs

      const isDispatched = row.receipt_status !== 'pending_receipt' || row.pickup_status === 'picked_up'

      if (effectiveExecs.length > 0) {
        for (const ex of effectiveExecs) {
          if (seenExecIds.has(ex.id)) continue
          seenExecIds.add(ex.id)
          const lockReason = lockedReasons.get(ex.id) ?? null
          const isLocked = lockReason !== null
          const execQty = ex.quantity > 0
            ? ex.quantity
            : Number(row.allocated_received_box_qty ?? row.allocated_pickup_box_qty ?? row.allocated_ordered_box_qty)

          fulfilledQtyByProduct.set(row.product_id, (fulfilledQtyByProduct.get(row.product_id) ?? 0) + execQty)

          const item: OverrideInTransitBatchItem = {
            fulfillmentLineId: row.fulfillment_line_id,
            dispatchBatchId: row.dispatch_batch_id,
            batchCode: row.batch_code,
            productId: row.product_id,
            pickupDate: pickupDateStr,
            allocatedBoxQty: execQty,
            executionId: ex.id,
            isFinanciallyLocked: isLocked,
            lockReason,
          }

          if (isLocked) {
            lockedBatches.push(item)
            lockedQtyByProduct.set(row.product_id, (lockedQtyByProduct.get(row.product_id) ?? 0) + execQty)
          } else if (isDispatched) {
            inTransitUnlockedBatches.push(item)
            inTransitQtyByProduct.set(row.product_id, (inTransitQtyByProduct.get(row.product_id) ?? 0) + execQty)
          }
        }
      } else {
        const committedWatermarkQty =
          row.receipt_status !== 'pending_receipt'
            ? Number(row.allocated_received_box_qty ?? row.allocated_pickup_box_qty ?? row.allocated_ordered_box_qty)
            : row.pickup_status === 'picked_up'
              ? Number(row.allocated_pickup_box_qty ?? row.allocated_ordered_box_qty)
              : Number(row.allocated_ordered_box_qty)

        fulfilledQtyByProduct.set(
          row.product_id,
          (fulfilledQtyByProduct.get(row.product_id) ?? 0) + committedWatermarkQty,
        )

        if (isDispatched && committedWatermarkQty > 0) {
          const item: OverrideInTransitBatchItem = {
            fulfillmentLineId: row.fulfillment_line_id,
            dispatchBatchId: row.dispatch_batch_id,
            batchCode: row.batch_code,
            productId: row.product_id,
            pickupDate: pickupDateStr,
            allocatedBoxQty: committedWatermarkQty,
            executionId: null,
            isFinanciallyLocked: false,
            lockReason: null,
          }
          inTransitUnlockedBatches.push(item)
          inTransitQtyByProduct.set(
            row.product_id,
            (inTransitQtyByProduct.get(row.product_id) ?? 0) + committedWatermarkQty,
          )
        }
      }
    }
  }

  const productIds = [...new Set([...parent.productIds, ...parent.productQuotas.map((q) => q.productId)])]
  const products: OverrideProductImpactSummary[] = productIds.map((productId) => {
    const quotas = parent.productQuotas.filter((q) => q.productId === productId)
    const currentAgreedQuantity = quotas.some((q) => q.agreedQuantity != null)
      ? quotas.reduce((acc, q) => acc + (q.agreedQuantity ?? 0), 0)
      : null
    const agreedUnit = quotas[0]?.agreedUnit ?? null
    const lockedBoxQty = lockedQtyByProduct.get(productId) ?? 0
    const inTransitUnlockedBoxQty = inTransitQtyByProduct.get(productId) ?? 0
    const totalFulfilledBoxQty = fulfilledQtyByProduct.get(productId) ?? 0
    const remainingUnshippedQty =
      currentAgreedQuantity !== null ? Number((currentAgreedQuantity - totalFulfilledBoxQty).toFixed(3)) : null
    return {
      productId,
      currentAgreedQuantity,
      agreedUnit,
      lockedBoxQty,
      inTransitUnlockedBoxQty,
      totalFulfilledBoxQty,
      remainingUnshippedQty,
    }
  })

  return {
    parentContractId: parent.id,
    parentCode: parent.code,
    parentTitle: parent.title,
    products,
    lockedBatches,
    inTransitUnlockedBatches,
  }
}

/**
 * Validates and applies an `override` addendum onto its parent contract:
 * 1. Hard-blocks reducing any product's agreed quantity below already financially locked or already fulfilled quantity.
 * 2. Hard-blocks attempting to retroactively recalculate any financially locked execution.
 * 3. Updates the parent contract's effective commercial terms & product quotas for all future unshipped fulfillment.
 * 4. Returns which unlocked in-transit execution IDs were explicitly approved for retroactive recalculation.
 */
export async function applyOverrideAddendumToParent(
  client: Queryable,
  addendum: FolioContract,
  options: {
    recalculateExecutionIds?: string[]
    actorAuthUserId: string
    actorDisplayName?: string | null
    originApp?: string
  },
): Promise<{
  updatedParent: FolioContract
  approvedRetroactiveExecutionIds: string[]
}> {
  if (addendum.documentNature !== 'addendum' || addendum.addendumMode !== 'override' || !addendum.parentContractId) {
    throw new FolioContractError('INVALID_OVERRIDE_ADDENDUM', '当前单据不是修订覆盖型补充协议', 400)
  }

  const parent = await getFolioContract(client, addendum.parentContractId)
  if (!parent) {
    throw new FolioContractError('NOT_FOUND', '目标前序父合同不存在', 404)
  }

  const impact = await inspectParentOverrideImpact(client, parent.id)
  const lockedExecSet = new Set(impact.lockedBatches.map((b) => b.executionId).filter((id): id is string => Boolean(id)))
  const requestedRetroIds = [...new Set((options.recalculateExecutionIds ?? []).filter(Boolean))]

  for (const reqId of requestedRetroIds) {
    if (lockedExecSet.has(reqId)) {
      throw new FolioContractError(
        'OVERRIDE_LOCKED_EXECUTION_FORBIDDEN',
        '修订覆盖严禁回溯已财务对账锁账或已结清的批次，如需调整差价请走红冲或差额补充单',
        409,
      )
    }
  }

  // Hard lower-bound check per product: new agreed quantity >= max(lockedBoxQty, totalFulfilledBoxQty)
  const addendumQtyByProduct = new Map<string, number>()
  for (const q of addendum.productQuotas) {
    if (q.agreedQuantity != null) {
      addendumQtyByProduct.set(q.productId, (addendumQtyByProduct.get(q.productId) ?? 0) + q.agreedQuantity)
    }
  }
  for (const prodImpact of impact.products) {
    const newQty = addendumQtyByProduct.get(prodImpact.productId)
    if (newQty === undefined) continue
    const floor = Math.max(prodImpact.lockedBoxQty, prodImpact.totalFulfilledBoxQty)
    if (newQty < floor) {
      throw new FolioContractError(
        'OVERRIDE_QTY_BELOW_FULFILLED_FLOOR',
        `修订后总量（${newQty}）低于已实际履约/已锁账数量（${floor}），无法覆盖`,
        400,
      )
    }
  }

  // Merge revised product quotas into parent contract (preserve untouched parent products)
  const mergedQuotas: FolioContractProductQuotaInput[] = []
  const overriddenProductIds = new Set(addendum.productQuotas.map((q) => q.productId))
  for (const existingQ of parent.productQuotas) {
    if (!overriddenProductIds.has(existingQ.productId)) {
      mergedQuotas.push({
        id: existingQ.id,
        productId: existingQ.productId,
        tierIndex: existingQ.tierIndex,
        tierLabel: existingQ.tierLabel,
        ratioPercent: existingQ.ratioPercent,
        agreedQuantity: existingQ.agreedQuantity,
        agreedUnit: existingQ.agreedUnit,
        unitWeightKg: existingQ.unitWeightKg,
        agreedQtyTon: existingQ.agreedQtyTon,
        quotaDeductionBasis: existingQ.quotaDeductionBasis,
        pricingMode: existingQ.pricingMode,
        unitPrice: existingQ.unitPrice,
        lineTotalAmount: existingQ.lineTotalAmount,
        taxRate: existingQ.taxRate,
        taxBasis: existingQ.taxBasis,
        tradeTerm: existingQ.tradeTerm,
        priceBasis: existingQ.priceBasis,
        paymentDays: existingQ.paymentDays,
      })
    }
  }
  for (const newQ of addendum.productQuotas) {
    const matchParent = parent.productQuotas.find(
      (pq) => pq.productId === newQ.productId && pq.tierIndex === newQ.tierIndex,
    )
    mergedQuotas.push({
      id: matchParent?.id,
      productId: newQ.productId,
      tierIndex: newQ.tierIndex,
      tierLabel: newQ.tierLabel ?? matchParent?.tierLabel ?? null,
      ratioPercent: newQ.ratioPercent ?? matchParent?.ratioPercent ?? null,
      agreedQuantity: newQ.agreedQuantity ?? matchParent?.agreedQuantity ?? null,
      agreedUnit: newQ.agreedUnit ?? matchParent?.agreedUnit ?? null,
      unitWeightKg: newQ.unitWeightKg ?? matchParent?.unitWeightKg ?? null,
      agreedQtyTon: newQ.agreedQtyTon ?? matchParent?.agreedQtyTon ?? null,
      quotaDeductionBasis: newQ.quotaDeductionBasis ?? matchParent?.quotaDeductionBasis ?? 'auto_direction',
      pricingMode: newQ.pricingMode,
      unitPrice: newQ.unitPrice !== null ? newQ.unitPrice : (matchParent?.unitPrice ?? null),
      lineTotalAmount: newQ.lineTotalAmount !== null ? newQ.lineTotalAmount : (matchParent?.lineTotalAmount ?? null),
      taxRate: newQ.taxRate !== null ? newQ.taxRate : (matchParent?.taxRate ?? null),
      taxBasis: newQ.taxBasis ?? matchParent?.taxBasis ?? null,
      tradeTerm: newQ.tradeTerm ?? matchParent?.tradeTerm ?? null,
      priceBasis: newQ.priceBasis ?? matchParent?.priceBasis ?? null,
      paymentDays: newQ.paymentDays !== null ? newQ.paymentDays : (matchParent?.paymentDays ?? null),
    })
  }

  const updatedParent = await updateFolioContract(client, parent.id, {
    expectedVersion: parent.version,
    title: parent.title,
    contractKind: parent.contractKind,
    documentNature: parent.documentNature,
    ownEntityIds: parent.ownEntityIds,
    counterpartyEntityIds: parent.counterpartyEntityIds,
    partyRolesSummary: parent.partyRolesSummary,
    customerGroupId: parent.customerGroupId,
    parentContractId: parent.parentContractId,
    addendumMode: parent.addendumMode,
    effectiveBoundaryDate: addendum.effectiveBoundaryDate ?? parent.effectiveBoundaryDate,
    parentTermsResolution: parent.parentTermsResolution,
    amountDiscrepancyConfirmed: parent.amountDiscrepancyConfirmed,
    amountDiscrepancyNote: parent.amountDiscrepancyNote,
    settlementCycle: addendum.settlementCycle ?? parent.settlementCycle,
    reconciliationDay: addendum.reconciliationDay ?? parent.reconciliationDay,
    reconciliationDaySecondary: addendum.reconciliationDaySecondary ?? parent.reconciliationDaySecondary,
    paymentAnchor: addendum.paymentAnchor ?? parent.paymentAnchor,
    signedDate: parent.signedDate,
    effectiveDate: parent.effectiveDate,
    expiryDate: addendum.expiryDate ?? parent.expiryDate,
    currency: addendum.currency ?? parent.currency,
    totalAmount: addendum.totalAmount !== null ? addendum.totalAmount : parent.totalAmount,
    commercialTermsScope: parent.commercialTermsScope,
    taxBasis: addendum.taxBasis ?? parent.taxBasis,
    tradeTerm: addendum.tradeTerm ?? parent.tradeTerm,
    priceBasis: addendum.priceBasis ?? parent.priceBasis,
    paymentDays: addendum.paymentDays !== null ? addendum.paymentDays : parent.paymentDays,
    status: parent.status === 'archived' ? 'archived' : 'active',
    notes: parent.notes,
    fileIds: parent.files.map((f) => f.id),
    productIds: [...new Set(mergedQuotas.map((q) => q.productId))],
    productQuotas: mergedQuotas,
    actorAuthUserId: options.actorAuthUserId,
    actorDisplayName: options.actorDisplayName ?? null,
    originApp: options.originApp,
  })

  const allowedUnlockedExecSet = new Set(
    impact.inTransitUnlockedBatches.map((b) => b.executionId).filter((id): id is string => Boolean(id)),
  )
  const approvedRetroactiveExecutionIds = requestedRetroIds.filter((id) => allowedUnlockedExecSet.has(id))

  // Persist explicit retroactive recalculation authorizations so Richer resync ONLY recalculates
  // explicitly approved in-transit executions and preserves frozen unit prices on unchecked ones.
  if (approvedRetroactiveExecutionIds.length > 0) {
    const hasGrantTable = await tableExists(client, 'folio', 'override_retroactive_grants')
    if (hasGrantTable) {
      for (const execId of approvedRetroactiveExecutionIds) {
        await client.query(
          `INSERT INTO folio.override_retroactive_grants (
             id, addendum_contract_id, parent_contract_id, execution_id, authorized_by_auth_user_id
           ) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (addendum_contract_id, execution_id) DO NOTHING`,
          [randomUUID(), addendum.id, parent.id, execId, options.actorAuthUserId],
        )
      }
    }
  }

  return {
    updatedParent,
    approvedRetroactiveExecutionIds,
  }
}

/**
 * Lists persisted retroactive override grants for the specified execution IDs (unconsumed or active).
 */
export async function listActiveOverrideRetroactiveGrants(
  client: Queryable,
  executionIds: string[],
): Promise<OverrideRetroactiveGrant[]> {
  if (!executionIds.length) return []
  const hasGrantTable = await tableExists(client, 'folio', 'override_retroactive_grants')
  if (!hasGrantTable) return []
  const ph = executionIds.map((_, i) => `$${i + 1}`).join(', ')
  const res = await client.query<
    QueryResultRow & {
      id: string
      addendum_contract_id: string
      parent_contract_id: string
      execution_id: string
      authorized_by_auth_user_id: string
      authorized_at: Date | string
      consumed_at: Date | string | null
    }
  >(
    `SELECT id, addendum_contract_id, parent_contract_id, execution_id,
            authorized_by_auth_user_id, authorized_at, consumed_at
     FROM folio.override_retroactive_grants
     WHERE execution_id IN (${ph})
       AND consumed_at IS NULL
     ORDER BY authorized_at DESC`,
    executionIds,
  )
  return res.rows.map((r) => ({
    id: String(r.id),
    addendumContractId: String(r.addendum_contract_id),
    parentContractId: String(r.parent_contract_id),
    executionId: String(r.execution_id),
    authorizedByAuthUserId: String(r.authorized_by_auth_user_id),
    authorizedAt: r.authorized_at instanceof Date ? r.authorized_at.toISOString() : String(r.authorized_at),
    consumedAt:
      r.consumed_at == null
        ? null
        : r.consumed_at instanceof Date
          ? r.consumed_at.toISOString()
          : String(r.consumed_at),
  }))
}

/**
 * Marks persisted retroactive override grants as consumed after Richer resync applies the new price.
 */
export async function markOverrideRetroactiveGrantsConsumed(
  client: Queryable,
  grantIds: string[],
): Promise<void> {
  if (!grantIds.length) return
  const hasGrantTable = await tableExists(client, 'folio', 'override_retroactive_grants')
  if (!hasGrantTable) return
  const ph = grantIds.map((_, i) => `$${i + 1}`).join(', ')
  await client.query(
    `UPDATE folio.override_retroactive_grants SET consumed_at = NOW() WHERE id IN (${ph})`,
    grantIds,
  )
}
