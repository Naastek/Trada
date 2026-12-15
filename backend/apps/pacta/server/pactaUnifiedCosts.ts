import { randomUUID } from 'node:crypto'
import type { Pool, QueryResultRow } from 'pg'
import {
  acquireCanonicalSourceAndBatchLocks,
  allocateFenByWeights,
  computeBusinessCostOrderAllocations,
  findExecutionIdsForBusinessCost,
  formatFenToMoney,
  inspectBusinessCostClosedPeriod,
  inspectBusinessCostFinanceLock,
  isExecutionMonthLocked,
  parseMoneyToFen,
  recordBusinessCostAllocationLedgerDiffs,
  refreshUnsealedSnapshotsForExecutions,
  summarizeBusinessCostEntries,
  type BusinessCostAllocationBasis,
  type BusinessCostAllocationScope,
  type BusinessCostBorneBy,
  type BusinessCostCurrency,
  type BusinessCostWeightSource,
  type ComputedOrderAllocationRow,
} from '@trada/core-db/pacta-fulfillment'
import {
  folioEntityName,
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
  type Queryable,
} from '@trada/core-db/folio-read'
import { nextPactaCode } from '@trada/core-db/folio-master'
import type { PactaActor } from './auth.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import { hasPactaPermission } from './permissions.js'

const VALID_CURRENCIES = new Set(['CNY', 'USD', 'HKD', 'EUR'])
const VALID_COST_TYPES = new Set([
  'freight',
  'warehousing',
  'handling',
  'customs',
  'inspection',
  'insurance',
  'commission',
  'sample',
  'other',
])
const VALID_ALLOCATION_SCOPES = new Set<BusinessCostAllocationScope>(['order_allocated', 'contract_only'])
const VALID_ALLOCATION_BASES = new Set<BusinessCostAllocationBasis>([
  'auto_tonnage',
  'received_tonnage',
  'dispatched_tonnage',
  'manual_override',
])
const VALID_BORNE_BY = new Set<BusinessCostBorneBy>(['company', 'supplier', 'customer'])

export interface PactaBusinessExpenseOrderAllocationView {
  id: string
  dispatchBatchId: string | null
  batchCode: string | null
  fulfillmentLineId: string | null
  productName: string | null
  customerGroupId: string | null
  weightTon: string | null
  weightSource: string
  allocatedAmount: string
  isManualOverride: boolean
}

export interface PactaBusinessExpenseContractView {
  legalContractId: string | null
  folioContractId: string | null
  contractNumber: string | null
  title: string | null
  customerGroupId: string | null
  dealId?: string | null
  dealName?: string | null
}

export interface PactaBusinessExpenseDealView {
  dealId: string
  dealCode: string | null
  dealName: string
  customerGroupId: string | null
}

export interface PactaBusinessExpenseFinanceStatus {
  reconciliationStatus: 'unreconciled' | 'reconciling' | 'reconciled'
  invoiceStatus: 'uninvoiced' | 'partially_invoiced' | 'invoiced'
  settlementStatus: 'unsettled' | 'partially_settled' | 'settled'
  isLocked: boolean
}

export interface PactaBusinessExpenseView {
  id: string
  code: string | null
  referenceNo: string | null
  costType: string
  label: string
  allocationScope: BusinessCostAllocationScope
  allocationBasis: BusinessCostAllocationBasis | null
  borneBy: BusinessCostBorneBy
  currency: string
  dealId: string | null
  dealName: string | null
  deals: PactaBusinessExpenseDealView[]
  ownEntityId: string | null
  ownEntityName: string | null
  payeePartyId: string | null
  payeePartyName: string | null
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  externalTonnageNote: string | null
  notes: string
  status: 'estimated' | 'actual' | 'reconciled'
  /** Null when cross-group truncated so unauthorized totals are never leaked */
  grossAmount: string | null
  externalSharedTonnage: string | null
  externalSharedAmount: string | null
  estimatedAmount: string | null
  actualAmount: string | null
  offsetAmount: string | null
  claimDeductionAmount?: string | null
  effectiveAmount: string | null
  /** Sum of visible order allocations within the caller's authorized scope */
  scopedAllocatedTotal: string | null
  orderAllocations: PactaBusinessExpenseOrderAllocationView[]
  contracts: PactaBusinessExpenseContractView[]
  financeStatus: PactaBusinessExpenseFinanceStatus
  isScopeTruncated: boolean
  canEdit: boolean
  editBlockedReason: string | null
  createdAt: string
  updatedAt: string
}

export interface PactaBusinessExpenseOrderInput {
  dispatchBatchId?: string | null
  fulfillmentLineId?: string | null
  manualAllocatedAmount?: string | number | null
}

export interface PactaCreateBusinessExpenseInput {
  costType: string
  label: string
  referenceNo?: string | null
  allocationScope?: BusinessCostAllocationScope
  allocationBasis?: BusinessCostAllocationBasis | null
  borneBy?: BusinessCostBorneBy
  currency?: string
  entryType?: 'estimate' | 'actual'
  grossAmount?: string | number
  amount?: string | number
  occurredOn: string
  dealId?: string | null
  ownEntityId?: string | null
  payeePartyId?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  expectedPaymentDate?: string | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  notes?: string
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  contractIds?: string[]
  contractId?: string | null
}

export interface PactaUpdateBusinessExpenseInput {
  costType?: string
  label?: string
  referenceNo?: string | null
  allocationBasis?: BusinessCostAllocationBasis | null
  borneBy?: BusinessCostBorneBy
  currency?: string
  grossAmount?: string | number
  occurredOn?: string
  dealId?: string | null
  ownEntityId?: string | null
  payeePartyId?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  expectedPaymentDate?: string | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  notes?: string
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  contractIds?: string[]
}

export interface PactaReconcileBusinessExpenseInput {
  actualAmount: string | number
  grossAmount?: string | number
  occurredOn: string
  ownEntityId?: string | null
  payeePartyId?: string | null
  expectedPaymentDate?: string | null
  allocationBasis?: BusinessCostAllocationBasis | null
  externalSharedTonnage?: string | number | null
  externalTonnageNote?: string | null
  orderAllocations?: PactaBusinessExpenseOrderInput[]
  notes?: string
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

function requireDate(value: unknown, fieldLabel: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new HttpError(400, `${fieldLabel}格式必须为 YYYY-MM-DD`)
  }
  return value.trim()
}

function optionalDate(value: unknown, fieldLabel: string): string | null {
  if (value === null || value === undefined || value === '') return null
  return requireDate(value, fieldLabel)
}

function requirePositiveMoneyFen(value: unknown, fieldLabel: string): bigint {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new HttpError(400, `${fieldLabel}不能为空`)
  }
  let fen: bigint
  try {
    fen = parseMoneyToFen(value as string | number)
  } catch {
    throw new HttpError(400, `${fieldLabel}必须是有效数字`)
  }
  if (fen <= 0n) {
    throw new HttpError(400, `${fieldLabel}必须大于 0`)
  }
  return fen
}

function toBusinessCostCurrency(value: unknown): BusinessCostCurrency {
  return typeof value === 'string' && VALID_CURRENCIES.has(value) ? (value as BusinessCostCurrency) : 'CNY'
}

async function buildLedgerTargets(
  client: Queryable,
  allocations: ReadonlyArray<ComputedOrderAllocationRow>,
  fallbackDealId: string | null,
): Promise<
  Array<{
    targetKey: string
    dispatchBatchId: string | null
    fulfillmentLineId: string | null
    executionId: string | null
    dealId: string | null
    targetFen: bigint
  }>
> {
  const execIds = allocations.map((a) => a.legacyExecutionId).filter((id): id is string => Boolean(id))
  const dealByExec = new Map<string, string | null>()
  if (execIds.length > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
    const ph = execIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { id: string; deal_id: string | null }>(
        `SELECT id, deal_id FROM public.executions WHERE id IN (${ph})`,
        execIds,
      )
    ).rows
    for (const r of rows) dealByExec.set(String(r.id), r.deal_id ? String(r.deal_id) : null)
  }
  return allocations.map((a) => ({
    targetKey: a.fulfillmentLineId ? `line:${a.fulfillmentLineId}` : a.legacyExecutionId ? `exec:${a.legacyExecutionId}` : a.key,
    dispatchBatchId: a.dispatchBatchId,
    fulfillmentLineId: a.fulfillmentLineId,
    executionId: a.legacyExecutionId,
    dealId: (a.legacyExecutionId ? dealByExec.get(a.legacyExecutionId) : null) ?? fallbackDealId,
    targetFen: a.allocatedFen,
  }))
}

function isActorGlobalScope(actor: PactaActor): boolean {
  return actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all')
}

function canActorAccessGroupStrict(actor: PactaActor, groupId: string | null | undefined): boolean {
  if (isActorGlobalScope(actor)) return true
  if (!groupId) return false
  return actor.customerGroupIds.includes(groupId)
}

async function loadRicherToFolioGroupMap(client: Queryable): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (!(await safeCoreTableExists(client, 'public', 'folio_source_bindings'))) return map
  const rows = (
    await client.query<QueryResultRow & { source_id: string; folio_record_id: string }>(
      `SELECT source_id, folio_record_id
       FROM public.folio_source_bindings
       WHERE source_table = 'customer_groups'`,
    )
  ).rows
  for (const r of rows) map.set(String(r.source_id), String(r.folio_record_id))
  return map
}

export interface PactaApplyClaimDeductionInput {
  deductionAmount: string | number
  occurredOn: string
  reason: string
  fulfillmentLineId?: string | null
  notes?: string
}

export async function resolvePayeePartyId(
  client: Queryable,
  rawId: string | null | undefined,
): Promise<string | null> {
  const trimmed = rawId?.trim()
  if (!trimmed) return null
  if (!(await safeCoreTableExists(client, 'public', 'parties'))) {
    throw new HttpError(503, '往来单位主档尚未初始化')
  }
  const direct = (
    await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.parties WHERE id = $1`, [trimmed])
  ).rows[0]
  if (direct) return direct.id

  const hasBindings = await safeCoreTableExists(client, 'public', 'folio_source_bindings')
  if (hasBindings) {
    const mapped = (
      await client.query<QueryResultRow & { source_id: string }>(
        `SELECT source_id FROM public.folio_source_bindings
         WHERE source_table = 'parties' AND folio_record_id = $1
         LIMIT 1`,
        [trimmed],
      )
    ).rows[0]
    if (mapped) {
      const check = (
        await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.parties WHERE id = $1`, [
          mapped.source_id,
        ])
      ).rows[0]
      if (check) return check.id
    }
  }

  if (await safeCoreTableExists(client, 'folio', 'records')) {
    const folioRec = (
      await client.query<QueryResultRow & { id: string; code: string | null; fields: Record<string, unknown> | null }>(
        `SELECT id, code, fields FROM folio.records WHERE id = $1 AND kind = 'entities'`,
        [trimmed],
      )
    ).rows[0]
    if (folioRec) {
      const name = folioEntityName(folioRec.fields ?? {}) || folioRec.code || folioRec.id
      const byName = (
        await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.parties WHERE name = $1`, [name])
      ).rows[0]
      const partyId = byName?.id ?? folioRec.id
      if (!byName) {
        await client.query(
          `INSERT INTO public.parties (id, name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING`,
          [partyId, name],
        )
      }
      if (hasBindings) {
        await client.query(
          `INSERT INTO public.folio_source_bindings
             (id, source_table, source_id, folio_record_id, field_bindings, record_versions, status)
           VALUES ($1, 'parties', $2, $3, '{}'::jsonb, '{}'::jsonb, 'active')
           ON CONFLICT DO NOTHING`,
          [randomUUID(), partyId, folioRec.id],
        )
      }
      return partyId
    }
  }

  throw new HttpError(400, '所选收款服务商不存在')
}

export async function resolveOwnEntityId(
  client: Queryable,
  rawId: string | null | undefined,
): Promise<string | null> {
  const trimmed = rawId?.trim()
  if (!trimmed) return null
  if (!(await safeCoreTableExists(client, 'public', 'own_entities'))) {
    throw new HttpError(503, '我方主体主档尚未初始化')
  }
  const direct = (
    await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.own_entities WHERE id = $1`, [trimmed])
  ).rows[0]
  if (direct) return direct.id

  const hasBindings = await safeCoreTableExists(client, 'public', 'folio_source_bindings')
  if (hasBindings) {
    const mapped = (
      await client.query<QueryResultRow & { source_id: string }>(
        `SELECT source_id FROM public.folio_source_bindings
         WHERE source_table = 'own_entities' AND folio_record_id = $1
         LIMIT 1`,
        [trimmed],
      )
    ).rows[0]
    if (mapped) {
      const check = (
        await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.own_entities WHERE id = $1`, [
          mapped.source_id,
        ])
      ).rows[0]
      if (check) return check.id
    }
  }

  if (await safeCoreTableExists(client, 'folio', 'records')) {
    const folioRec = (
      await client.query<QueryResultRow & { id: string; code: string | null; fields: Record<string, unknown> | null }>(
        `SELECT id, code, fields FROM folio.records WHERE id = $1 AND kind = 'entities'`,
        [trimmed],
      )
    ).rows[0]
    if (folioRec) {
      const name = folioEntityName(folioRec.fields ?? {}) || folioRec.code || folioRec.id
      const byName = (
        await client.query<QueryResultRow & { id: string }>(`SELECT id FROM public.own_entities WHERE name = $1`, [name])
      ).rows[0]
      const ownId = byName?.id ?? folioRec.id
      if (!byName) {
        await client.query(
          `INSERT INTO public.own_entities (id, name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING`,
          [ownId, name],
        )
      }
      if (hasBindings) {
        await client.query(
          `INSERT INTO public.folio_source_bindings
             (id, source_table, source_id, folio_record_id, field_bindings, record_versions, status)
           VALUES ($1, 'own_entities', $2, $3, '{}'::jsonb, '{}'::jsonb, 'active')
           ON CONFLICT DO NOTHING`,
          [randomUUID(), ownId, folioRec.id],
        )
      }
      return ownId
    }
  }

  throw new HttpError(400, '所选我方付款主体不存在')
}

async function resolveContractRef(
  client: Queryable,
  contractIdOrFolioId: string,
  actorAuthUserId: string,
): Promise<{
  legalContractId: string
  folioContractId: string | null
  dealId: string | null
  customerGroupId: string | null
}> {
  const trimmed = contractIdOrFolioId.trim()
  const existing = (
    await client.query<
      QueryResultRow & {
        id: string
        folio_contract_id: string | null
        deal_id: string | null
        customer_group_id: string | null
      }
    >(
      `SELECT lc.id, lc.folio_contract_id, lc.deal_id, fc.customer_group_id
       FROM public.legal_contracts lc
       LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
       WHERE lc.id = $1 OR lc.folio_contract_id = $1
       LIMIT 1`,
      [trimmed],
    )
  ).rows[0]
  if (existing) {
    return {
      legalContractId: String(existing.id),
      folioContractId: existing.folio_contract_id ? String(existing.folio_contract_id) : null,
      dealId: existing.deal_id ? String(existing.deal_id) : null,
      customerGroupId: existing.customer_group_id ? String(existing.customer_group_id) : null,
    }
  }

  const fc = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string
        title: string
        contract_kind: string
        document_nature: string
        signed_date: string | Date | null
        effective_date: string | Date | null
        expiry_date: string | Date | null
        currency: string | null
        status: string
        customer_group_id: string | null
      }
    >(
      `SELECT id, code, title, contract_kind, document_nature,
              signed_date, effective_date, expiry_date, currency, status, customer_group_id
       FROM folio.contracts
       WHERE id = $1 AND status <> 'deleted'`,
      [trimmed],
    )
  ).rows[0]
  if (!fc) throw new HttpError(404, `关联合同 ${trimmed} 不存在或已删除`)

  const id = randomUUID()
  const direction = fc.contract_kind === 'purchase' ? 'purchase' : fc.contract_kind === 'sale' ? 'sale' : 'other'
  const structure = fc.document_nature === 'framework' ? 'framework' : 'complete'
  const contractNumber = fc.title?.trim() || fc.code
  const status = fc.status === 'archived' ? 'archived' : 'effective'

  await client.query(
    `INSERT INTO public.legal_contracts (
       id, direction, folio_contract_kind, contract_number, title, document_nature,
       contract_structure, currency, signed_date, effective_date, expiry_date,
       status, current_revision, owner_auth_user_id, folio_contract_id, folio_code
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, $13, $14, $15)`,
    [
      id,
      direction,
      fc.contract_kind,
      contractNumber,
      fc.title,
      fc.document_nature,
      structure,
      fc.currency && VALID_CURRENCIES.has(fc.currency) ? fc.currency : 'CNY',
      toDateOnly(fc.signed_date),
      toDateOnly(fc.effective_date),
      toDateOnly(fc.expiry_date),
      status,
      actorAuthUserId,
      fc.id,
      fc.code,
    ],
  )

  return {
    legalContractId: id,
    folioContractId: String(fc.id),
    dealId: null,
    customerGroupId: fc.customer_group_id ? String(fc.customer_group_id) : null,
  }
}

/**
 * Hard Constraint #6: Inspects EVERY linked object (order batches, contracts, deal)
 * of a business cost item and classifies caller access as:
 * - 'none': zero linked objects in caller's authorized scope
 * - 'partial': some objects authorized and at least one unauthorized (cross-group pooled cost)
 * - 'full': ALL linked objects authorized (or caller has global scope)
 */
export async function inspectBusinessCostActorScope(
  client: Queryable,
  actor: PactaActor,
  costItemId: string,
): Promise<{
  access: 'none' | 'partial' | 'full'
  exists: boolean
  isDeleted: boolean
  derivedCustomerGroupId: string | null
  allGroupIds: string[]
}> {
  if (!(await safeCoreTableExists(client, 'public', 'other_cost_items'))) {
    return { access: 'none', exists: false, isDeleted: false, derivedCustomerGroupId: null, allGroupIds: [] }
  }
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const item = (
    await client.query<
      QueryResultRow & {
        id: string
        deal_id: string | null
        contract_id: string | null
        contract_link_id: string | null
        deleted_at?: Date | string | null
      }
    >(
      `SELECT id, deal_id, contract_id
              ${itemCols.has('contract_link_id') ? ', contract_link_id' : ''}
              ${itemCols.has('deleted_at') ? ', deleted_at' : ''}
       FROM public.other_cost_items
       WHERE id = $1`,
      [costItemId],
    )
  ).rows[0]

  if (!item) {
    return { access: 'none', exists: false, isDeleted: false, derivedCustomerGroupId: null, allGroupIds: [] }
  }
  if (item.deleted_at) {
    return { access: 'none', exists: true, isDeleted: true, derivedCustomerGroupId: null, allGroupIds: [] }
  }

  const richerToFolioGroup = await loadRicherToFolioGroupMap(client)
  const objectGroups: Array<string | null> = []

  // 1. Order allocations (dispatch_batches.customer_group_id)
  if (await safeCoreTableExists(client, 'public', 'other_cost_order_allocations')) {
    const allocRows = (
      await client.query<QueryResultRow & { batch_group_id: string | null; line_batch_group_id: string | null }>(
        `SELECT db1.customer_group_id AS batch_group_id,
                db2.customer_group_id AS line_batch_group_id
         FROM public.other_cost_order_allocations a
         LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
         LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
         LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
         WHERE a.cost_item_id = $1`,
        [costItemId],
      )
    ).rows
    for (const r of allocRows) {
      objectGroups.push((r.batch_group_id ?? r.line_batch_group_id ?? null) as string | null)
    }
  }

  // 2. Contract mappings (other_cost_contracts + direct contract_id + legacy contract_link_id)
  const seenContractIds = new Set<string>()
  if (await safeCoreTableExists(client, 'public', 'other_cost_contracts')) {
    const cRows = (
      await client.query<QueryResultRow & { legal_contract_id: string | null; folio_contract_id: string | null; cg1: string | null; cg2: string | null }>(
        `SELECT occ.legal_contract_id, occ.folio_contract_id,
                fc1.customer_group_id AS cg1, fc2.customer_group_id AS cg2
         FROM public.other_cost_contracts occ
         LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
         LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
         LEFT JOIN folio.contracts fc2 ON fc2.id = lc.folio_contract_id
         WHERE occ.cost_item_id = $1`,
        [costItemId],
      )
    ).rows
    for (const r of cRows) {
      const key = r.folio_contract_id ?? r.legal_contract_id ?? ''
      if (key) seenContractIds.add(key)
      objectGroups.push((r.cg1 ?? r.cg2 ?? null) as string | null)
    }
  }
  if (item.contract_id && !seenContractIds.has(item.contract_id)) {
    const cRow = (
      await client.query<QueryResultRow & { customer_group_id: string | null }>(
        `SELECT fc.customer_group_id
         FROM public.legal_contracts lc
         LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
         WHERE lc.id = $1`,
        [item.contract_id],
      )
    ).rows[0]
    if (cRow) objectGroups.push(cRow.customer_group_id ?? null)
  }
  if (item.contract_link_id && (await safeCoreTableExists(client, 'public', 'contract_links'))) {
    const linkRows = (
      await client.query<QueryResultRow & { cg_p: string | null; cg_s: string | null }>(
        `SELECT fcp.customer_group_id AS cg_p, fcs.customer_group_id AS cg_s
         FROM public.contract_links cl
         LEFT JOIN public.legal_contracts lcp ON lcp.id = cl.purchase_contract_id
         LEFT JOIN folio.contracts fcp ON fcp.id = lcp.folio_contract_id
         LEFT JOIN public.legal_contracts lcs ON lcs.id = cl.sale_contract_id
         LEFT JOIN folio.contracts fcs ON fcs.id = lcs.folio_contract_id
         WHERE cl.id = $1`,
        [item.contract_link_id],
      )
    ).rows
    for (const r of linkRows) {
      if (r.cg_p) objectGroups.push(r.cg_p)
      if (r.cg_s) objectGroups.push(r.cg_s)
    }
  }

  // 3. Deal customer group
  if (item.deal_id && (await safeCoreTableExists(client, 'public', 'trade_deals'))) {
    const dRow = (
      await client.query<QueryResultRow & { customer_group_id: string | null }>(
        `SELECT customer_group_id FROM public.trade_deals WHERE id = $1`,
        [item.deal_id],
      )
    ).rows[0]
    if (dRow?.customer_group_id) {
      objectGroups.push(richerToFolioGroup.get(dRow.customer_group_id) ?? dRow.customer_group_id)
    }
  }

  const allGroupIds = [...new Set(objectGroups.filter((g): g is string => Boolean(g)))]
  const derivedCustomerGroupId = allGroupIds[0] ?? null

  if (isActorGlobalScope(actor)) {
    return { access: 'full', exists: true, isDeleted: false, derivedCustomerGroupId, allGroupIds }
  }

  if (objectGroups.length === 0) {
    // No linked group at all -> Fail-Closed for restricted users
    return { access: 'none', exists: true, isDeleted: false, derivedCustomerGroupId: null, allGroupIds: [] }
  }

  let authorizedCount = 0
  let unauthorizedCount = 0
  for (const gid of objectGroups) {
    if (canActorAccessGroupStrict(actor, gid)) {
      authorizedCount += 1
    } else {
      unauthorizedCount += 1
    }
  }

  if (authorizedCount === 0) {
    return { access: 'none', exists: true, isDeleted: false, derivedCustomerGroupId, allGroupIds }
  }
  if (unauthorizedCount > 0) {
    return { access: 'partial', exists: true, isDeleted: false, derivedCustomerGroupId, allGroupIds }
  }
  return { access: 'full', exists: true, isDeleted: false, derivedCustomerGroupId, allGroupIds }
}

/**
 * Shared guard for write operations (edit, reallocate, reconcile, delete, invoice submission):
 * Rejects with 403 unless caller holds full scope over EVERY linked object of the business cost.
 */
export async function assertActorCanAccessBusinessCostFully(
  client: Queryable,
  actor: PactaActor,
  costItemId: string,
  actionLabel = '操作该业务费用',
): Promise<{ derivedCustomerGroupId: string | null }> {
  const scope = await inspectBusinessCostActorScope(client, actor, costItemId)
  if (!scope.exists || scope.isDeleted) {
    throw new HttpError(404, '业务费用记录不存在或已删除')
  }
  if (scope.access !== 'full') {
    throw new HttpError(403, `无权${actionLabel}：该费用包含您客户集团权限范围外的关联订单或合同`)
  }
  return { derivedCustomerGroupId: scope.derivedCustomerGroupId }
}

interface ResolvedOrderLineForAllocation {
  key: string
  dispatchBatchId: string
  fulfillmentLineId: string
  legacyExecutionId: string | null
  customerGroupId: string | null
  orderedQtyTon: string | number | null
  pickupQtyTon: string | number | null
  receivedQtyTon: string | number | null
  receiptStatus: string | null
  manualAllocatedAmount?: string | number | null
}

async function resolveAndValidateOrderAllocations(
  client: Queryable,
  actor: PactaActor,
  rawRows: PactaBusinessExpenseOrderInput[],
): Promise<ResolvedOrderLineForAllocation[]> {
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new HttpError(400, '订单分摊费用必须至少关联一条有效订单或履约明细')
  }
  if (rawRows.length > 200) {
    throw new HttpError(400, '单笔业务费用最多关联 200 条履约明细')
  }

  const hasExecTable = await safeCoreTableExists(client, 'public', 'executions')
  const execCols = hasExecTable ? await safeCoreTableColumns(client, 'public', 'executions') : new Set<string>()
  const hasExecLineCol = hasExecTable && execCols.has('pacta_fulfillment_line_id')
  const hasExecDeletedCol = hasExecTable && execCols.has('deleted_at')

  const result: ResolvedOrderLineForAllocation[] = []
  const seenLineIds = new Set<string>()

  for (const row of rawRows) {
    const lineId = row.fulfillmentLineId?.trim() || null
    const batchId = row.dispatchBatchId?.trim() || null
    if (!lineId && !batchId) {
      throw new HttpError(400, '每条分摊明细必须提供 dispatchBatchId 或 fulfillmentLineId')
    }

    let matchedLines: Array<
      QueryResultRow & {
        id: string
        dispatch_batch_id: string
        customer_group_id: string | null
        ordered_qty_ton: string | number | null
        pickup_qty_ton: string | number | null
        received_qty_ton: string | number | null
        receipt_status: string | null
      }
    >
    if (lineId) {
      matchedLines = (
        await client.query(
          `SELECT fl.id, fl.dispatch_batch_id, db.customer_group_id,
                  fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton, fl.receipt_status
           FROM pacta.fulfillment_lines fl
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           WHERE fl.id = $1 AND db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled'`,
          [lineId],
        )
      ).rows
      if (matchedLines.length === 0) {
        throw new HttpError(404, `关联履约明细 ${lineId} 不存在、已取消或已删除`)
      }
    } else {
      matchedLines = (
        await client.query(
          `SELECT fl.id, fl.dispatch_batch_id, db.customer_group_id,
                  fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton, fl.receipt_status
           FROM pacta.fulfillment_lines fl
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           WHERE fl.dispatch_batch_id = $1 AND db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled'
           ORDER BY fl.id ASC`,
          [batchId],
        )
      ).rows
      if (matchedLines.length === 0) {
        throw new HttpError(404, `关联订单批次 ${batchId} 不存在、已取消或无有效明细`)
      }
    }

    for (const fl of matchedLines) {
      if (!canActorAccessGroupStrict(actor, fl.customer_group_id)) {
        throw new HttpError(403, `无权关联客户集团权限范围外的订单（${fl.dispatch_batch_id}）`)
      }
      if (seenLineIds.has(fl.id)) continue
      seenLineIds.add(fl.id)

      let execId: string | null = null
      if (hasExecLineCol) {
        const execRow = (
          await client.query<QueryResultRow & { id: string }>(
            `SELECT id FROM public.executions
             WHERE pacta_fulfillment_line_id = $1 ${hasExecDeletedCol ? 'AND deleted_at IS NULL' : ''}
             LIMIT 1`,
            [fl.id],
          )
        ).rows[0]
        execId = execRow?.id ?? null
      }

      result.push({
        key: `line:${fl.id}`,
        dispatchBatchId: String(fl.dispatch_batch_id),
        fulfillmentLineId: String(fl.id),
        legacyExecutionId: execId,
        customerGroupId: fl.customer_group_id ? String(fl.customer_group_id) : null,
        orderedQtyTon: fl.ordered_qty_ton,
        pickupQtyTon: fl.pickup_qty_ton,
        receivedQtyTon: fl.received_qty_ton,
        receiptStatus: fl.receipt_status,
        manualAllocatedAmount: matchedLines.length === 1 ? row.manualAllocatedAmount : undefined,
      })
    }
  }

  return result
}

async function resolveAndValidateContracts(
  client: Queryable,
  actor: PactaActor,
  rawContractIds: string[],
): Promise<Array<{ legalContractId: string; folioContractId: string | null; dealId: string | null }>> {
  const uniqueIds = [...new Set(rawContractIds.map((c) => c.trim()).filter(Boolean))]
  const resolved: Array<{ legalContractId: string; folioContractId: string | null; dealId: string | null }> = []
  const seenLegal = new Set<string>()
  for (const cid of uniqueIds) {
    const ref = await resolveContractRef(client, cid, actor.authUserId)
    if (!canActorAccessGroupStrict(actor, ref.customerGroupId)) {
      throw new HttpError(403, `无权关联客户集团权限范围外的合同（${cid}）`)
    }
    if (seenLegal.has(ref.legalContractId)) continue
    seenLegal.add(ref.legalContractId)
    resolved.push({
      legalContractId: ref.legalContractId,
      folioContractId: ref.folioContractId,
      dealId: ref.dealId,
    })
  }
  return resolved
}

async function collectDerivedDealIdsForExpense(
  client: Queryable,
  params: {
    contractDealIds: ReadonlyArray<string | null | undefined>
    fulfillmentLineIds?: ReadonlyArray<string>
    executionIds?: ReadonlyArray<string>
  },
): Promise<string[]> {
  const dealIds = new Set<string>()
  for (const id of params.contractDealIds) {
    const trimmed = id?.trim()
    if (trimmed) dealIds.add(trimmed)
  }

  const lineIds = [...new Set((params.fulfillmentLineIds ?? []).map((id) => id.trim()).filter(Boolean))]
  if (
    lineIds.length > 0 &&
    (await safeCoreTableExists(client, 'pacta', 'contract_allocations')) &&
    (await safeCoreTableExists(client, 'public', 'legal_contracts'))
  ) {
    const lPh = lineIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<QueryResultRow & { deal_id: string | null }>(
        `SELECT DISTINCT lc.deal_id
         FROM pacta.contract_allocations ca
         JOIN public.legal_contracts lc ON lc.folio_contract_id = ca.folio_contract_id
         WHERE ca.fulfillment_line_id IN (${lPh})
           AND ca.allocation_status <> 'cancelled'
           AND lc.deal_id IS NOT NULL`,
        lineIds,
      )
    ).rows
    for (const r of rows) {
      if (r.deal_id) dealIds.add(String(r.deal_id))
    }
  }

  const execIds = [...new Set((params.executionIds ?? []).map((id) => id.trim()).filter(Boolean))]
  if (execIds.length > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
    const hasLegal = await safeCoreTableExists(client, 'public', 'legal_contracts')
    const ePh = execIds.map((_, i) => `$${i + 1}`).join(', ')
    const rows = (
      await client.query<
        QueryResultRow & {
          deal_id: string | null
          p_deal_id?: string | null
          s_deal_id?: string | null
        }
      >(
        hasLegal
          ? `SELECT e.deal_id, lcp.deal_id AS p_deal_id, lcs.deal_id AS s_deal_id
             FROM public.executions e
             LEFT JOIN public.legal_contracts lcp ON lcp.id = e.purchase_contract_id
             LEFT JOIN public.legal_contracts lcs ON lcs.id = e.sale_contract_id
             WHERE e.id IN (${ePh})`
          : `SELECT deal_id FROM public.executions WHERE id IN (${ePh})`,
        execIds,
      )
    ).rows
    for (const r of rows) {
      if (r.deal_id) dealIds.add(String(r.deal_id))
      if (r.p_deal_id) dealIds.add(String(r.p_deal_id))
      if (r.s_deal_id) dealIds.add(String(r.s_deal_id))
    }
  }

  return [...dealIds]
}

async function assertDealWritableForActor(
  client: Queryable,
  actor: PactaActor,
  dealId: string,
): Promise<void> {
  const deal = (
    await client.query<QueryResultRow & { id: string; status: string; customer_group_id: string | null }>(
      `SELECT id, status, customer_group_id FROM public.trade_deals WHERE id = $1`,
      [dealId],
    )
  ).rows[0]
  if (!deal) throw new HttpError(404, '关联的合同归组不存在')
  if (deal.status !== 'active') throw new HttpError(409, '已归档的合同归组不能新增或关联费用')
  const richerToFolioGroup = await loadRicherToFolioGroupMap(client)
  const dealFolioGroup = deal.customer_group_id
    ? (richerToFolioGroup.get(deal.customer_group_id) ?? deal.customer_group_id)
    : null
  if (!canActorAccessGroupStrict(actor, dealFolioGroup)) {
    throw new HttpError(403, '无权向客户集团权限范围外的合同归组关联费用')
  }
}

export class PactaUnifiedCostService {
  constructor(private readonly store: PactaStore) {}

  private get pool(): Pool {
    return this.store.pool
  }

  async listBusinessExpensesWorkspace(actor: PactaActor): Promise<{
    items: PactaBusinessExpenseView[]
  }> {
    if (!(await safeCoreTableExists(this.pool, 'public', 'other_cost_items'))) {
      return { items: [] }
    }
    const itemCols = await safeCoreTableColumns(this.pool, 'public', 'other_cost_items')
    const hasDeletedCol = itemCols.has('deleted_at')
    const hasParties = await safeCoreTableExists(this.pool, 'public', 'parties')
    const hasOwnEntities = await safeCoreTableExists(this.pool, 'public', 'own_entities')

    const itemsRes = await this.pool.query<QueryResultRow>(
      `SELECT oci.id,
              ${itemCols.has('code') ? 'oci.code' : 'NULL::text AS code'},
              ${itemCols.has('reference_no') ? 'oci.reference_no' : 'NULL::text AS reference_no'},
              oci.deal_id, td.name AS deal_name, td.code AS deal_code,
              td.customer_group_id AS deal_customer_group_id,
              oci.contract_id,
              oci.cost_type, oci.label, oci.currency,
              ${itemCols.has('allocation_scope') ? 'oci.allocation_scope' : `'contract_only'::text AS allocation_scope`},
              ${itemCols.has('allocation_basis') ? 'oci.allocation_basis' : 'NULL::text AS allocation_basis'},
              ${itemCols.has('borne_by') ? 'oci.borne_by' : `'company'::text AS borne_by`},
              ${itemCols.has('own_entity_id') ? 'oci.own_entity_id' : 'NULL::text AS own_entity_id'},
              ${itemCols.has('payee_party_id') ? 'oci.payee_party_id' : 'NULL::text AS payee_party_id'},
              ${itemCols.has('gross_amount') ? 'oci.gross_amount' : 'NULL::numeric AS gross_amount'},
              ${itemCols.has('external_shared_tonnage') ? 'oci.external_shared_tonnage' : 'NULL::numeric AS external_shared_tonnage'},
              ${itemCols.has('external_shared_amount') ? 'oci.external_shared_amount' : 'NULL::numeric AS external_shared_amount'},
              ${itemCols.has('external_tonnage_note') ? 'oci.external_tonnage_note' : 'NULL::text AS external_tonnage_note'},
              ${itemCols.has('legacy_vehicle_group_id') ? 'oci.legacy_vehicle_group_id' : 'NULL::text AS legacy_vehicle_group_id'},
              ${hasOwnEntities && itemCols.has('own_entity_id') ? 'oe.name AS own_entity_name' : 'NULL::text AS own_entity_name'},
              ${hasParties && itemCols.has('payee_party_id') ? 'p.name AS payee_party_name' : 'NULL::text AS payee_party_name'},
              oci.period_start, oci.period_end, oci.expected_payment_date,
              oci.notes, oci.created_at, oci.updated_at
       FROM public.other_cost_items oci
       LEFT JOIN public.trade_deals td ON td.id = oci.deal_id
       ${hasOwnEntities && itemCols.has('own_entity_id') ? 'LEFT JOIN public.own_entities oe ON oe.id = oci.own_entity_id' : ''}
       ${hasParties && itemCols.has('payee_party_id') ? 'LEFT JOIN public.parties p ON p.id = oci.payee_party_id' : ''}
       ${hasDeletedCol ? 'WHERE oci.deleted_at IS NULL' : ''}
       ORDER BY oci.created_at DESC`,
    )

    if (itemsRes.rows.length === 0) return { items: [] }

    const itemIds = itemsRes.rows.map((r) => String(r.id))
    const ph = itemIds.map((_, i) => `$${i + 1}`).join(', ')

    const hasLegalContracts = await safeCoreTableExists(this.pool, 'public', 'legal_contracts')
    const hasTradeDeals = await safeCoreTableExists(this.pool, 'public', 'trade_deals')

    const [entriesRows, allocRows, contractRows, projRows, richerToFolioGroup] = await Promise.all([
      this.pool
        .query<
          QueryResultRow & {
            cost_item_id: string
            entry_type: 'estimate' | 'actual' | 'offset'
            amount: string
            idempotency_key?: string | null
          }
        >(
          `SELECT cost_item_id, entry_type, amount, idempotency_key
           FROM public.other_cost_entries
           WHERE cost_item_id IN (${ph})
           ORDER BY created_at ASC`,
          itemIds,
        )
        .then((r) => r.rows),
      (await safeCoreTableExists(this.pool, 'public', 'other_cost_order_allocations'))
        ? this.pool
            .query<QueryResultRow>(
              `SELECT a.id, a.cost_item_id, a.dispatch_batch_id, a.fulfillment_line_id, a.legacy_execution_id,
                      a.weight_ton, a.weight_source, a.allocated_amount, a.is_manual_override,
                      COALESCE(db1.code, db2.code) AS batch_code,
                      COALESCE(db1.customer_group_id, db2.customer_group_id) AS customer_group_id,
                      pr.fields->>'产品名称' AS product_name
               FROM public.other_cost_order_allocations a
               LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
               LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
               LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
               LEFT JOIN folio.records pr ON pr.id = fl.product_id
               WHERE a.cost_item_id IN (${ph})
               ORDER BY a.id ASC`,
              itemIds,
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      (await safeCoreTableExists(this.pool, 'public', 'other_cost_contracts'))
        ? this.pool
            .query<QueryResultRow>(
              `SELECT occ.cost_item_id, occ.legal_contract_id, occ.folio_contract_id,
                      COALESCE(lc.contract_number, fc1.code) AS contract_number,
                      COALESCE(lc.title, fc1.title, fc2.title) AS title,
                      COALESCE(fc1.customer_group_id, fc2.customer_group_id) AS customer_group_id,
                      ${hasLegalContracts ? 'COALESCE(lc.deal_id, lc2.deal_id) AS deal_id' : 'NULL::text AS deal_id'},
                      ${hasLegalContracts && hasTradeDeals ? 'tdc.code AS deal_code, tdc.name AS deal_name, tdc.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_code, NULL::text AS deal_name, NULL::text AS deal_customer_group_id'}
               FROM public.other_cost_contracts occ
               LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
               ${hasLegalContracts ? 'LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id' : 'LEFT JOIN (SELECT NULL::text AS id, NULL::text AS folio_contract_id, NULL::text AS contract_number, NULL::text AS title, NULL::text AS deal_id) lc ON false'}
               LEFT JOIN folio.contracts fc2 ON fc2.id = lc.folio_contract_id
               ${hasLegalContracts ? 'LEFT JOIN public.legal_contracts lc2 ON occ.legal_contract_id IS NULL AND lc2.folio_contract_id = occ.folio_contract_id' : ''}
               ${hasLegalContracts && hasTradeDeals ? 'LEFT JOIN public.trade_deals tdc ON tdc.id = COALESCE(lc.deal_id, lc2.deal_id)' : ''}
               WHERE occ.cost_item_id IN (${ph})`,
              itemIds,
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      (await safeCoreTableExists(this.pool, 'pacta', 'order_finance_status_projections'))
        ? this.pool
            .query<QueryResultRow>(
              `SELECT target_kind, target_id, reconciliation_status, invoice_status, settlement_status, is_locked
               FROM pacta.order_finance_status_projections
               WHERE target_kind IN ('other_cost_item', 'vehicle_group')`,
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      loadRicherToFolioGroupMap(this.pool),
    ])

    // Also load fallback direct contract_id metadata for legacy contract_only items without other_cost_contracts rows
    const directContractIds = [...new Set(itemsRes.rows.map((r) => r.contract_id).filter((v): v is string => Boolean(v)))]
    const directContractMeta = new Map<
      string,
      PactaBusinessExpenseContractView & {
        dealCode: string | null
        dealCustomerGroupId: string | null
      }
    >()
    if (directContractIds.length > 0 && hasLegalContracts) {
      const cPh = directContractIds.map((_, i) => `$${i + 1}`).join(', ')
      const rows = (
        await this.pool.query<QueryResultRow>(
          `SELECT lc.id, lc.folio_contract_id, lc.contract_number, lc.title, fc.customer_group_id,
                  lc.deal_id,
                  ${hasTradeDeals ? 'tdc.code AS deal_code, tdc.name AS deal_name, tdc.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_code, NULL::text AS deal_name, NULL::text AS deal_customer_group_id'}
           FROM public.legal_contracts lc
           LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
           ${hasTradeDeals ? 'LEFT JOIN public.trade_deals tdc ON tdc.id = lc.deal_id' : ''}
           WHERE lc.id IN (${cPh})`,
          directContractIds,
        )
      ).rows
      for (const r of rows) {
        const dName = (r.deal_name ? String(r.deal_name).trim() : null) || (r.deal_code ? String(r.deal_code) : null)
        directContractMeta.set(String(r.id), {
          legalContractId: String(r.id),
          folioContractId: r.folio_contract_id ? String(r.folio_contract_id) : null,
          contractNumber: r.contract_number ? String(r.contract_number) : null,
          title: r.title ? String(r.title) : null,
          customerGroupId: r.customer_group_id ? String(r.customer_group_id) : null,
          dealId: r.deal_id ? String(r.deal_id) : null,
          dealName: dName,
          dealCode: r.deal_code ? String(r.deal_code) : null,
          dealCustomerGroupId: r.deal_customer_group_id ? String(r.deal_customer_group_id) : null,
        })
      }
    }

    type DealCandidateMeta = PactaBusinessExpenseDealView & {
      contractCustomerGroupId?: string | null
    }
    const dealsByLineId = new Map<string, DealCandidateMeta[]>()
    const dealsByExecId = new Map<string, DealCandidateMeta[]>()
    const lineIds = [...new Set(allocRows.map((a) => a.fulfillment_line_id).filter((v): v is string => Boolean(v)))]
    if (
      lineIds.length > 0 &&
      hasLegalContracts &&
      hasTradeDeals &&
      (await safeCoreTableExists(this.pool, 'pacta', 'contract_allocations'))
    ) {
      const lPh = lineIds.map((_, i) => `$${i + 1}`).join(', ')
      const lineDealRows = (
        await this.pool.query<QueryResultRow>(
          `SELECT DISTINCT ca.fulfillment_line_id,
                  fc.customer_group_id AS contract_customer_group_id,
                  td.id AS deal_id, td.code AS deal_code, td.name AS deal_name, td.customer_group_id AS deal_customer_group_id
           FROM pacta.contract_allocations ca
           JOIN public.legal_contracts lc ON lc.folio_contract_id = ca.folio_contract_id
           JOIN public.trade_deals td ON td.id = lc.deal_id
           LEFT JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
           WHERE ca.fulfillment_line_id IN (${lPh})
             AND ca.allocation_status <> 'cancelled'
             AND lc.deal_id IS NOT NULL`,
          lineIds,
        )
      ).rows
      for (const r of lineDealRows) {
        const fid = String(r.fulfillment_line_id)
        const list = dealsByLineId.get(fid) ?? []
        const rawGroup = r.deal_customer_group_id ? String(r.deal_customer_group_id) : null
        list.push({
          dealId: String(r.deal_id),
          dealCode: r.deal_code ? String(r.deal_code) : null,
          dealName: (r.deal_name ? String(r.deal_name).trim() : null) || (r.deal_code ? String(r.deal_code) : String(r.deal_id)),
          customerGroupId: rawGroup ? (richerToFolioGroup.get(rawGroup) ?? rawGroup) : null,
          contractCustomerGroupId: r.contract_customer_group_id ? String(r.contract_customer_group_id) : null,
        })
        dealsByLineId.set(fid, list)
      }
    }

    const execIds = [...new Set(allocRows.map((a) => a.legacy_execution_id).filter((v): v is string => Boolean(v)))]
    if (execIds.length > 0 && hasTradeDeals && (await safeCoreTableExists(this.pool, 'public', 'executions'))) {
      const ePh = execIds.map((_, i) => `$${i + 1}`).join(', ')
      const execDealRows = (
        await this.pool.query<QueryResultRow>(
          `SELECT e.id AS exec_id, td.id AS deal_id, td.code AS deal_code, td.name AS deal_name, td.customer_group_id AS deal_customer_group_id
           FROM public.executions e
           JOIN public.trade_deals td ON td.id = e.deal_id
           WHERE e.id IN (${ePh}) AND e.deal_id IS NOT NULL`,
          execIds,
        )
      ).rows
      for (const r of execDealRows) {
        const eid = String(r.exec_id)
        const list = dealsByExecId.get(eid) ?? []
        const rawGroup = r.deal_customer_group_id ? String(r.deal_customer_group_id) : null
        list.push({
          dealId: String(r.deal_id),
          dealCode: r.deal_code ? String(r.deal_code) : null,
          dealName: (r.deal_name ? String(r.deal_name).trim() : null) || (r.deal_code ? String(r.deal_code) : String(r.deal_id)),
          customerGroupId: rawGroup ? (richerToFolioGroup.get(rawGroup) ?? rawGroup) : null,
        })
        dealsByExecId.set(eid, list)
      }
    }

    const entriesByItem = new Map<
      string,
      Array<{ entry_type: 'estimate' | 'actual' | 'offset'; amount: string; idempotency_key?: string | null }>
    >()
    for (const e of entriesRows) {
      const list = entriesByItem.get(e.cost_item_id) ?? []
      list.push(e)
      entriesByItem.set(e.cost_item_id, list)
    }

    const allocsByItem = new Map<
      string,
      Array<PactaBusinessExpenseOrderAllocationView & { legacyExecutionId: string | null }>
    >()
    for (const a of allocRows) {
      const id = String(a.cost_item_id)
      const list = allocsByItem.get(id) ?? []
      list.push({
        id: String(a.id),
        dispatchBatchId: a.dispatch_batch_id ? String(a.dispatch_batch_id) : null,
        batchCode: a.batch_code ? String(a.batch_code) : null,
        fulfillmentLineId: a.fulfillment_line_id ? String(a.fulfillment_line_id) : null,
        legacyExecutionId: a.legacy_execution_id ? String(a.legacy_execution_id) : null,
        productName: a.product_name ? String(a.product_name) : null,
        customerGroupId: a.customer_group_id ? String(a.customer_group_id) : null,
        weightTon: a.weight_ton != null ? Number(a.weight_ton).toFixed(4) : null,
        weightSource: String(a.weight_source ?? 'manual'),
        allocatedAmount: formatFenToMoney(parseMoneyToFen(a.allocated_amount ?? 0)),
        isManualOverride: Boolean(a.is_manual_override),
      })
      allocsByItem.set(id, list)
    }

    const contractsByItem = new Map<
      string,
      Array<
        PactaBusinessExpenseContractView & {
          dealCode: string | null
          dealCustomerGroupId: string | null
        }
      >
    >()
    for (const c of contractRows) {
      const id = String(c.cost_item_id)
      const list = contractsByItem.get(id) ?? []
      const dName = (c.deal_name ? String(c.deal_name).trim() : null) || (c.deal_code ? String(c.deal_code) : null)
      list.push({
        legalContractId: c.legal_contract_id ? String(c.legal_contract_id) : null,
        folioContractId: c.folio_contract_id ? String(c.folio_contract_id) : null,
        contractNumber: c.contract_number ? String(c.contract_number) : null,
        title: c.title ? String(c.title) : null,
        customerGroupId: c.customer_group_id ? String(c.customer_group_id) : null,
        dealId: c.deal_id ? String(c.deal_id) : null,
        dealName: dName,
        dealCode: c.deal_code ? String(c.deal_code) : null,
        dealCustomerGroupId: c.deal_customer_group_id ? String(c.deal_customer_group_id) : null,
      })
      contractsByItem.set(id, list)
    }

    const projByKey = new Map<string, PactaBusinessExpenseFinanceStatus>()
    for (const p of projRows) {
      projByKey.set(`${p.target_kind}:${p.target_id}`, {
        reconciliationStatus: (p.reconciliation_status ?? 'unreconciled') as PactaBusinessExpenseFinanceStatus['reconciliationStatus'],
        invoiceStatus: (p.invoice_status ?? 'uninvoiced') as PactaBusinessExpenseFinanceStatus['invoiceStatus'],
        settlementStatus: (p.settlement_status ?? 'unsettled') as PactaBusinessExpenseFinanceStatus['settlementStatus'],
        isLocked: Boolean(p.is_locked),
      })
    }

    const globalScope = isActorGlobalScope(actor)
    const canWrite = hasPactaPermission(actor, 'pacta.contracts.write')
    const views: PactaBusinessExpenseView[] = []

    for (const row of itemsRes.rows) {
      const id = String(row.id)
      const allAllocs = allocsByItem.get(id) ?? []
      const mappedContracts = contractsByItem.get(id) ?? []
      const allContracts =
        mappedContracts.length > 0
          ? mappedContracts
          : row.contract_id && directContractMeta.has(String(row.contract_id))
            ? [directContractMeta.get(String(row.contract_id))!]
            : []
      const dealGroupId = row.deal_customer_group_id
        ? (richerToFolioGroup.get(String(row.deal_customer_group_id)) ?? String(row.deal_customer_group_id))
        : null

      // Hard Constraint #6: Strictly classify authorized vs unauthorized linked objects
      const visibleAllocs = globalScope
        ? allAllocs
        : allAllocs.filter((a) => canActorAccessGroupStrict(actor, a.customerGroupId))
      const visibleContracts = globalScope
        ? allContracts
        : allContracts.filter((c) => canActorAccessGroupStrict(actor, c.customerGroupId))
      const dealAuthorized = !dealGroupId || canActorAccessGroupStrict(actor, dealGroupId)

      const totalLinkedCount = allAllocs.length + allContracts.length + (dealGroupId ? 1 : 0)
      const visibleLinkedCount = visibleAllocs.length + visibleContracts.length + (dealGroupId && dealAuthorized ? 1 : 0)

      if (!globalScope && visibleLinkedCount === 0) {
        continue
      }
      const isScopeTruncated = !globalScope && visibleLinkedCount < totalLinkedCount

      const authorizedDealsMap = new Map<string, PactaBusinessExpenseDealView>()
      const addAuthorizedDeal = (candidate: DealCandidateMeta) => {
        if (!candidate.dealId) return
        if (!globalScope) {
          if (candidate.contractCustomerGroupId && !canActorAccessGroupStrict(actor, candidate.contractCustomerGroupId)) {
            return
          }
          if (!canActorAccessGroupStrict(actor, candidate.customerGroupId)) {
            return
          }
        }
        if (!authorizedDealsMap.has(candidate.dealId)) {
          authorizedDealsMap.set(candidate.dealId, {
            dealId: candidate.dealId,
            dealCode: candidate.dealCode,
            dealName: candidate.dealName,
            customerGroupId: candidate.customerGroupId,
          })
        }
      }

      for (const a of visibleAllocs) {
        if (a.fulfillmentLineId) {
          for (const d of dealsByLineId.get(a.fulfillmentLineId) ?? []) addAuthorizedDeal(d)
        }
        if (a.legacyExecutionId) {
          for (const d of dealsByExecId.get(a.legacyExecutionId) ?? []) addAuthorizedDeal(d)
        }
      }
      for (const c of visibleContracts) {
        if (c.dealId) {
          const dGroup = c.dealCustomerGroupId
            ? (richerToFolioGroup.get(c.dealCustomerGroupId) ?? c.dealCustomerGroupId)
            : null
          addAuthorizedDeal({
            dealId: c.dealId,
            dealCode: c.dealCode,
            dealName: c.dealName || c.dealCode || c.dealId,
            customerGroupId: dGroup,
            contractCustomerGroupId: c.customerGroupId,
          })
        }
      }
      if (row.deal_id && (!isScopeTruncated || dealAuthorized)) {
        const headerDealName =
          (row.deal_name ? String(row.deal_name).trim() : null) ||
          (row.deal_code ? String(row.deal_code) : String(row.deal_id))
        addAuthorizedDeal({
          dealId: String(row.deal_id),
          dealCode: row.deal_code ? String(row.deal_code) : null,
          dealName: headerDealName,
          customerGroupId: dealGroupId,
        })
      }

      const entries = entriesByItem.get(id) ?? []
      let estFen = 0n
      let actFen = 0n
      let offFen = 0n
      let claimDedFen = 0n
      for (const e of entries) {
        const fen = parseMoneyToFen(e.amount)
        if (e.entry_type === 'estimate') estFen += fen
        else if (e.entry_type === 'actual') actFen += fen
        else if (e.entry_type === 'offset') {
          offFen += fen
          if (typeof e.idempotency_key === 'string' && e.idempotency_key.includes(':claim')) {
            claimDedFen += fen
          }
        }
      }
      const effectiveFen = estFen + actFen - offFen
      const status: 'estimated' | 'actual' | 'reconciled' =
        actFen > 0n && estFen > 0n ? 'reconciled' : actFen > 0n ? 'actual' : 'estimated'

      const financeStatus: PactaBusinessExpenseFinanceStatus =
        projByKey.get(`other_cost_item:${id}`) ??
        (row.legacy_vehicle_group_id ? projByKey.get(`vehicle_group:${row.legacy_vehicle_group_id}`) : undefined) ?? {
          reconciliationStatus: 'unreconciled',
          invoiceStatus: 'uninvoiced',
          settlementStatus: 'unsettled',
          isLocked: false,
        }

      const scopedAllocSumFen = visibleAllocs.reduce((sum, a) => sum + parseMoneyToFen(a.allocatedAmount), 0n)
      const canEdit = canWrite && !isScopeTruncated && !financeStatus.isLocked
      const editBlockedReason = !canWrite
        ? '当前账号没有费用编辑权限'
        : isScopeTruncated
          ? '该费用包含超出您客户集团权限范围的拼单订单或合同，仅展示授权范围内明细，禁止修改或删除'
          : financeStatus.isLocked
            ? '该费用已进入财务对账、开票或付款流程，已锁定不可修改'
            : null

      const sanitizedAllocs: PactaBusinessExpenseOrderAllocationView[] = visibleAllocs.map((a) => ({
        id: a.id,
        dispatchBatchId: a.dispatchBatchId,
        batchCode: a.batchCode,
        fulfillmentLineId: a.fulfillmentLineId,
        productName: a.productName,
        customerGroupId: a.customerGroupId,
        weightTon: a.weightTon,
        weightSource: a.weightSource,
        allocatedAmount: a.allocatedAmount,
        isManualOverride: a.isManualOverride,
      }))
      const sanitizedContracts: PactaBusinessExpenseContractView[] = visibleContracts.map((c) => ({
        legalContractId: c.legalContractId,
        folioContractId: c.folioContractId,
        contractNumber: c.contractNumber,
        title: c.title,
        customerGroupId: c.customerGroupId,
        dealId: c.dealId,
        dealName: c.dealName,
      }))

      views.push({
        id,
        code: row.code ? String(row.code) : null,
        referenceNo: row.reference_no ? String(row.reference_no) : null,
        costType: String(row.cost_type),
        label: String(row.label),
        allocationScope: (row.allocation_scope === 'order_allocated'
          ? 'order_allocated'
          : 'contract_only') as BusinessCostAllocationScope,
        allocationBasis: row.allocation_basis ? (String(row.allocation_basis) as BusinessCostAllocationBasis) : null,
        borneBy: (VALID_BORNE_BY.has(row.borne_by as BusinessCostBorneBy)
          ? row.borne_by
          : 'company') as BusinessCostBorneBy,
        currency: String(row.currency ?? 'CNY'),
        dealId: !isScopeTruncated || dealAuthorized ? (row.deal_id ? String(row.deal_id) : null) : null,
        dealName:
          !isScopeTruncated || dealAuthorized
            ? (row.deal_name ? String(row.deal_name).trim() : null) || (row.deal_code ? String(row.deal_code) : null)
            : null,
        deals: [...authorizedDealsMap.values()],
        ownEntityId: row.own_entity_id ? String(row.own_entity_id) : null,
        ownEntityName: row.own_entity_name ? String(row.own_entity_name) : null,
        payeePartyId: row.payee_party_id ? String(row.payee_party_id) : null,
        payeePartyName: row.payee_party_name ? String(row.payee_party_name) : null,
        periodStart: toDateOnly(row.period_start),
        periodEnd: toDateOnly(row.period_end),
        expectedPaymentDate: toDateOnly(row.expected_payment_date),
        externalTonnageNote: isScopeTruncated ? null : row.external_tonnage_note ? String(row.external_tonnage_note) : null,
        notes: String(row.notes ?? ''),
        status,
        // Hard Constraint #6: Never leak whole-order totals when truncated across groups
        grossAmount: isScopeTruncated
          ? null
          : row.gross_amount != null
            ? formatFenToMoney(parseMoneyToFen(row.gross_amount))
            : formatFenToMoney(effectiveFen),
        externalSharedTonnage: isScopeTruncated
          ? null
          : row.external_shared_tonnage != null
            ? Number(row.external_shared_tonnage).toFixed(3)
            : null,
        externalSharedAmount: isScopeTruncated
          ? null
          : row.external_shared_amount != null
            ? formatFenToMoney(parseMoneyToFen(row.external_shared_amount))
            : null,
        estimatedAmount: isScopeTruncated ? null : formatFenToMoney(estFen),
        actualAmount: isScopeTruncated ? null : formatFenToMoney(actFen),
        offsetAmount: isScopeTruncated ? null : formatFenToMoney(offFen),
        claimDeductionAmount: isScopeTruncated ? null : formatFenToMoney(claimDedFen),
        effectiveAmount: isScopeTruncated ? null : formatFenToMoney(effectiveFen),
        scopedAllocatedTotal:
          visibleAllocs.length > 0
            ? formatFenToMoney(scopedAllocSumFen)
            : isScopeTruncated
              ? null
              : formatFenToMoney(effectiveFen),
        orderAllocations: sanitizedAllocs,
        contracts: sanitizedContracts,
        financeStatus,
        isScopeTruncated,
        canEdit,
        editBlockedReason,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
      })
    }

    return { items: views }
  }

  async getBusinessExpense(actor: PactaActor, costItemId: string): Promise<PactaBusinessExpenseView> {
    const scope = await inspectBusinessCostActorScope(this.pool, actor, costItemId)
    if (!scope.exists || scope.isDeleted) {
      throw new HttpError(404, '业务费用记录不存在或已删除')
    }
    if (scope.access === 'none') {
      throw new HttpError(403, '无权查看该业务费用')
    }
    const workspace = await this.listBusinessExpensesWorkspace(actor)
    const found = workspace.items.find((item) => item.id === costItemId)
    if (!found) throw new HttpError(403, '无权查看该业务费用')
    return found
  }

  async createBusinessExpense(
    actor: PactaActor,
    input: PactaCreateBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有业务费用编辑权限')
    }
    if (!(await safeCoreTableExists(this.pool, 'public', 'other_cost_items'))) {
      throw new HttpError(503, '业务费用核心数据表尚未初始化')
    }

    const costType = VALID_COST_TYPES.has(input.costType) ? input.costType : null
    if (!costType) throw new HttpError(400, '费用类型无效')
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (!label || label.length > 160) throw new HttpError(400, '请填写费用说明（1~160字）')
    const currency = input.currency && VALID_CURRENCIES.has(input.currency) ? input.currency : 'CNY'
    const allocationScope: BusinessCostAllocationScope =
      input.allocationScope && VALID_ALLOCATION_SCOPES.has(input.allocationScope)
        ? input.allocationScope
        : input.orderAllocations && input.orderAllocations.length > 0
          ? 'order_allocated'
          : 'contract_only'
    const allocationBasis: BusinessCostAllocationBasis | null =
      allocationScope === 'order_allocated'
        ? input.allocationBasis && VALID_ALLOCATION_BASES.has(input.allocationBasis)
          ? input.allocationBasis
          : 'auto_tonnage'
        : null
    const borneBy: BusinessCostBorneBy =
      input.borneBy && VALID_BORNE_BY.has(input.borneBy) ? input.borneBy : 'company'
    const entryType = input.entryType === 'actual' ? 'actual' : 'estimate'
    const rawMoney = input.grossAmount ?? input.amount
    const grossFen = requirePositiveMoneyFen(rawMoney, '费用金额')
    const occurredOn = requireDate(input.occurredOn, '发生日期')
    const periodStart = optionalDate(input.periodStart, '费用周期开始日')
    const periodEnd = optionalDate(input.periodEnd, '费用周期结束日')
    if (periodStart && periodEnd && periodEnd < periodStart) {
      throw new HttpError(400, '费用周期结束日不能早于开始日')
    }
    const expectedPaymentDate = optionalDate(input.expectedPaymentDate, '预计付款日')
    const referenceNo = input.referenceNo?.trim().slice(0, 120) ?? ''
    const externalTonnageNote = input.externalTonnageNote?.trim().slice(0, 200) || null
    const notes = (input.notes ?? '').trim().slice(0, 500)

    // Policy A-1: Estimate lenient (payeePartyId optional), Actual strict (payeePartyId & ownEntityId mandatory when borne by company)
    if (borneBy === 'company' && entryType === 'actual') {
      if (!input.payeePartyId?.trim()) {
        throw new HttpError(400, '我方承担的实际费用必须填写收款服务商')
      }
      if (!input.ownEntityId?.trim()) {
        throw new HttpError(400, '我方承担的实际费用必须填写我方付款主体')
      }
    }

    const itemId = randomUUID()
    await this.store.withTransaction(async (client) => {
      const code = await nextPactaCode(client, 'businessCosts')
      const payeePartyId = await resolvePayeePartyId(client, input.payeePartyId)
      const ownEntityId = await resolveOwnEntityId(client, input.ownEntityId)

      // Hard Constraint #1 & Policy A-1: Re-validate final resolved payee & ownEntity inside tx
      if (borneBy === 'company' && entryType === 'actual') {
        if (!payeePartyId) {
          throw new HttpError(400, '我方承担的实际费用必须填写有效的收款服务商')
        }
        if (!ownEntityId) {
          throw new HttpError(400, '我方承担的实际费用必须填写有效的我方付款主体')
        }
      }

      const rawContractIds = [
        ...(input.contractIds ?? []),
        ...(input.contractId?.trim() ? [input.contractId.trim()] : []),
      ]
      const resolvedContracts = await resolveAndValidateContracts(client, actor, rawContractIds)

      let resolvedLines: ResolvedOrderLineForAllocation[] = []
      let computedAllocation: ReturnType<typeof computeBusinessCostOrderAllocations> | null = null
      if (allocationScope === 'order_allocated') {
        resolvedLines = await resolveAndValidateOrderAllocations(client, actor, input.orderAllocations ?? [])
        try {
          computedAllocation = computeBusinessCostOrderAllocations({
            grossAmount: formatFenToMoney(grossFen),
            allocationBasis: allocationBasis!,
            externalSharedTonnage: input.externalSharedTonnage,
            rows: resolvedLines,
          })
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : '订单分摊计算失败')
        }
      }

      const derivedDealIds = await collectDerivedDealIdsForExpense(client, {
        contractDealIds: resolvedContracts.map((c) => c.dealId),
        fulfillmentLineIds: resolvedLines.map((l) => l.fulfillmentLineId),
        executionIds: resolvedLines.map((l) => l.legacyExecutionId).filter((id): id is string => Boolean(id)),
      })

      const explicitDealId = input.dealId?.trim() || null
      const resolvedDealId = explicitDealId ?? (derivedDealIds.length === 1 ? derivedDealIds[0]! : null)
      if (resolvedDealId) {
        await assertDealWritableForActor(client, actor, resolvedDealId)
      }

      if (allocationScope !== 'order_allocated' && !resolvedDealId && resolvedContracts.length === 0) {
        throw new HttpError(400, '合同级费用请至少关联一个合同归组或合同')
      }

      // Hard Constraint #1: Block creating business costs into a closed payable period or verified profit month
      const closedDealIds = [...new Set([...derivedDealIds, ...(resolvedDealId ? [resolvedDealId] : [])])]
      const closedCheck = await inspectBusinessCostClosedPeriod(client, {
        occurredOn,
        currency,
        ownEntityId,
        payeePartyId,
        dealIds: closedDealIds,
        contractIds: resolvedContracts.map((c) => c.legalContractId),
        executionIds: (computedAllocation?.allocations ?? [])
          .map((a) => a.legacyExecutionId)
          .filter((id): id is string => Boolean(id)),
      })
      if (closedCheck.locked) {
        throw new HttpError(409, closedCheck.reason ?? '所选发生日期所属期间已关账，禁止新增业务费用')
      }

      const effectiveBusinessAmount = computedAllocation
        ? computedAllocation.effectiveBusinessAmount
        : formatFenToMoney(grossFen)
      const primaryContractId = resolvedContracts[0]?.legalContractId ?? null

      await client.query(
        `INSERT INTO public.other_cost_items (
           id, code, reference_no, deal_id, contract_id, cost_type, label, currency,
           allocation_scope, allocation_basis, borne_by, own_entity_id, payee_party_id,
           gross_amount, external_shared_tonnage, external_shared_amount, external_tonnage_note,
           period_start, period_end, expected_payment_date, notes, created_by_auth_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [
          itemId,
          code,
          referenceNo,
          resolvedDealId,
          primaryContractId,
          costType,
          label,
          currency,
          allocationScope,
          allocationBasis,
          borneBy,
          ownEntityId,
          payeePartyId,
          formatFenToMoney(grossFen),
          computedAllocation?.externalSharedTonnage ?? null,
          computedAllocation?.externalSharedAmount ?? null,
          externalTonnageNote,
          periodStart,
          periodEnd,
          expectedPaymentDate,
          notes,
          actor.authUserId,
        ],
      )

      const entryId = randomUUID()
      await client.query(
        `INSERT INTO public.other_cost_entries (
           id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          entryId,
          itemId,
          entryType,
          effectiveBusinessAmount,
          occurredOn,
          notes,
          actor.authUserId,
          `pacta-bc:${itemId}:init`,
        ],
      )

      for (const c of resolvedContracts) {
        await client.query(
          `INSERT INTO public.other_cost_contracts (cost_item_id, legal_contract_id, folio_contract_id, source_role)
           VALUES ($1,$2,$3,'explicit_contract')
           ON CONFLICT (cost_item_id, legal_contract_id) DO NOTHING`,
          [itemId, c.legalContractId, c.folioContractId],
        )
      }

      if (computedAllocation) {
        for (const a of computedAllocation.allocations) {
          await client.query(
            `INSERT INTO public.other_cost_order_allocations (
               id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
               weight_ton, weight_source, allocated_amount, is_manual_override
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              randomUUID(),
              itemId,
              a.dispatchBatchId,
              a.fulfillmentLineId,
              a.legacyExecutionId,
              a.weightTon,
              a.weightSource,
              a.allocatedAmount,
              a.isManualOverride,
            ],
          )
        }
        const nextTargets = await buildLedgerTargets(client, computedAllocation.allocations, resolvedDealId)
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId: itemId,
          currency: toBusinessCostCurrency(currency),
          effectiveMonth: occurredOn.slice(0, 7),
          entryKind: 'initial',
          idempotencyKey: `pacta-bc:${itemId}:init`,
          sourceEntryId: entryId,
          nextTargets,
        })
        const execIds = await findExecutionIdsForBusinessCost(client, itemId)
        await refreshUnsealedSnapshotsForExecutions(client, execIds)
      }
    })

    return this.getBusinessExpense(actor, itemId)
  }

  async updateBusinessExpense(
    actor: PactaActor,
    costItemId: string,
    input: PactaUpdateBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有业务费用编辑权限')
    }

    await this.store.withTransaction(async (client) => {
      // Hard Constraint #1, #3 & #6: Acquire unified lock + row lock FIRST, then re-verify full-object scope under lock!
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: costItemId }])

      const item = (
        await client.query<QueryResultRow>(
          `SELECT * FROM public.other_cost_items WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [costItemId],
        )
      ).rows[0]
      if (!item) throw new HttpError(404, '业务费用记录不存在或已删除')

      await assertActorCanAccessBusinessCostFully(client, actor, costItemId, '编辑该业务费用')

      const occurredOn = input.occurredOn
        ? requireDate(input.occurredOn, '调整发生日期')
        : new Date().toISOString().slice(0, 10)
      const lock = await inspectBusinessCostFinanceLock(client, costItemId, { occurredOn })
      if (lock.locked) {
        throw new HttpError(409, lock.reason ?? '该业务费用已锁定，禁止修改')
      }

      const entryCols = await safeCoreTableColumns(client, 'public', 'other_cost_entries')
      const entries = (
        await client.query<
          QueryResultRow & {
            id: string
            entry_type: 'estimate' | 'actual' | 'offset'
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
      const entrySummary = summarizeBusinessCostEntries(entries)
      const prevEffectiveFen = entrySummary.effectiveFen
      const hasActualEntry = entrySummary.netActualFen > 0n

      const nextCostType =
        input.costType !== undefined
          ? VALID_COST_TYPES.has(input.costType)
            ? input.costType
            : (() => {
                throw new HttpError(400, '费用类型无效')
              })()
          : String(item.cost_type)
      const nextLabel =
        input.label !== undefined
          ? (() => {
              const t = input.label.trim()
              if (!t || t.length > 160) throw new HttpError(400, '费用说明须为 1~160 字')
              return t
            })()
          : String(item.label)
      const nextCurrency =
        input.currency !== undefined
          ? VALID_CURRENCIES.has(input.currency)
            ? input.currency
            : (() => {
                throw new HttpError(400, '币种无效')
              })()
          : String(item.currency)
      // Hard Constraint #2: Never allow mutating currency once cost entries exist (prevents header/ledger currency split)
      if (nextCurrency !== String(item.currency) && entries.length > 0) {
        throw new HttpError(400, '已生成流水的业务费用禁止直接修改币种，请删除或冲销后按正确币种重新登记')
      }
      const nextBorneBy: BusinessCostBorneBy =
        input.borneBy !== undefined
          ? VALID_BORNE_BY.has(input.borneBy)
            ? input.borneBy
            : (() => {
                throw new HttpError(400, '费用承担方无效')
              })()
          : (String(item.borne_by ?? 'company') as BusinessCostBorneBy)

      const nextPayeePartyId =
        input.payeePartyId !== undefined
          ? await resolvePayeePartyId(client, input.payeePartyId)
          : (item.payee_party_id ? String(item.payee_party_id) : null)
      const nextOwnEntityId =
        input.ownEntityId !== undefined
          ? await resolveOwnEntityId(client, input.ownEntityId)
          : (item.own_entity_id ? String(item.own_entity_id) : null)

      if (nextBorneBy === 'company' && hasActualEntry) {
        if (!nextPayeePartyId) throw new HttpError(400, '我方承担的实际费用必须保留收款服务商')
        if (!nextOwnEntityId) throw new HttpError(400, '我方承担的实际费用必须保留我方付款主体')
      }

      const allocationScope = (item.allocation_scope === 'order_allocated'
        ? 'order_allocated'
        : 'contract_only') as BusinessCostAllocationScope
      const nextAllocationBasis: BusinessCostAllocationBasis | null =
        allocationScope === 'order_allocated'
          ? input.allocationBasis && VALID_ALLOCATION_BASES.has(input.allocationBasis)
            ? input.allocationBasis
            : ((item.allocation_basis as BusinessCostAllocationBasis | null) ?? 'auto_tonnage')
          : null

      const nextGrossFen =
        input.grossAmount !== undefined
          ? requirePositiveMoneyFen(input.grossAmount, '费用总额')
          : item.gross_amount != null
            ? parseMoneyToFen(item.gross_amount)
            : prevEffectiveFen

      const nextExtTonnage =
        input.externalSharedTonnage !== undefined ? input.externalSharedTonnage : item.external_shared_tonnage
      const nextExtNote =
        input.externalTonnageNote !== undefined
          ? input.externalTonnageNote?.trim().slice(0, 200) || null
          : item.external_tonnage_note

      const prevExecIds = await findExecutionIdsForBusinessCost(client, costItemId)

      let resolvedLines: ResolvedOrderLineForAllocation[] = []
      let computedAllocation: ReturnType<typeof computeBusinessCostOrderAllocations> | null = null
      if (allocationScope === 'order_allocated') {
        let targetRows: PactaBusinessExpenseOrderInput[]
        if (input.orderAllocations !== undefined) {
          targetRows = input.orderAllocations
        } else {
          const existingAllocs = (
            await client.query<
              QueryResultRow & {
                dispatch_batch_id: string | null
                fulfillment_line_id: string | null
                allocated_amount: string
                is_manual_override: boolean
              }
            >(
              `SELECT dispatch_batch_id, fulfillment_line_id, allocated_amount, is_manual_override
               FROM public.other_cost_order_allocations
               WHERE cost_item_id = $1
               ORDER BY id ASC`,
              [costItemId],
            )
          ).rows
          targetRows = existingAllocs.map((a) => ({
            dispatchBatchId: a.dispatch_batch_id,
            fulfillmentLineId: a.fulfillment_line_id,
            manualAllocatedAmount: a.is_manual_override ? a.allocated_amount : undefined,
          }))
        }
        resolvedLines = await resolveAndValidateOrderAllocations(client, actor, targetRows)
        try {
          computedAllocation = computeBusinessCostOrderAllocations({
            grossAmount: formatFenToMoney(nextGrossFen),
            allocationBasis: nextAllocationBasis!,
            externalSharedTonnage: nextExtTonnage,
            rows: resolvedLines,
          })
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : '订单分摊计算失败')
        }
      }

      let finalLegalContractIds: string[] = []
      let finalContractDealIds: Array<string | null> = []
      if (input.contractIds !== undefined) {
        const resolvedContracts = await resolveAndValidateContracts(client, actor, input.contractIds)
        await client.query(`DELETE FROM public.other_cost_contracts WHERE cost_item_id = $1`, [costItemId])
        for (const c of resolvedContracts) {
          await client.query(
            `INSERT INTO public.other_cost_contracts (cost_item_id, legal_contract_id, folio_contract_id, source_role)
             VALUES ($1,$2,$3,'explicit_contract')
             ON CONFLICT (cost_item_id, legal_contract_id) DO NOTHING`,
            [costItemId, c.legalContractId, c.folioContractId],
          )
        }
        await client.query(`UPDATE public.other_cost_items SET contract_id = $2 WHERE id = $1`, [
          costItemId,
          resolvedContracts[0]?.legalContractId ?? null,
        ])
        finalLegalContractIds = resolvedContracts.map((c) => c.legalContractId)
        finalContractDealIds = resolvedContracts.map((c) => c.dealId)
      } else {
        const existingContracts = (
          await client.query<QueryResultRow & { legal_contract_id: string | null; deal_id: string | null }>(
            `SELECT COALESCE(occ.legal_contract_id, lc2.id) AS legal_contract_id,
                    COALESCE(lc.deal_id, lc2.deal_id) AS deal_id
             FROM public.other_cost_contracts occ
             LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
             LEFT JOIN public.legal_contracts lc2 ON occ.legal_contract_id IS NULL AND lc2.folio_contract_id = occ.folio_contract_id
             WHERE occ.cost_item_id = $1`,
            [costItemId],
          )
        ).rows
        if (existingContracts.length > 0) {
          finalLegalContractIds = existingContracts
            .map((r) => (r.legal_contract_id ? String(r.legal_contract_id) : null))
            .filter((v): v is string => Boolean(v))
          finalContractDealIds = existingContracts.map((r) => (r.deal_id ? String(r.deal_id) : null))
        } else if (item.contract_id) {
          const directRow = (
            await client.query<QueryResultRow & { id: string; deal_id: string | null }>(
              `SELECT id, deal_id FROM public.legal_contracts WHERE id = $1`,
              [item.contract_id],
            )
          ).rows[0]
          if (directRow) {
            finalLegalContractIds = [String(directRow.id)]
            finalContractDealIds = [directRow.deal_id ? String(directRow.deal_id) : null]
          }
        }
      }

      const derivedDealIds = await collectDerivedDealIdsForExpense(client, {
        contractDealIds: finalContractDealIds,
        fulfillmentLineIds: resolvedLines.map((l) => l.fulfillmentLineId),
        executionIds: resolvedLines.map((l) => l.legacyExecutionId).filter((id): id is string => Boolean(id)),
      })
      const hasLinkedContractsOrOrders = resolvedLines.length > 0 || finalLegalContractIds.length > 0
      const prevDealId = item.deal_id ? String(item.deal_id) : null
      const explicitDealId = input.dealId?.trim() || null
      let nextDealId: string | null
      if (explicitDealId) {
        nextDealId = explicitDealId
      } else if (hasLinkedContractsOrOrders) {
        nextDealId = derivedDealIds.length === 1 ? derivedDealIds[0]! : null
      } else {
        // Legacy deal-only item without contracts/orders: keep original deal_id unless explicitly cleared
        nextDealId = input.dealId === undefined ? prevDealId : null
      }
      if (nextDealId && nextDealId !== prevDealId) {
        await assertDealWritableForActor(client, actor, nextDealId)
      }
      if (allocationScope !== 'order_allocated' && !nextDealId && finalLegalContractIds.length === 0) {
        throw new HttpError(400, '合同级费用请至少关联一个合同或合同归组')
      }

      const nextEffectiveFen = computedAllocation
        ? parseMoneyToFen(computedAllocation.effectiveBusinessAmount)
        : nextGrossFen
      const deltaFen = nextEffectiveFen - prevEffectiveFen
      const opKey = `pacta-bc-edit:${costItemId}:${Date.now()}:${randomUUID().slice(0, 8)}`
      let diffEntryId: string | null = null

      if (deltaFen !== 0n) {
        // Re-check closed period against final nextOwnEntityId / nextPayeePartyId / nextCurrency
        const closedDealIds = [...new Set([...derivedDealIds, ...(nextDealId ? [nextDealId] : [])])]
        const closedAfterEdit = await inspectBusinessCostClosedPeriod(client, {
          occurredOn,
          currency: nextCurrency,
          ownEntityId: nextOwnEntityId,
          payeePartyId: nextPayeePartyId,
          dealIds: closedDealIds,
          contractIds: finalLegalContractIds,
        })
        if (closedAfterEdit.locked) {
          throw new HttpError(409, closedAfterEdit.reason ?? '所选调整发生日期所属期间已关账，禁止修改')
        }
        diffEntryId = randomUUID()
        const adjType = deltaFen > 0n ? (hasActualEntry ? 'actual' : 'estimate') : 'offset'
        const absFen = deltaFen > 0n ? deltaFen : -deltaFen
        const entryKey =
          adjType === 'offset'
            ? hasActualEntry
              ? `${opKey}:act_offset`
              : `${opKey}:est_offset`
            : `${opKey}:${adjType}`
        await client.query(
          `INSERT INTO public.other_cost_entries (
             id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            diffEntryId,
            costItemId,
            adjType,
            formatFenToMoney(absFen),
            occurredOn,
            input.notes?.trim() || '业务费用调整差额',
            actor.authUserId,
            entryKey,
          ],
        )
      }

      await client.query(
        `UPDATE public.other_cost_items
         SET deal_id = $2,
             cost_type = $3,
             label = $4,
             reference_no = $5,
             currency = $6,
             allocation_basis = $7,
             borne_by = $8,
             own_entity_id = $9,
             payee_party_id = $10,
             gross_amount = $11,
             external_shared_tonnage = $12,
             external_shared_amount = $13,
             external_tonnage_note = $14,
             period_start = $15,
             period_end = $16,
             expected_payment_date = $17,
             notes = $18,
             updated_at = now()
         WHERE id = $1`,
        [
          costItemId,
          nextDealId,
          nextCostType,
          nextLabel,
          input.referenceNo !== undefined ? input.referenceNo?.trim().slice(0, 120) ?? '' : (item.reference_no ?? ''),
          nextCurrency,
          nextAllocationBasis,
          nextBorneBy,
          nextOwnEntityId,
          nextPayeePartyId,
          formatFenToMoney(nextGrossFen),
          computedAllocation?.externalSharedTonnage ?? null,
          computedAllocation?.externalSharedAmount ?? null,
          nextExtNote,
          input.periodStart !== undefined ? optionalDate(input.periodStart, '费用周期开始日') : item.period_start,
          input.periodEnd !== undefined ? optionalDate(input.periodEnd, '费用周期结束日') : item.period_end,
          input.expectedPaymentDate !== undefined
            ? optionalDate(input.expectedPaymentDate, '预计付款日')
            : item.expected_payment_date,
          input.notes !== undefined ? input.notes.trim().slice(0, 500) : item.notes,
        ],
      )

      if (computedAllocation) {
        await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id = $1`, [costItemId])
        for (const a of computedAllocation.allocations) {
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
              a.legacyExecutionId,
              a.weightTon,
              a.weightSource,
              a.allocatedAmount,
              a.isManualOverride,
            ],
          )
        }
        const nextTargets = await buildLedgerTargets(
          client,
          computedAllocation.allocations,
          nextDealId,
        )
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toBusinessCostCurrency(nextCurrency),
          effectiveMonth: occurredOn.slice(0, 7),
          entryKind: 'reallocation',
          idempotencyKey: opKey,
          sourceEntryId: diffEntryId,
          nextTargets,
        })
        const nextExecIds = await findExecutionIdsForBusinessCost(client, costItemId)
        await refreshUnsealedSnapshotsForExecutions(client, [...new Set([...prevExecIds, ...nextExecIds])])
      }
    })

    return this.getBusinessExpense(actor, costItemId)
  }

  async reconcileBusinessExpense(
    actor: PactaActor,
    costItemId: string,
    input: PactaReconcileBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有业务费用核平权限')
    }
    const rawAmount = input.grossAmount ?? input.actualAmount
    const grossFen = requirePositiveMoneyFen(rawAmount, '实际账单金额')
    const occurredOn = requireDate(input.occurredOn, '实际确认日期')
    const expectedPaymentDate =
      input.expectedPaymentDate !== undefined ? optionalDate(input.expectedPaymentDate, '预计付款日') : undefined
    const notes = (input.notes ?? '').trim().slice(0, 500)

    await this.store.withTransaction(async (client) => {
      // Hard Constraint #1, #3 & #6: Acquire unified lock + row lock FIRST, then re-verify full-object scope under lock!
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: costItemId }])

      const item = (
        await client.query<QueryResultRow>(
          `SELECT * FROM public.other_cost_items WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [costItemId],
        )
      ).rows[0]
      if (!item) throw new HttpError(404, '业务费用记录不存在或已删除')

      await assertActorCanAccessBusinessCostFully(client, actor, costItemId, '核平该业务费用')

      const lock = await inspectBusinessCostFinanceLock(client, costItemId, { occurredOn })
      if (lock.locked) {
        throw new HttpError(409, lock.reason ?? '该业务费用已锁定，无法核平')
      }

      const borneBy = String(item.borne_by ?? 'company') as BusinessCostBorneBy
      const nextPayeePartyId =
        input.payeePartyId !== undefined
          ? await resolvePayeePartyId(client, input.payeePartyId)
          : item.payee_party_id
            ? String(item.payee_party_id)
            : null
      const nextOwnEntityId =
        input.ownEntityId !== undefined
          ? await resolveOwnEntityId(client, input.ownEntityId)
          : item.own_entity_id
            ? String(item.own_entity_id)
            : null

      // Policy A-1: Actual strict validation for company-borne expenses
      if (borneBy === 'company') {
        if (!nextPayeePartyId) throw new HttpError(400, '转实际账单前必须补齐收款服务商')
        if (!nextOwnEntityId) throw new HttpError(400, '转实际账单前必须补齐我方付款主体')
      }

      // Hard Constraint #1: Also validate closed period against the FINAL payeePartyId & ownEntityId
      const closedAfterReconcile = await inspectBusinessCostClosedPeriod(client, {
        occurredOn,
        currency: String(item.currency),
        ownEntityId: nextOwnEntityId,
        payeePartyId: nextPayeePartyId,
        dealIds: item.deal_id ? [String(item.deal_id)] : [],
        contractIds: item.contract_id ? [String(item.contract_id)] : [],
      })
      if (closedAfterReconcile.locked) {
        throw new HttpError(409, closedAfterReconcile.reason ?? '所选确认日期所属期间已关账，无法核平')
      }

      const allocationScope = (item.allocation_scope === 'order_allocated'
        ? 'order_allocated'
        : 'contract_only') as BusinessCostAllocationScope
      const nextBasis =
        allocationScope === 'order_allocated'
          ? input.allocationBasis && VALID_ALLOCATION_BASES.has(input.allocationBasis)
            ? input.allocationBasis
            : ((item.allocation_basis as BusinessCostAllocationBasis | null) ?? 'auto_tonnage')
          : null
      const nextExtTonnage =
        input.externalSharedTonnage !== undefined ? input.externalSharedTonnage : item.external_shared_tonnage
      const prevExecIds = await findExecutionIdsForBusinessCost(client, costItemId)

      let computedAllocation: ReturnType<typeof computeBusinessCostOrderAllocations> | null = null
      if (allocationScope === 'order_allocated') {
        const existingAllocs =
          input.orderAllocations ??
          (
            await client.query<
              QueryResultRow & {
                dispatch_batch_id: string | null
                fulfillment_line_id: string | null
                allocated_amount: string
                is_manual_override: boolean
              }
            >(
              `SELECT dispatch_batch_id, fulfillment_line_id, allocated_amount, is_manual_override
               FROM public.other_cost_order_allocations
               WHERE cost_item_id = $1
               ORDER BY id ASC`,
              [costItemId],
            )
          ).rows.map((a) => ({
            dispatchBatchId: a.dispatch_batch_id,
            fulfillmentLineId: a.fulfillment_line_id,
            manualAllocatedAmount: a.is_manual_override ? a.allocated_amount : undefined,
          }))
        const resolvedLines = await resolveAndValidateOrderAllocations(client, actor, existingAllocs)
        try {
          computedAllocation = computeBusinessCostOrderAllocations({
            grossAmount: formatFenToMoney(grossFen),
            allocationBasis: nextBasis!,
            externalSharedTonnage: nextExtTonnage,
            rows: resolvedLines,
          })
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : '订单分摊计算失败')
        }
      }

      const targetActualFen = computedAllocation
        ? parseMoneyToFen(computedAllocation.effectiveBusinessAmount)
        : grossFen

      const entryCols = await safeCoreTableColumns(client, 'public', 'other_cost_entries')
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
      const { netEstimateFen: netEstRemainingFen, netActualFen } = summarizeBusinessCostEntries(entries)
      const opKey = `pacta-bc-reconcile:${costItemId}:${Date.now()}:${randomUUID().slice(0, 8)}`
      let primaryEntryId: string | null = null

      if (netActualFen === 0n) {
        // Estimate -> Actual: record actual amount and offset ALL remaining estimate (including equal amount 100 -> 100!)
        primaryEntryId = randomUUID()
        await client.query(
          `INSERT INTO public.other_cost_entries (
             id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
           ) VALUES ($1,$2,'actual',$3,$4,$5,$6,$7)`,
          [primaryEntryId, costItemId, formatFenToMoney(targetActualFen), occurredOn, notes, actor.authUserId, `${opKey}:actual`],
        )
        if (netEstRemainingFen > 0n) {
          await client.query(
            `INSERT INTO public.other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [
              randomUUID(),
              costItemId,
              formatFenToMoney(netEstRemainingFen),
              occurredOn,
              notes || '实际账单冲抵原预估',
              actor.authUserId,
              `${opKey}:est_offset`,
            ],
          )
        }
      } else {
        // Already actual: offset any residual estimate first, then post exact actual delta with explicit :act_offset tag
        if (netEstRemainingFen > 0n) {
          await client.query(
            `INSERT INTO public.other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [
              randomUUID(),
              costItemId,
              formatFenToMoney(netEstRemainingFen),
              occurredOn,
              notes || '实际账单结清残余预估',
              actor.authUserId,
              `${opKey}:est_offset`,
            ],
          )
        }
        const diffFen = targetActualFen - netActualFen
        if (diffFen > 0n) {
          primaryEntryId = randomUUID()
          await client.query(
            `INSERT INTO public.other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'actual',$3,$4,$5,$6,$7)`,
            [primaryEntryId, costItemId, formatFenToMoney(diffFen), occurredOn, notes || '实际金额调增', actor.authUserId, `${opKey}:actual_delta`],
          )
        } else if (diffFen < 0n) {
          primaryEntryId = randomUUID()
          await client.query(
            `INSERT INTO public.other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [primaryEntryId, costItemId, formatFenToMoney(-diffFen), occurredOn, notes || '实际金额调减', actor.authUserId, `${opKey}:act_offset`],
          )
        }
      }

      await client.query(
        `UPDATE public.other_cost_items
         SET payee_party_id = $2,
             own_entity_id = $3,
             gross_amount = $4,
             allocation_basis = $5,
             external_shared_tonnage = $6,
             external_shared_amount = $7,
             external_tonnage_note = COALESCE($8, external_tonnage_note),
             expected_payment_date = CASE WHEN $9::boolean THEN $10::date ELSE expected_payment_date END,
             updated_at = now()
         WHERE id = $1`,
        [
          costItemId,
          nextPayeePartyId,
          nextOwnEntityId,
          formatFenToMoney(grossFen),
          nextBasis,
          computedAllocation?.externalSharedTonnage ?? null,
          computedAllocation?.externalSharedAmount ?? null,
          input.externalTonnageNote !== undefined ? input.externalTonnageNote?.trim().slice(0, 200) || null : null,
          expectedPaymentDate !== undefined,
          expectedPaymentDate ?? null,
        ],
      )

      if (computedAllocation) {
        await client.query(`DELETE FROM public.other_cost_order_allocations WHERE cost_item_id = $1`, [costItemId])
        for (const a of computedAllocation.allocations) {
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
              a.legacyExecutionId,
              a.weightTon,
              a.weightSource,
              a.allocatedAmount,
              a.isManualOverride,
            ],
          )
        }
        const nextTargets = await buildLedgerTargets(
          client,
          computedAllocation.allocations,
          item.deal_id ? String(item.deal_id) : null,
        )
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toBusinessCostCurrency(item.currency),
          effectiveMonth: occurredOn.slice(0, 7),
          entryKind: 'reconcile_delta',
          idempotencyKey: opKey,
          sourceEntryId: primaryEntryId,
          nextTargets,
        })
        const nextExecIds = await findExecutionIdsForBusinessCost(client, costItemId)
        await refreshUnsealedSnapshotsForExecutions(client, [...new Set([...prevExecIds, ...nextExecIds])])
      }
    })

    return this.getBusinessExpense(actor, costItemId)
  }

  /**
   * Channel A: Apply a cargo-damage claim deduction directly against a company-borne payable
   * logistics/freight expense (`other_cost_items` + `other_cost_entries` offset entry).
   * Strictly validates `0 < deductionAmount <= current remaining net payable` so payables never go negative.
   */
  async applyDamageClaimDeduction(
    actor: PactaActor,
    costItemId: string,
    input: PactaApplyClaimDeductionInput,
  ): Promise<PactaBusinessExpenseView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有登记物流费用货损扣减的权限')
    }
    const deductionFen = requirePositiveMoneyFen(input.deductionAmount, '货损扣减金额')
    const occurredOn = requireDate(input.occurredOn, '扣减发生日期')
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!reason || reason.length > 500) {
      throw new HttpError(400, '请填写货损扣减原因（1~500字）')
    }
    const extraNotes = (input.notes ?? '').trim().slice(0, 300)
    const entryNotes = `[货损扣减] ${reason}${extraNotes ? `；${extraNotes}` : ''}`.slice(0, 500)

    await this.store.withTransaction(async (client) => {
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: costItemId }])

      const item = (
        await client.query<QueryResultRow>(
          `SELECT * FROM public.other_cost_items WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [costItemId],
        )
      ).rows[0]
      if (!item) throw new HttpError(404, '业务费用记录不存在或已删除')

      await assertActorCanAccessBusinessCostFully(client, actor, costItemId, '对该费用执行货损扣减')

      if (String(item.borne_by ?? 'company') !== 'company') {
        throw new HttpError(400, '仅我方承担的应付物流/业务费用支持直接做货损索赔扣减')
      }
      if (String(item.cost_type) !== 'freight') {
        throw new HttpError(400, '货损索赔扣减仅支持物流运费类费用（freight），不可扣减仓储、报关等其他费用')
      }

      const targetLineId = input.fulfillmentLineId?.trim() || null
      let targetLineBatchId: string | null = null
      if (targetLineId) {
        const lineRow = (
          await client.query<QueryResultRow & { id: string; dispatch_batch_id: string; customer_group_id: string | null }>(
            `SELECT fl.id, fl.dispatch_batch_id, db.customer_group_id
             FROM pacta.fulfillment_lines fl
             JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
             WHERE fl.id = $1`,
            [targetLineId],
          )
        ).rows[0]
        if (!lineRow) throw new HttpError(404, '目标货损履约订单行不存在')
        if (!this.store.canActorAccessCustomerGroup(actor, lineRow.customer_group_id)) {
          throw new HttpError(403, '无权操作该客户集团订单的运费货损扣减')
        }
        await this.store.assertLineNotFinanciallyLocked(client, targetLineId)
        targetLineBatchId = lineRow.dispatch_batch_id
      }

      const lock = await inspectBusinessCostFinanceLock(client, costItemId, { occurredOn })
      if (lock.locked) {
        throw new HttpError(409, lock.reason ?? '该费用已进入财务对账或核销锁定，无法直接扣减运费')
      }

      const closedLock = await inspectBusinessCostClosedPeriod(client, {
        occurredOn,
        currency: String(item.currency),
        ownEntityId: item.own_entity_id ? String(item.own_entity_id) : null,
        payeePartyId: item.payee_party_id ? String(item.payee_party_id) : null,
        dealIds: item.deal_id ? [String(item.deal_id)] : [],
        contractIds: item.contract_id ? [String(item.contract_id)] : [],
      })
      if (closedLock.locked) {
        throw new HttpError(409, closedLock.reason ?? '扣减发生日期所属期间已关账，禁止修改')
      }

      // P0 #3: Verify NO linked execution is already settled/locked in Richer BEFORE mutating AP/entries
      const prevExecIds = await findExecutionIdsForBusinessCost(client, costItemId)
      const linkedExecIdSet = new Set(prevExecIds)
      if (targetLineId && (await safeCoreTableExists(client, 'public', 'executions'))) {
        const execCols = await safeCoreTableColumns(client, 'public', 'executions')
        if (execCols.has('pacta_fulfillment_line_id')) {
          const lineExecs = await client.query<{ id: string }>(
            `SELECT id FROM public.executions
             WHERE pacta_fulfillment_line_id = $1
               ${execCols.has('deleted_at') ? 'AND deleted_at IS NULL' : ''}`,
            [targetLineId],
          )
          for (const r of lineExecs.rows) linkedExecIdSet.add(r.id)
        }
      }
      if (linkedExecIdSet.size > 0 && (await safeCoreTableExists(client, 'public', 'executions'))) {
        const execCols = await safeCoreTableColumns(client, 'public', 'executions')
        const idList = [...linkedExecIdSet]
        const ph = idList.map((_, i) => `$${i + 1}`).join(', ')
        const execRows = (
          await client.query<
            QueryResultRow & {
              id: string
              deal_id: string | null
              purchase_contract_id: string | null
              sale_contract_id: string | null
              pacta_fulfillment_line_id: string | null
              execution_date: string | Date | null
              currency: string | null
            }
          >(
            `SELECT e.id, e.deal_id,
                    ${execCols.has('purchase_contract_id') ? 'e.purchase_contract_id' : 'NULL::text AS purchase_contract_id'},
                    ${execCols.has('sale_contract_id') ? 'e.sale_contract_id' : 'NULL::text AS sale_contract_id'},
                    ${execCols.has('pacta_fulfillment_line_id') ? 'e.pacta_fulfillment_line_id' : 'NULL::text AS pacta_fulfillment_line_id'},
                    ${execCols.has('execution_date') ? 'e.execution_date' : 'NULL::date AS execution_date'},
                    COALESCE(sc.currency, pc.currency, $${idList.length + 1}) AS currency
             FROM public.executions e
             LEFT JOIN public.legal_contracts sc ON sc.id = ${execCols.has('sale_contract_id') ? 'e.sale_contract_id' : 'NULL'}
             LEFT JOIN public.legal_contracts pc ON pc.id = ${execCols.has('purchase_contract_id') ? 'e.purchase_contract_id' : 'NULL'}
             WHERE e.id IN (${ph})
               ${execCols.has('deleted_at') ? 'AND e.deleted_at IS NULL' : ''}`,
            [...idList, String(item.currency)],
          )
        ).rows
        for (const e of execRows) {
          const execDateStr = toDateOnly(e.execution_date) ?? occurredOn
          const lockedExec = await isExecutionMonthLocked(client, {
            executionId: e.id,
            dealId: e.deal_id,
            purchaseContractId: e.purchase_contract_id,
            saleContractId: e.sale_contract_id,
            executionDate: execDateStr,
            currency: e.currency ?? String(item.currency),
          })
          if (lockedExec) {
            throw new HttpError(
              409,
              '该物流费用关联的订单执行已在 Richer 锁账或完成结算，无法直接扣减运费（避免应付减少但毛利不同步）；请向物流单独登记独立应收赔款',
            )
          }
          if (e.pacta_fulfillment_line_id) {
            await this.store.assertLineNotFinanciallyLocked(client, e.pacta_fulfillment_line_id)
          }
        }
      }

      const entryCols = await safeCoreTableColumns(client, 'public', 'other_cost_entries')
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
      const { netActualFen, effectiveFen } = summarizeBusinessCostEntries(entries)
      if (effectiveFen <= 0n) {
        throw new HttpError(400, '该笔费用当前剩余净应付为 0.00，无法继续扣减；余款请登记独立应收物流赔款')
      }
      if (deductionFen > effectiveFen) {
        throw new HttpError(
          400,
          `货损扣减金额（${formatFenToMoney(deductionFen)}）不能超过该笔费用当前剩余净应付（${formatFenToMoney(effectiveFen)}）；超出运费的余款请在「货损与扣款」登记独立应收物流赔款`,
        )
      }

      const allocationScope = String(item.allocation_scope ?? 'contract_only')
      type ExistingAllocRow = QueryResultRow & {
        id: string
        dispatch_batch_id: string | null
        fulfillment_line_id: string | null
        legacy_execution_id: string | null
        weight_ton: string | null
        weight_source: string
        allocated_amount: string
        is_manual_override: boolean
      }
      let existingAllocs: ExistingAllocRow[] = []
      const currentByAllocId = new Map<string, bigint>()
      let targetAlloc: ExistingAllocRow | undefined

      if (allocationScope === 'order_allocated') {
        existingAllocs = (
          await client.query<ExistingAllocRow>(
            `SELECT id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id,
                    weight_ton, weight_source, allocated_amount, is_manual_override
             FROM public.other_cost_order_allocations
             WHERE cost_item_id = $1
             ORDER BY id ASC`,
            [costItemId],
          )
        ).rows
        for (const a of existingAllocs) {
          currentByAllocId.set(a.id, parseMoneyToFen(a.allocated_amount))
        }
        // P0 #4 / Final #2: Multi-line allocated freight MUST specify target fulfillmentLineId (NEVER silently split across lines);
        // when targetLineId is specified, strictly verify this freight expense is allocated to that exact line and NEVER spill onto siblings!
        if (!targetLineId && existingAllocs.length > 1) {
          throw new HttpError(
            400,
            '该物流运费分摊在多笔订单行上，做货损扣减时必须明确指定目标订单行（fulfillmentLineId），禁止跨行按比例分摊扣减',
          )
        }
        if (targetLineId) {
          targetAlloc =
            existingAllocs.find((a) => a.fulfillment_line_id === targetLineId) ??
            existingAllocs.find((a) => !a.fulfillment_line_id && a.dispatch_batch_id === targetLineBatchId)
          if (!targetAlloc) {
            throw new HttpError(400, '该物流运费未关联当前货损订单行，禁止跨行扣减')
          }
          const targetAllocFen = currentByAllocId.get(targetAlloc.id) ?? 0n
          if (deductionFen > targetAllocFen) {
            throw new HttpError(
              400,
              `货损扣减金额（${formatFenToMoney(deductionFen)}）不能超过该订单行当前分摊的剩余运费（${formatFenToMoney(targetAllocFen)}），禁止跨行转嫁扣减；余款请登记独立应收物流赔款`,
            )
          }
        } else if (existingAllocs.length === 1) {
          targetAlloc = existingAllocs[0]!
          const targetAllocFen = currentByAllocId.get(targetAlloc.id) ?? 0n
          if (deductionFen > targetAllocFen) {
            throw new HttpError(
              400,
              `货损扣减金额（${formatFenToMoney(deductionFen)}）不能超过该订单行当前分摊的剩余运费（${formatFenToMoney(targetAllocFen)}）；余款请登记独立应收物流赔款`,
            )
          }
        }
      } else if (targetLineId) {
        // P0 #4: For contract_only freight expense, verify targetLineId belongs to the expense's deal or contract
        const dealId = item.deal_id ? String(item.deal_id) : null
        const contractId = item.contract_id ? String(item.contract_id) : null
        if (dealId || contractId) {
          const lineMatch = await client.query(
            `SELECT 1
             FROM pacta.contract_allocations ca
             JOIN public.legal_contracts lc ON lc.folio_contract_id = ca.folio_contract_id
             WHERE ca.fulfillment_line_id = $1
               AND ca.allocation_status <> 'cancelled'
               AND (($2::text IS NOT NULL AND lc.deal_id = $2) OR ($3::text IS NOT NULL AND lc.id = $3))
             LIMIT 1`,
            [targetLineId, dealId, contractId],
          )
          if (!lineMatch.rowCount) {
            throw new HttpError(400, '该物流运费与目标货损订单行不属于同一合同或业务，禁止跨单扣减')
          }
        }
      }

      const nextEffectiveFen = effectiveFen - deductionFen
      const opKey = `pacta-bc-claim:${costItemId}:${Date.now()}:${randomUUID().slice(0, 8)}`
      const entryId = randomUUID()
      const idemKey = netActualFen > 0n ? `${opKey}:act_offset:claim` : `${opKey}:est_offset:claim`
      await client.query(
        `INSERT INTO public.other_cost_entries (
           id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
         ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
        [entryId, costItemId, formatFenToMoney(deductionFen), occurredOn, entryNotes, actor.authUserId, idemKey],
      )

      const extAmtFen = item.external_shared_amount != null ? parseMoneyToFen(item.external_shared_amount) : 0n
      const nextGrossFen = nextEffectiveFen + (extAmtFen > 0n ? extAmtFen : 0n)
      await client.query(
        `UPDATE public.other_cost_items
         SET gross_amount = $2,
             updated_at = now()
         WHERE id = $1`,
        [costItemId, formatFenToMoney(nextGrossFen)],
      )

      if (allocationScope === 'order_allocated' && existingAllocs.length > 0) {
        const nextShareByAllocId = new Map<string, bigint>()
        if (targetAlloc) {
          for (const a of existingAllocs) {
            const prev = currentByAllocId.get(a.id) ?? 0n
            nextShareByAllocId.set(a.id, a.id === targetAlloc.id ? prev - deductionFen : prev)
          }
        } else {
          const weights = existingAllocs.map((a) => {
            const prev = currentByAllocId.get(a.id) ?? 0n
            return { key: a.id, weight: prev > 0n ? prev : 1n }
          })
          const allocated = allocateFenByWeights(nextEffectiveFen, weights)
          for (const a of existingAllocs) {
            nextShareByAllocId.set(a.id, allocated.get(a.id) ?? 0n)
          }
        }

        const computedRows: Array<{
          key: string
          dispatchBatchId: string | null
          fulfillmentLineId: string | null
          legacyExecutionId: string | null
          weightTon: string | null
          weightSource: BusinessCostWeightSource
          allocatedAmount: string
          allocatedFen: bigint
          isManualOverride: boolean
        }> = []
        for (const a of existingAllocs) {
          const nextFen = nextShareByAllocId.get(a.id) ?? 0n
          const nextAmt = formatFenToMoney(nextFen)
          await client.query(
            `UPDATE public.other_cost_order_allocations
             SET allocated_amount = $2, updated_at = now()
             WHERE id = $1`,
            [a.id, nextAmt],
          )
          computedRows.push({
            key: a.fulfillment_line_id ?? a.legacy_execution_id ?? a.id,
            dispatchBatchId: a.dispatch_batch_id,
            fulfillmentLineId: a.fulfillment_line_id,
            legacyExecutionId: a.legacy_execution_id,
            weightTon: a.weight_ton,
            weightSource: (a.weight_source || 'received_tonnage') as BusinessCostWeightSource,
            allocatedAmount: nextAmt,
            allocatedFen: nextFen,
            isManualOverride: Boolean(a.is_manual_override),
          })
        }

        const nextTargets = await buildLedgerTargets(
          client,
          computedRows,
          item.deal_id ? String(item.deal_id) : null,
        )
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toBusinessCostCurrency(item.currency),
          effectiveMonth: occurredOn.slice(0, 7),
          entryKind: 'reallocation',
          idempotencyKey: opKey,
          sourceEntryId: entryId,
          nextTargets,
        })
        const nextExecIds = await findExecutionIdsForBusinessCost(client, costItemId)
        const refreshResult = await refreshUnsealedSnapshotsForExecutions(client, [
          ...new Set([...prevExecIds, ...nextExecIds]),
        ])
        if (refreshResult.skippedLockedExecutionIds.length > 0) {
          throw new HttpError(
            409,
            '该物流费用关联的订单执行已在 Richer 锁账或完成结算，无法同步刷新毛利，已拦截运费扣减',
          )
        }
      }
    })

    return this.getBusinessExpense(actor, costItemId)
  }

  async deleteBusinessExpense(actor: PactaActor, costItemId: string): Promise<{ deleted: true; id: string }> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有业务费用删除权限')
    }

    await this.store.withTransaction(async (client) => {
      // Hard Constraint #1, #3 & #6: Acquire unified lock + row lock FIRST, then re-verify full-object scope under lock!
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: costItemId }])

      const item = (
        await client.query<QueryResultRow & { id: string; currency: string; allocation_scope?: string }>(
          `SELECT id, currency, allocation_scope FROM public.other_cost_items WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [costItemId],
        )
      ).rows[0]
      if (!item) throw new HttpError(404, '业务费用记录不存在或已删除')

      await assertActorCanAccessBusinessCostFully(client, actor, costItemId, '删除该业务费用')

      const today = new Date().toISOString().slice(0, 10)
      const lock = await inspectBusinessCostFinanceLock(client, costItemId, { occurredOn: today })
      if (lock.locked) {
        throw new HttpError(409, lock.reason ?? '该业务费用已锁定，禁止删除')
      }

      const execIds = await findExecutionIdsForBusinessCost(client, costItemId)
      await client.query(
        `UPDATE public.other_cost_items
         SET deleted_at = now(), deleted_reason = 'user_deleted', updated_at = now()
         WHERE id = $1`,
        [costItemId],
      )

      if (item.allocation_scope === 'order_allocated') {
        await recordBusinessCostAllocationLedgerDiffs(client, {
          costItemId,
          currency: toBusinessCostCurrency(item.currency),
          effectiveMonth: today.slice(0, 7),
          entryKind: 'void_reversal',
          idempotencyKey: `pacta-bc-del:${costItemId}:${Date.now()}`,
          nextTargets: [],
        })
        await refreshUnsealedSnapshotsForExecutions(client, execIds)
      }
    })

    return { deleted: true, id: costItemId }
  }
}
