import { randomUUID } from 'node:crypto'
import type { Pool, QueryResultRow } from 'pg'
import {
  acquireCanonicalSourceAndBatchLocks,
  formatFenToMoney,
  inspectBusinessCostClosedPeriod,
  inspectBusinessCostFinanceLock,
  isExecutionMonthLocked,
  listContractFulfillmentSummaries,
  parseMoneyToFen,
  summarizeBusinessCostEntries,
} from '@trada/core-db/pacta-fulfillment'
import {
  folioEntityName,
  folioGroupName,
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
  type Queryable,
} from '@trada/core-db/folio-read'
import {
  ensureContractAmountItemCarrierClaimSchema,
  listPriceFreeFolioContracts,
} from '@trada/core-db/folio-master'
import type { PactaActor } from './auth.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import {
  assertActorCanAccessBusinessCostFully,
  PactaUnifiedCostService,
  resolveOwnEntityId,
  resolvePayeePartyId,
  type PactaApplyClaimDeductionInput,
  type PactaBusinessExpenseView,
  type PactaCreateBusinessExpenseInput,
  type PactaReconcileBusinessExpenseInput,
  type PactaUpdateBusinessExpenseInput,
} from './pactaUnifiedCosts.js'
import { hasPactaPermission } from './permissions.js'

export interface PactaGroupedContractFulfillment {
  agreedQuantity: number | null
  agreedUnit: string | null
  isFrameworkUnlimited: boolean
  orderedPendingPickupBoxQty: number
  pickedUpInTransitBoxQty: number
  actualPickedUpBoxQty: number
  receivedBoxQty: number
  remainingAvailableQty: number | null
}

export interface PactaGroupedContract {
  legalContractId: string
  folioContractId: string | null
  folioCode: string | null
  contractNumber: string
  title: string
  direction: 'purchase' | 'sale' | 'other'
  folioContractKind: string | null
  documentNature: string | null
  status: string
  partyName: string | null
  ownEntityName: string | null
  dealId: string | null
  createdAt?: string
  fulfillment: PactaGroupedContractFulfillment | null
}

export interface PactaDealSummary {
  id: string
  code: string
  name: string
  tradeType: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  ownerAuthUserId: string
  ownerDisplayName: string
  status: 'draft' | 'active' | 'closed'
  createdAt: string
  updatedAt: string
  purchaseCount: number
  saleCount: number
  otherCount: number
  otherCostCount: number
  canDelete: boolean
  contracts: PactaGroupedContract[]
}

export interface PactaDealsPayload {
  deals: PactaDealSummary[]
  ungroupedContracts: PactaGroupedContract[]
  owners: Array<{ authUserId: string; displayName: string }>
  tradeTypes: string[]
}

export interface PactaVehicleFreightItem {
  vehicleGroupId: string
  vehicleGroupCode: string
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  batchIds: string[]
  batchCodes: string[]
  lineCount: number
  businessDispatchedTonnage: string
  businessReceivedTonnage: string
  hasAllReceivedTonnage: boolean
  externalSharedTonnage: string
  externalTonnageNote: string | null
  existingFreightOrder: {
    id: string
    carrierPartyId: string
    carrierName: string
    reference: string
    amount: string
    grossVehicleAmount: string | null
    externalSharedTonnage: string | null
    externalSharedAmount: string | null
    externalTonnageNote: string | null
    currency: string
    borneBy: 'company' | 'supplier' | 'customer'
    allocationBasis: 'quantity' | 'received_tonnage' | 'dispatched_tonnage'
    expectedPaymentDate: string | null
    createdAt: string
  } | null
}

export interface PactaOtherCostItemView {
  id: string
  dealId: string | null
  dealName: string | null
  contractId: string | null
  contractNumber: string | null
  costType: string
  label: string
  currency: string
  periodStart: string | null
  periodEnd: string | null
  expectedPaymentDate: string | null
  notes: string
  estimatedAmount: string | null
  actualAmount: string | null
  offsetAmount: string | null
  effectiveAmount: string | null
  scopedAllocatedTotal?: string | null
  orderAllocations?: PactaBusinessExpenseView['orderAllocations']
  isScopeTruncated?: boolean
  status: 'estimated' | 'actual' | 'reconciled'
  createdAt: string
  updatedAt: string
}

export interface PactaVarianceLinkedFreightExpense {
  costItemId: string
  code: string | null
  label: string
  payeePartyId: string | null
  payeePartyName: string | null
  ownEntityId: string | null
  currency: string
  effectiveAmount: string
  canEdit: boolean
}

export interface PactaVarianceCandidateView {
  fulfillmentLineId: string
  executionId: string | null
  dispatchBatchId: string
  batchCode: string
  vehicleGroupCode: string | null
  productName: string
  packageUnit: string
  pickupBoxQty: number
  receivedBoxQty: number
  varianceBoxQty: number
  varianceReason: string | null
  receiptStatus?: string
  returnDisposition?: string | null
  actualReceivedDate: string | null
  purchaseContractId: string | null
  purchaseContractNumber: string | null
  saleContractId: string | null
  saleContractNumber: string | null
  dealId?: string | null
  ownEntityId?: string | null
  suggestedCarrierPartyId?: string | null
  suggestedCarrierName?: string | null
  linkedFreightExpenses?: PactaVarianceLinkedFreightExpense[]
  resolvedAmountItemId: string | null
}

export interface PactaContractAmountItemView {
  id: string
  claimTargetKind: 'contract' | 'carrier'
  contractId: string | null
  contractNumber: string | null
  partyId: string | null
  partyName: string | null
  ownEntityId: string | null
  ownEntityName: string | null
  dealId: string | null
  dealName: string | null
  executionId: string | null
  fulfillmentLineId: string | null
  amountType: string
  financialEffect: string
  amount: string
  currency: string
  occurredOn: string
  expectedPaymentDate: string | null
  status: string
  reason: string
  notes: string
  evidenceDocumentId: string | null
  createdAt: string
}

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
// Aligned 1:1 with PostgreSQL `chk_contract_amount_items_type` constraint.
const VALID_AMOUNT_TYPES = new Set([
  'compensation',
  'penalty',
  'price_difference',
  'discount_refund',
  'termination_compensation',
  'rescission_compensation',
  'other',
])
const VALID_AMOUNT_EFFECTS = new Set([
  'increase_receivable',
  'decrease_receivable',
  'increase_payable',
  'decrease_payable',
])
const VALID_AMOUNT_STATUSES = new Set(['expected', 'confirmed', 'received', 'paid'])

const PINYIN_BOUNDARIES = [
  ['A', '阿'], ['B', '八'], ['C', '嚓'], ['D', '搭'], ['E', '蛾'], ['F', '发'], ['G', '噶'],
  ['H', '哈'], ['J', '击'], ['K', '喀'], ['L', '垃'], ['M', '妈'], ['N', '拿'], ['O', '哦'],
  ['P', '啪'], ['Q', '期'], ['R', '然'], ['S', '撒'], ['T', '塌'], ['W', '挖'], ['X', '昔'],
  ['Y', '压'], ['Z', '匝'],
] as const
const pinyinCollator = new Intl.Collator('zh-CN-u-co-pinyin')

function customerInitials(name: string): string {
  const initials = [...name.trim()]
    .flatMap((character) => {
      if (/[A-Za-z0-9]/.test(character)) return [character.toUpperCase()]
      if (!/[\u3400-\u9fff]/.test(character)) return []
      let initial = 'Z'
      for (const [letter, boundary] of PINYIN_BOUNDARIES) {
        if (pinyinCollator.compare(character, boundary) < 0) break
        initial = letter
      }
      return [initial]
    })
    .join('')
  return (initials || 'KH').slice(0, 12)
}

function dealCodePrefix(date: Date, label: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${value.year}${value.month}${value.day}-${customerInitials(label)}`
}

function nextDealCode(prefix: string, existingCodes: Iterable<string>): string {
  let sequence = 0
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`)
  for (const code of existingCodes) {
    const match = pattern.exec(code)
    if (match) sequence = Math.max(sequence, Number(match[1]))
  }
  return `${prefix}-${String(sequence + 1).padStart(3, '0')}`
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

function toNum(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

function round2(value: number): string {
  return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2)
}

function round3(value: number): string {
  return (Math.round((value + Number.EPSILON) * 1000) / 1000).toFixed(3)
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

function requirePositiveDecimal(value: unknown, fieldLabel: string): number {
  const num = Number(String(value ?? '').trim())
  if (!Number.isFinite(num) || num <= 0) {
    throw new HttpError(400, `${fieldLabel}必须是大于 0 的数字`)
  }
  return num
}

async function tableExists(pool: Pool, tableName: string): Promise<boolean> {
  return pool
    .query(`SELECT 1 FROM ${tableName} LIMIT 0`)
    .then(() => true)
    .catch(() => false)
}

async function upsertFolioSourceBinding(
  client: Queryable,
  sourceTable: 'customer_groups' | 'parties',
  sourceId: string,
  folioRecordId: string,
): Promise<void> {
  const existing = (
    await client.query<{ id: string }>(
      `SELECT id FROM folio_source_bindings
       WHERE source_table = $1 AND (folio_record_id = $2 OR source_id = $3)
       LIMIT 1`,
      [sourceTable, folioRecordId, sourceId],
    )
  ).rows[0]
  if (existing) return
  await client.query(
    `INSERT INTO folio_source_bindings
       (id, source_table, source_id, folio_record_id, field_bindings, record_versions, status)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb, 'active')
     ON CONFLICT DO NOTHING`,
    [randomUUID(), sourceTable, sourceId, folioRecordId],
  )
}

function toFolioCustomerGroupId(
  groupId: string | null | undefined,
  richerToFolioMap: Map<string, string>,
): string | null {
  const raw = groupId?.trim()
  if (!raw) return null
  return richerToFolioMap.get(raw) ?? raw
}

async function resolveRicherCustomerGroupId(
  client: Queryable,
  groupId: string | null | undefined,
  hasBindingsTable: boolean,
): Promise<string | null> {
  const raw = groupId?.trim()
  if (!raw) return null
  const existing = (await client.query<{ id: string }>('SELECT id FROM customer_groups WHERE id = $1', [raw])).rows[0]
  if (existing) return existing.id

  if (hasBindingsTable) {
    const mapped = (
      await client.query<{ source_id: string }>(
        `SELECT source_id FROM folio_source_bindings
         WHERE source_table = 'customer_groups' AND folio_record_id = $1
         LIMIT 1`,
        [raw],
      )
    ).rows[0]
    if (mapped) {
      const check = (
        await client.query<{ id: string }>('SELECT id FROM customer_groups WHERE id = $1', [mapped.source_id])
      ).rows[0]
      if (check) return check.id
    }
  }

  const folioRec = (
    await client.query<{ id: string; code: string | null; fields: Record<string, unknown> | null }>(
      `SELECT id, code, fields FROM folio.records WHERE id = $1 AND kind = 'groups'`,
      [raw],
    )
  ).rows[0]
  if (!folioRec) throw new HttpError(400, '所选客户集团不存在')

  const name = folioGroupName(folioRec.fields ?? {}) || folioRec.code || folioRec.id
  const byName = (await client.query<{ id: string }>('SELECT id FROM customer_groups WHERE name = $1', [name])).rows[0]
  const localId = byName?.id ?? folioRec.id
  if (!byName) {
    await client.query(
      `INSERT INTO customer_groups (id, name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING`,
      [localId, name],
    )
  }
  if (hasBindingsTable) {
    await upsertFolioSourceBinding(client, 'customer_groups', localId, folioRec.id)
  }
  return localId
}

async function resolveRicherCarrierPartyId(
  client: Queryable,
  partyOrEntityId: string,
  hasBindingsTable: boolean,
): Promise<{ partyId: string; name: string }> {
  const raw = partyOrEntityId.trim()
  if (!raw) throw new HttpError(400, '请选择承运商')

  const existing = (await client.query<{ id: string; name: string }>('SELECT id, name FROM parties WHERE id = $1', [raw])).rows[0]
  if (existing) {
    await client.query(
      `INSERT INTO party_roles (id, party_id, role) VALUES ($1, $2, 'carrier') ON CONFLICT (party_id, role) DO NOTHING`,
      [randomUUID(), existing.id],
    )
    return { partyId: existing.id, name: existing.name }
  }

  if (hasBindingsTable) {
    const mapped = (
      await client.query<{ source_id: string }>(
        `SELECT source_id FROM folio_source_bindings
         WHERE source_table = 'parties' AND folio_record_id = $1
         LIMIT 1`,
        [raw],
      )
    ).rows[0]
    if (mapped) {
      const check = (
        await client.query<{ id: string; name: string }>('SELECT id, name FROM parties WHERE id = $1', [mapped.source_id])
      ).rows[0]
      if (check) {
        await client.query(
          `INSERT INTO party_roles (id, party_id, role) VALUES ($1, $2, 'carrier') ON CONFLICT (party_id, role) DO NOTHING`,
          [randomUUID(), check.id],
        )
        return { partyId: check.id, name: check.name }
      }
    }
  }

  const folioRec = (
    await client.query<{ id: string; code: string | null; fields: Record<string, unknown> | null }>(
      `SELECT id, code, fields FROM folio.records WHERE id = $1 AND kind = 'entities'`,
      [raw],
    )
  ).rows[0]
  if (!folioRec) throw new HttpError(400, '所选承运商不存在')

  const name = folioEntityName(folioRec.fields ?? {}) || folioRec.code || folioRec.id
  const byName = (await client.query<{ id: string; name: string }>('SELECT id, name FROM parties WHERE name = $1', [name])).rows[0]
  const partyId = byName?.id ?? folioRec.id
  if (!byName) {
    await client.query(
      `INSERT INTO parties (id, name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING`,
      [partyId, name],
    )
  }
  await client.query(
    `INSERT INTO party_roles (id, party_id, role) VALUES ($1, $2, 'carrier') ON CONFLICT (party_id, role) DO NOTHING`,
    [randomUUID(), partyId],
  )
  if (hasBindingsTable) {
    await upsertFolioSourceBinding(client, 'parties', partyId, folioRec.id)
  }
  return { partyId, name }
}

async function ensureRicherLegalContractRow(
  client: Queryable,
  contractIdOrFolioId: string,
  actorAuthUserId: string,
): Promise<{ id: string; folioContractId: string | null; status: string; dealId: string | null; contractNumber: string }> {
  const existing = (
    await client.query<
      QueryResultRow & {
        id: string
        folio_contract_id: string | null
        status: string
        deal_id: string | null
        contract_number: string
      }
    >(
      `SELECT id, folio_contract_id, status, deal_id, contract_number
       FROM legal_contracts
       WHERE id = $1 OR folio_contract_id = $1
       LIMIT 1`,
      [contractIdOrFolioId],
    )
  ).rows[0]
  if (existing) {
    return {
      id: existing.id,
      folioContractId: existing.folio_contract_id,
      status: existing.status,
      dealId: existing.deal_id,
      contractNumber: existing.contract_number,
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
      }
    >(
      `SELECT id, code, title, contract_kind, document_nature,
              signed_date, effective_date, expiry_date, currency, status
       FROM folio.contracts
       WHERE id = $1 AND status <> 'deleted'`,
      [contractIdOrFolioId],
    )
  ).rows[0]
  if (!fc) throw new HttpError(404, '合同不存在')

  const id = randomUUID()
  const direction = fc.contract_kind === 'purchase' ? 'purchase' : fc.contract_kind === 'sale' ? 'sale' : 'other'
  const structure = fc.document_nature === 'framework' ? 'framework' : 'complete'
  const contractNumber = fc.title?.trim() || fc.code
  const status = fc.status === 'archived' ? 'archived' : 'effective'

  await client.query(
    `INSERT INTO legal_contracts (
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
    id,
    folioContractId: fc.id,
    status,
    dealId: null,
    contractNumber,
  }
}

export class PactaBusinessStore {
  private readonly unifiedCosts: PactaUnifiedCostService

  constructor(private readonly store: PactaStore) {
    this.unifiedCosts = new PactaUnifiedCostService(store)
  }

  async listBusinessExpensesWorkspace(actor: PactaActor): Promise<{ items: PactaBusinessExpenseView[] }> {
    return this.unifiedCosts.listBusinessExpensesWorkspace(actor)
  }

  async getBusinessExpense(actor: PactaActor, costItemId: string): Promise<PactaBusinessExpenseView> {
    return this.unifiedCosts.getBusinessExpense(actor, costItemId)
  }

  async createBusinessExpense(
    actor: PactaActor,
    input: PactaCreateBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    return this.unifiedCosts.createBusinessExpense(actor, input)
  }

  async updateBusinessExpense(
    actor: PactaActor,
    costItemId: string,
    input: PactaUpdateBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    return this.unifiedCosts.updateBusinessExpense(actor, costItemId, input)
  }

  async reconcileBusinessExpense(
    actor: PactaActor,
    costItemId: string,
    input: PactaReconcileBusinessExpenseInput,
  ): Promise<PactaBusinessExpenseView> {
    return this.unifiedCosts.reconcileBusinessExpense(actor, costItemId, input)
  }

  async applyBusinessExpenseClaimDeduction(
    actor: PactaActor,
    costItemId: string,
    input: PactaApplyClaimDeductionInput,
  ): Promise<PactaBusinessExpenseView> {
    return this.unifiedCosts.applyDamageClaimDeduction(actor, costItemId, input)
  }

  async deleteBusinessExpense(actor: PactaActor, costItemId: string): Promise<{ deleted: true; id: string }> {
    return this.unifiedCosts.deleteBusinessExpense(actor, costItemId)
  }

  private get pool(): Pool {
    return this.store.pool
  }

  private async ensureSharedTablesPresent(): Promise<boolean> {
    return tableExists(this.pool, 'trade_deals')
  }

  private async loadCustomerGroupFolioIdMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    if (!(await tableExists(this.pool, 'folio_source_bindings'))) return map
    const res = await this.pool.query<{ source_id: string; folio_record_id: string }>(
      `SELECT source_id, folio_record_id FROM folio_source_bindings WHERE source_table = 'customer_groups'`,
    )
    for (const row of res.rows) {
      map.set(row.source_id, row.folio_record_id)
    }
    return map
  }

  private async loadPartySourceIdByFolioIdMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    if (!(await tableExists(this.pool, 'folio_source_bindings'))) return map
    const res = await this.pool.query<{ source_id: string; folio_record_id: string }>(
      `SELECT source_id, folio_record_id FROM folio_source_bindings WHERE source_table = 'parties'`,
    )
    for (const row of res.rows) {
      map.set(row.folio_record_id, row.source_id)
    }
    return map
  }

  // ---------------------------------------------------------------------------
  // 1. Contract Grouping (合同归组) — STRICTLY ZERO margin / cash fields!
  // ---------------------------------------------------------------------------
  async listDealsWorkspace(actor: PactaActor): Promise<PactaDealsPayload> {
    if (!(await this.ensureSharedTablesPresent())) {
      return { deals: [], ungroupedContracts: [], owners: [], tradeTypes: ['内贸', '进口', '出口', '转口'] }
    }

    const [
      dealsRes,
      contractsRes,
      folioContractsRes,
      otherCostCountsRes,
      ownersRes,
      fulfillmentSummaries,
      priceFreeContracts,
      catalog,
      richerToFolioGroupMap,
    ] = await Promise.all([
      this.pool.query<
        QueryResultRow & {
          id: string
          code: string
          name: string | null
          trade_type: string | null
          customer_group_id: string | null
          customer_group_name: string | null
          owner_auth_user_id: string
          status: 'draft' | 'active' | 'closed'
          created_at: Date | string
          updated_at: Date | string
        }
      >(
        `SELECT td.id, td.code, td.name, td.trade_type, td.customer_group_id,
                cg.name AS customer_group_name, td.owner_auth_user_id, td.status,
                td.created_at, td.updated_at
         FROM trade_deals td
         LEFT JOIN customer_groups cg ON cg.id = td.customer_group_id
         ORDER BY td.created_at DESC, td.code DESC`,
      ),
      this.pool.query<
        QueryResultRow & {
          id: string
          deal_id: string | null
          direction: 'purchase' | 'sale' | 'other'
          folio_contract_kind: string | null
          document_nature: string | null
          contract_number: string
          title: string | null
          status: string
          folio_contract_id: string | null
          folio_code: string | null
          party_name: string | null
          own_entity_name: string | null
          party_customer_group_id: string | null
          created_at: Date | string | null
        }
      >(
        `SELECT lc.id, lc.deal_id, lc.direction, lc.folio_contract_kind, lc.document_nature,
                lc.contract_number, lc.title, lc.status, lc.folio_contract_id, lc.folio_code,
                p.name AS party_name, oe.name AS own_entity_name,
                p.customer_group_id AS party_customer_group_id,
                lc.created_at
         FROM legal_contracts lc
         LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
         LEFT JOIN parties p ON p.id = lc.party_id
         LEFT JOIN own_entities oe ON oe.id = lc.own_entity_id
         WHERE COALESCE(fc.status, 'active') <> 'deleted'
         ORDER BY lc.created_at DESC`,
      ),
      this.pool
        .query<
          QueryResultRow & {
            id: string
            code: string
            title: string
            contract_kind: string
            document_nature: string
            status: string
            customer_group_id: string | null
            created_at: Date | string | null
          }
        >(
          `SELECT id, code, title, contract_kind, document_nature, status, customer_group_id, created_at
           FROM folio.contracts
           WHERE status <> 'deleted'
           ORDER BY created_at DESC`,
        )
        .catch(() => ({ rows: [] })),
      this.pool
        .query<QueryResultRow & { deal_id: string; cnt: string }>(
          `SELECT deal_id, count(*)::text AS cnt FROM other_cost_items WHERE deal_id IS NOT NULL GROUP BY deal_id`,
        )
        .catch(() => ({ rows: [] })),
      this.pool
        .query<QueryResultRow & { auth_user_id: string; display_name: string }>(
          `SELECT auth_user_id, display_name FROM pacta.user_profiles
           UNION
           SELECT auth_user_id, display_name FROM richer_profiles`,
        )
        .catch(() => ({ rows: [] })),
      listContractFulfillmentSummaries(this.pool, { status: 'active' }).catch(() => []),
      listPriceFreeFolioContracts(this.pool, { status: 'active' }).catch(() => []),
      this.store.loadCatalog(actor),
      this.loadCustomerGroupFolioIdMap(),
    ])

    const ownerMap = new Map<string, string>()
    for (const row of ownersRes.rows) {
      if (row.auth_user_id && row.display_name?.trim()) {
        ownerMap.set(row.auth_user_id, row.display_name.trim())
      }
    }
    if (!ownerMap.has(actor.authUserId)) {
      ownerMap.set(actor.authUserId, actor.displayName || actor.username)
    }

    const fulfillmentByFolioId = new Map<string, PactaGroupedContractFulfillment>()
    for (const summary of fulfillmentSummaries) {
      const products = summary.productProgress
      const isFrameworkUnlimited =
        products.length > 0 ? products.every((p) => p.isFrameworkUnlimited) : summary.documentNature === 'framework'
      const units = new Set(products.map((p) => p.agreedUnit).filter((u): u is string => Boolean(u)))
      const agreedQuantity =
        !isFrameworkUnlimited && products.some((p) => p.agreedQuantity != null)
          ? Number(products.reduce((acc, p) => acc + (p.agreedQuantity ?? 0), 0).toFixed(3))
          : null
      const remParts = products.filter((p) => p.remainingAvailableQty != null)
      const remainingAvailableQty =
        !isFrameworkUnlimited && remParts.length > 0
          ? Number(remParts.reduce((acc, p) => acc + (p.remainingAvailableQty ?? 0), 0).toFixed(3))
          : null
      fulfillmentByFolioId.set(summary.contractId, {
        agreedQuantity,
        agreedUnit: units.size === 1 ? [...units][0]! : null,
        isFrameworkUnlimited,
        orderedPendingPickupBoxQty: products.reduce((acc, p) => acc + p.orderedPendingPickupBoxQty, 0),
        pickedUpInTransitBoxQty: products.reduce((acc, p) => acc + p.pickedUpInTransitBoxQty, 0),
        actualPickedUpBoxQty: products.reduce((acc, p) => acc + p.actualPickedUpBoxQty, 0),
        receivedBoxQty: products.reduce((acc, p) => acc + p.receivedBoxQty, 0),
        remainingAvailableQty,
      })
    }

    const entityNameById = new Map(catalog.entities.map((e) => [e.id, e.shortName || e.name]))
    const priceFreeById = new Map(priceFreeContracts.map((c) => [c.id, c]))
    const resolveFolioEntityLabel = (ids: string[] | undefined): string | null => {
      if (!ids?.length) return null
      const names = [...new Set(ids.map((id) => entityNameById.get(id)?.trim()).filter((n): n is string => Boolean(n)))]
      return names.length ? names.join('、') : null
    }

    const otherCostCountByDeal = new Map(otherCostCountsRes.rows.map((r) => [r.deal_id, Number(r.cnt) || 0]))
    const folioIdByLegalId = new Map<string, string>()
    const knownFolioIds = new Set<string>()
    const contractsByDeal = new Map<string, PactaGroupedContract[]>()
    const ungroupedContracts: PactaGroupedContract[] = []

    for (const row of contractsRes.rows) {
      if (row.folio_contract_id) {
        knownFolioIds.add(row.folio_contract_id)
        folioIdByLegalId.set(row.id, row.folio_contract_id)
      }
      const folioMeta = row.folio_contract_id ? priceFreeById.get(row.folio_contract_id) : undefined
      const item: PactaGroupedContract = {
        legalContractId: row.id,
        folioContractId: row.folio_contract_id,
        folioCode: row.folio_code,
        contractNumber: row.contract_number,
        title: row.title?.trim() || row.contract_number,
        direction: row.direction,
        folioContractKind: row.folio_contract_kind,
        documentNature: row.document_nature,
        status: row.status,
        partyName: row.party_name || resolveFolioEntityLabel(folioMeta?.counterpartyEntityIds),
        ownEntityName: row.own_entity_name || resolveFolioEntityLabel(folioMeta?.ownEntityIds),
        dealId: row.deal_id,
        createdAt: row.created_at ? toIso(row.created_at) : undefined,
        fulfillment: row.folio_contract_id ? (fulfillmentByFolioId.get(row.folio_contract_id) ?? null) : null,
      }
      if (row.deal_id) {
        const list = contractsByDeal.get(row.deal_id) ?? []
        list.push(item)
        contractsByDeal.set(row.deal_id, list)
      } else if (row.status !== 'archived' && row.status !== 'terminated') {
        ungroupedContracts.push(item)
      }
    }

    // Also include freshly created Folio contracts that haven't synced into legal_contracts yet
    for (const fc of folioContractsRes.rows) {
      if (knownFolioIds.has(fc.id)) continue
      if (fc.status === 'archived') continue
      if (!this.store.canActorAccessCustomerGroup(actor, fc.customer_group_id)) continue
      const direction: 'purchase' | 'sale' | 'other' =
        fc.contract_kind === 'purchase' ? 'purchase' : fc.contract_kind === 'sale' ? 'sale' : 'other'
      const folioMeta = priceFreeById.get(fc.id)
      ungroupedContracts.push({
        legalContractId: fc.id,
        folioContractId: fc.id,
        folioCode: fc.code,
        contractNumber: fc.title?.trim() || fc.code,
        title: fc.title?.trim() || fc.code,
        direction,
        folioContractKind: fc.contract_kind,
        documentNature: fc.document_nature,
        status: 'effective',
        partyName: resolveFolioEntityLabel(folioMeta?.counterpartyEntityIds),
        ownEntityName: resolveFolioEntityLabel(folioMeta?.ownEntityIds),
        dealId: null,
        createdAt: fc.created_at ? toIso(fc.created_at) : undefined,
        fulfillment: fulfillmentByFolioId.get(fc.id) ?? null,
      })
    }

    const groupNameById = new Map(catalog.groups.map((g) => [g.id, g.name]))
    const tradeTypeSet = new Set<string>(['内贸', '进口', '出口', '转口'])
    const deals: PactaDealSummary[] = []

    for (const row of dealsRes.rows) {
      const folioGroupId = toFolioCustomerGroupId(row.customer_group_id, richerToFolioGroupMap)
      if (!this.store.canActorAccessCustomerGroup(actor, folioGroupId)) continue
      if (row.trade_type?.trim()) tradeTypeSet.add(row.trade_type.trim())
      const dealContracts = contractsByDeal.get(row.id) ?? []
      const otherCostCount = otherCostCountByDeal.get(row.id) ?? 0
      const purchaseCount = dealContracts.filter((c) => c.direction === 'purchase').length
      const saleCount = dealContracts.filter((c) => c.direction === 'sale').length
      const otherCount = dealContracts.length - purchaseCount - saleCount
      deals.push({
        id: row.id,
        code: row.code,
        name: row.name?.trim() || row.code,
        tradeType: row.trade_type?.trim() || null,
        customerGroupId: folioGroupId,
        customerGroupName:
          row.customer_group_name ?? (folioGroupId ? (groupNameById.get(folioGroupId) ?? null) : null),
        ownerAuthUserId: row.owner_auth_user_id,
        ownerDisplayName: ownerMap.get(row.owner_auth_user_id) ?? row.owner_auth_user_id,
        status: row.status,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
        purchaseCount,
        saleCount,
        otherCount,
        otherCostCount,
        canDelete: row.status === 'active' && dealContracts.length === 0 && otherCostCount === 0,
        contracts: dealContracts,
      })
    }

    return {
      deals,
      ungroupedContracts,
      owners: [...ownerMap.entries()].map(([authUserId, displayName]) => ({ authUserId, displayName })),
      tradeTypes: [...tradeTypeSet],
    }
  }

  async createDeal(
    actor: PactaActor,
    input: {
      name: string
      tradeType?: string | null
      customerGroupId?: string | null
      ownerAuthUserId?: string | null
      initialContractIds?: string[]
    },
  ): Promise<PactaDealSummary> {
    if (!(await this.ensureSharedTablesPresent())) {
      throw new HttpError(503, '合同归组核心数据表尚未初始化')
    }
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 160) throw new HttpError(400, '请填写有效的归组名称（1~160字）')
    const tradeType = typeof input.tradeType === 'string' && input.tradeType.trim() ? input.tradeType.trim().slice(0, 40) : null
    const [hasBindingsTable, richerToFolioGroupMap] = await Promise.all([
      tableExists(this.pool, 'folio_source_bindings'),
      this.loadCustomerGroupFolioIdMap(),
    ])
    const normalizedInputGroupId = toFolioCustomerGroupId(input.customerGroupId, richerToFolioGroupMap)
    if (normalizedInputGroupId && !this.store.canActorAccessCustomerGroup(actor, normalizedInputGroupId)) {
      throw new HttpError(403, '无权为该客户集团创建合同归组')
    }
    const ownerAuthUserId =
      (actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.contracts.assign_owner')) && input.ownerAuthUserId?.trim()
        ? input.ownerAuthUserId.trim()
        : actor.authUserId

    const dealId = randomUUID()
    await this.store.withTransaction(async (client) => {
      const resolvedGroupId = await resolveRicherCustomerGroupId(client, input.customerGroupId, hasBindingsTable)
      const groupName = resolvedGroupId
        ? ((await client.query<{ name: string }>('SELECT name FROM customer_groups WHERE id = $1', [resolvedGroupId])).rows[0]?.name ?? name)
        : name
      const prefix = dealCodePrefix(new Date(), groupName)
      const existingCodes = (
        await client.query<{ code: string }>('SELECT code FROM trade_deals WHERE code LIKE $1', [`${prefix}-%`])
      ).rows.map((r) => r.code)
      const code = nextDealCode(prefix, existingCodes)

      await client.query(
        `INSERT INTO trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
        [dealId, code, name, tradeType, resolvedGroupId, ownerAuthUserId],
      )

      const initialIds = Array.isArray(input.initialContractIds)
        ? [...new Set(input.initialContractIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
        : []
      for (const cid of initialIds) {
        const lc = await ensureRicherLegalContractRow(client, cid, actor.authUserId)
        if (lc.status !== 'archived' && lc.status !== 'terminated') {
          await client.query('UPDATE legal_contracts SET deal_id = $1, updated_at = now() WHERE id = $2', [dealId, lc.id])
        }
      }
    })

    const workspace = await this.listDealsWorkspace(actor)
    const created = workspace.deals.find((d) => d.id === dealId)
    if (!created) throw new HttpError(500, '创建合同归组后读取失败')
    return created
  }

  async updateDeal(
    actor: PactaActor,
    dealId: string,
    input: { name?: string; tradeType?: string | null; customerGroupId?: string | null; ownerAuthUserId?: string | null },
  ): Promise<PactaDealSummary> {
    if (!(await this.ensureSharedTablesPresent())) {
      throw new HttpError(503, '合同归组核心数据表尚未初始化')
    }
    const [hasBindingsTable, richerToFolioGroupMap] = await Promise.all([
      tableExists(this.pool, 'folio_source_bindings'),
      this.loadCustomerGroupFolioIdMap(),
    ])
    await this.store.withTransaction(async (client) => {
      const existing = (
        await client.query<{ id: string; status: string; customer_group_id: string | null }>(
          'SELECT id, status, customer_group_id FROM trade_deals WHERE id = $1',
          [dealId],
        )
      ).rows[0]
      if (!existing) throw new HttpError(404, '合同归组不存在')
      if (!this.store.canActorAccessCustomerGroup(actor, toFolioCustomerGroupId(existing.customer_group_id, richerToFolioGroupMap))) {
        throw new HttpError(403, '无权编辑该客户集团的合同归组')
      }
      if (existing.status !== 'active') throw new HttpError(409, '已归档的合同归组不可编辑')

      const sets: string[] = ['updated_at = now()']
      const params: unknown[] = [dealId]
      if (input.name !== undefined) {
        const nextName = input.name.trim()
        if (!nextName || nextName.length > 160) throw new HttpError(400, '归组名称无效')
        params.push(nextName)
        sets.push(`name = $${params.length}`)
      }
      if (input.tradeType !== undefined) {
        params.push(input.tradeType?.trim() || null)
        sets.push(`trade_type = $${params.length}`)
      }
      if (input.customerGroupId !== undefined) {
        const normalizedTargetGroupId = toFolioCustomerGroupId(input.customerGroupId, richerToFolioGroupMap)
        if (normalizedTargetGroupId && !this.store.canActorAccessCustomerGroup(actor, normalizedTargetGroupId)) {
          throw new HttpError(403, '无权切换至该客户集团')
        }
        const resolved = await resolveRicherCustomerGroupId(client, input.customerGroupId, hasBindingsTable)
        params.push(resolved)
        sets.push(`customer_group_id = $${params.length}`)
      }
      if (input.ownerAuthUserId !== undefined && (actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.contracts.assign_owner')) && input.ownerAuthUserId?.trim()) {
        params.push(input.ownerAuthUserId.trim())
        sets.push(`owner_auth_user_id = $${params.length}`)
      }
      await client.query(`UPDATE trade_deals SET ${sets.join(', ')} WHERE id = $1`, params)
    })

    const workspace = await this.listDealsWorkspace(actor)
    const updated = workspace.deals.find((d) => d.id === dealId)
    if (!updated) throw new HttpError(404, '合同归组不存在')
    return updated
  }

  async archiveDeal(actor: PactaActor, dealId: string): Promise<PactaDealSummary> {
    if (!(await this.ensureSharedTablesPresent())) {
      throw new HttpError(503, '合同归组核心数据表尚未初始化')
    }
    const richerToFolioGroupMap = await this.loadCustomerGroupFolioIdMap()
    await this.store.withTransaction(async (client) => {
      const existing = (
        await client.query<{ id: string; status: string; customer_group_id: string | null }>(
          'SELECT id, status, customer_group_id FROM trade_deals WHERE id = $1',
          [dealId],
        )
      ).rows[0]
      if (!existing) throw new HttpError(404, '合同归组不存在')
      if (!this.store.canActorAccessCustomerGroup(actor, toFolioCustomerGroupId(existing.customer_group_id, richerToFolioGroupMap))) {
        throw new HttpError(403, '无权归档该合同归组')
      }
      if (existing.status === 'closed') return
      await client.query(`UPDATE trade_deals SET status = 'closed', updated_at = now() WHERE id = $1`, [dealId])
    })

    const workspace = await this.listDealsWorkspace(actor)
    const updated = workspace.deals.find((d) => d.id === dealId)
    if (!updated) throw new HttpError(404, '合同归组不存在')
    return updated
  }

  async deleteEmptyDeal(actor: PactaActor, dealId: string): Promise<void> {
    if (!(await this.ensureSharedTablesPresent())) {
      throw new HttpError(503, '合同归组核心数据表尚未初始化')
    }
    const [richerToFolioGroupMap, hasOtherCosts, hasExecutions, hasSettlementPeriods] = await Promise.all([
      this.loadCustomerGroupFolioIdMap(),
      tableExists(this.pool, 'other_cost_items'),
      tableExists(this.pool, 'executions'),
      tableExists(this.pool, 'settlement_periods'),
    ])
    await this.store.withTransaction(async (client) => {
      const existing = (
        await client.query<{ id: string; status: string; customer_group_id: string | null }>(
          'SELECT id, status, customer_group_id FROM trade_deals WHERE id = $1',
          [dealId],
        )
      ).rows[0]
      if (!existing) throw new HttpError(404, '合同归组不存在')
      if (!this.store.canActorAccessCustomerGroup(actor, toFolioCustomerGroupId(existing.customer_group_id, richerToFolioGroupMap))) {
        throw new HttpError(403, '无权删除该合同归组')
      }
      if (existing.status !== 'active') throw new HttpError(409, '已归档的合同归组不可删除')

      const refChecks: Array<Promise<{ rowCount: number | null }>> = [
        client.query('SELECT 1 FROM legal_contracts WHERE deal_id = $1 LIMIT 1', [dealId]),
      ]
      if (hasOtherCosts) refChecks.push(client.query('SELECT 1 FROM other_cost_items WHERE deal_id = $1 LIMIT 1', [dealId]))
      if (hasExecutions) refChecks.push(client.query('SELECT 1 FROM executions WHERE deal_id = $1 LIMIT 1', [dealId]))
      if (hasSettlementPeriods) refChecks.push(client.query('SELECT 1 FROM settlement_periods WHERE deal_id = $1 LIMIT 1', [dealId]))
      const refs = await Promise.all(refChecks)
      if (refs.some((r) => (r.rowCount ?? 0) > 0)) {
        throw new HttpError(409, '该归组下仍有关联合同、费用或履约记录，请先移出合同或改用「归档」')
      }
      await client.query('DELETE FROM trade_deals WHERE id = $1', [dealId])
    })
  }

  async assignContractToDeal(
    actor: PactaActor,
    input: { contractId: string; dealId: string | null },
  ): Promise<{ legalContractId: string; dealId: string | null }> {
    if (!(await this.ensureSharedTablesPresent())) {
      throw new HttpError(503, '合同归组核心数据表尚未初始化')
    }
    const contractId = input.contractId?.trim()
    if (!contractId) throw new HttpError(400, '缺少合同 ID')
    const targetDealId = input.dealId?.trim() || null

    const richerToFolioGroupMap = await this.loadCustomerGroupFolioIdMap()

    return this.store.withTransaction(async (client) => {
      if (targetDealId) {
        const deal = (
          await client.query<{ id: string; status: string; customer_group_id: string | null }>(
            'SELECT id, status, customer_group_id FROM trade_deals WHERE id = $1',
            [targetDealId],
          )
        ).rows[0]
        if (!deal) throw new HttpError(404, '目标合同归组不存在')
        if (!this.store.canActorAccessCustomerGroup(actor, toFolioCustomerGroupId(deal.customer_group_id, richerToFolioGroupMap))) {
          throw new HttpError(403, '无权操作该客户集团的合同归组')
        }
        if (deal.status !== 'active') throw new HttpError(409, '已归档的合同归组不能移入合同')
      }

      const lc = await ensureRicherLegalContractRow(client, contractId, actor.authUserId)
      const contractMeta = (
        await client.query<{
          deal_id: string | null
          party_customer_group_id: string | null
          folio_customer_group_id: string | null
        }>(
          `SELECT lc.deal_id, p.customer_group_id AS party_customer_group_id, fc.customer_group_id AS folio_customer_group_id
           FROM legal_contracts lc
           LEFT JOIN parties p ON p.id = lc.party_id
           LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
           WHERE lc.id = $1`,
          [lc.id],
        )
      ).rows[0]
      const contractFolioGroupId =
        contractMeta?.folio_customer_group_id ??
        toFolioCustomerGroupId(contractMeta?.party_customer_group_id, richerToFolioGroupMap)
      if (!this.store.canActorAccessCustomerGroup(actor, contractFolioGroupId)) {
        throw new HttpError(403, '无权操作该合同的所属客户集团')
      }
      if (contractMeta?.deal_id && contractMeta.deal_id !== targetDealId) {
        const sourceDeal = (
          await client.query<{ id: string; status: string; customer_group_id: string | null }>(
            'SELECT id, status, customer_group_id FROM trade_deals WHERE id = $1',
            [contractMeta.deal_id],
          )
        ).rows[0]
        if (sourceDeal) {
          if (
            !this.store.canActorAccessCustomerGroup(
              actor,
              toFolioCustomerGroupId(sourceDeal.customer_group_id, richerToFolioGroupMap),
            )
          ) {
            throw new HttpError(403, '无权从原客户集团的合同归组移出合同')
          }
          if (sourceDeal.status !== 'active') {
            throw new HttpError(409, '已归档的合同归组不能移出合同')
          }
        }
      }
      if (lc.status === 'archived' || lc.status === 'terminated') {
        throw new HttpError(409, '已归档或已终止的合同不能调整归组')
      }
      await client.query('UPDATE legal_contracts SET deal_id = $1, updated_at = now() WHERE id = $2', [targetDealId, lc.id])
      return { legalContractId: lc.id, dealId: targetDealId }
    })
  }

  // ---------------------------------------------------------------------------
  // 2. Vehicle Freight & Pooling (整车运费与拼车分摊)
  // ---------------------------------------------------------------------------
  async listVehicleFreightWorkspace(actor: PactaActor): Promise<{
    vehicleGroups: PactaVehicleFreightItem[]
    carriers: Array<{ id: string; name: string }>
  }> {
    const [vgRes, linesRes, catalog] = await Promise.all([
      this.pool.query<
        QueryResultRow & {
          id: string
          code: string
          vehicle_number: string | null
          vehicle_type: string | null
          driver_name: string | null
          external_shared_tonnage: string | number | null
          external_tonnage_note: string | null
        }
      >(
        `SELECT id, code, vehicle_number, vehicle_type, driver_name,
                external_shared_tonnage, external_tonnage_note
         FROM pacta.vehicle_groups
         ORDER BY created_at DESC`,
      ),
      this.pool.query<
        QueryResultRow & {
          id: string
          dispatch_batch_id: string
          batch_code: string
          customer_group_id: string | null
          vehicle_group_id: string | null
          ordered_qty_ton: string | number | null
          pickup_qty_ton: string | number | null
          received_qty_ton: string | number | null
          receipt_status: string
        }
      >(
        `SELECT fl.id, fl.dispatch_batch_id, db.code AS batch_code, db.customer_group_id,
                fl.vehicle_group_id, fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton, fl.receipt_status
         FROM pacta.fulfillment_lines fl
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled' AND fl.vehicle_group_id IS NOT NULL`,
      ),
      this.store.loadCatalog(actor),
    ])

    const hasFreightOrders = await tableExists(this.pool, 'freight_orders')
    const freightByVgId = new Map<string, PactaVehicleFreightItem['existingFreightOrder']>()
    if (hasFreightOrders) {
      const foRes = await this.pool.query<
        QueryResultRow & {
          id: string
          pacta_vehicle_group_id: string | null
          carrier_party_id: string
          carrier_name: string | null
          reference: string
          amount: string
          gross_vehicle_amount: string | null
          external_shared_tonnage: string | null
          external_shared_amount: string | null
          external_tonnage_note: string | null
          currency: string
          borne_by: 'company' | 'supplier' | 'customer'
          allocation_basis: 'quantity' | 'received_tonnage' | 'dispatched_tonnage'
          expected_payment_date: string | Date | null
          created_at: Date | string
        }
      >(
        `SELECT fo.id, fo.pacta_vehicle_group_id, fo.carrier_party_id, p.name AS carrier_name,
                fo.reference, fo.amount, fo.gross_vehicle_amount, fo.external_shared_tonnage,
                fo.external_shared_amount, fo.external_tonnage_note, fo.currency, fo.borne_by,
                fo.allocation_basis, fo.expected_payment_date, fo.created_at
         FROM freight_orders fo
         LEFT JOIN parties p ON p.id = fo.carrier_party_id
         WHERE fo.pacta_vehicle_group_id IS NOT NULL
         ORDER BY fo.created_at DESC`,
      )
      for (const row of foRes.rows) {
        if (!row.pacta_vehicle_group_id || freightByVgId.has(row.pacta_vehicle_group_id)) continue
        freightByVgId.set(row.pacta_vehicle_group_id, {
          id: row.id,
          carrierPartyId: row.carrier_party_id,
          carrierName: row.carrier_name ?? row.carrier_party_id,
          reference: row.reference,
          amount: round2(toNum(row.amount)),
          grossVehicleAmount:
            row.gross_vehicle_amount == null ? null : round2(toNum(row.gross_vehicle_amount)),
          externalSharedTonnage:
            row.external_shared_tonnage == null ? null : round3(toNum(row.external_shared_tonnage)),
          externalSharedAmount:
            row.external_shared_amount == null ? null : round2(toNum(row.external_shared_amount)),
          externalTonnageNote: row.external_tonnage_note,
          currency: row.currency,
          borneBy: row.borne_by,
          allocationBasis: row.allocation_basis,
          expectedPaymentDate: toDateOnly(row.expected_payment_date),
          createdAt: toIso(row.created_at),
        })
      }
    }

    const linesByVg = new Map<string, typeof linesRes.rows>()
    for (const line of linesRes.rows) {
      if (!line.vehicle_group_id) continue
      if (!this.store.canActorAccessCustomerGroup(actor, line.customer_group_id)) continue
      const list = linesByVg.get(line.vehicle_group_id) ?? []
      list.push(line)
      linesByVg.set(line.vehicle_group_id, list)
    }

    const vehicleGroups: PactaVehicleFreightItem[] = []
    for (const vg of vgRes.rows) {
      const lines = linesByVg.get(vg.id) ?? []
      if (lines.length === 0) continue
      const batchIds = [...new Set(lines.map((l) => l.dispatch_batch_id))]
      const batchCodes = [...new Set(lines.map((l) => l.batch_code))]
      const dispatched = lines.reduce((sum, l) => sum + toNum(l.pickup_qty_ton ?? l.ordered_qty_ton), 0)
      const received = lines.reduce((sum, l) => sum + toNum(l.received_qty_ton), 0)
      const hasAllReceivedTonnage = lines.every((l) => l.receipt_status !== 'pending_receipt' && l.received_qty_ton != null)
      vehicleGroups.push({
        vehicleGroupId: vg.id,
        vehicleGroupCode: vg.code,
        vehicleNumber: vg.vehicle_number,
        vehicleType: vg.vehicle_type,
        driverName: vg.driver_name,
        batchIds,
        batchCodes,
        lineCount: lines.length,
        businessDispatchedTonnage: round3(dispatched),
        businessReceivedTonnage: round3(received),
        hasAllReceivedTonnage,
        externalSharedTonnage: round3(toNum(vg.external_shared_tonnage)),
        externalTonnageNote: vg.external_tonnage_note,
        existingFreightOrder: freightByVgId.get(vg.id) ?? null,
      })
    }

    // Build carrier list from Richer parties with carrier role + Folio entities with 物流/承运商 role
    const carrierMap = new Map<string, string>()
    const partySourceIdByFolioId = await this.loadPartySourceIdByFolioIdMap()
    if (await tableExists(this.pool, 'parties')) {
      const partyCarriers = await this.pool
        .query<{ id: string; name: string }>(
          `SELECT p.id, p.name FROM parties p
           JOIN party_roles pr ON pr.party_id = p.id
           WHERE p.status = 'active' AND pr.role = 'carrier'
           ORDER BY p.name`,
        )
        .catch(() => ({ rows: [] }))
      for (const c of partyCarriers.rows) carrierMap.set(c.id, c.name)
    }
    for (const entity of catalog.entities) {
      const isCarrier =
        (entity.roles.includes('供应商') && (entity.supplierSubtypes ?? []).includes('物流')) ||
        entity.roles.some((r) => /物流|承运|运输|carrier/i.test(r)) ||
        entity.usage.some((u) => /物流|承运/i.test(u))
      const boundPartyId = partySourceIdByFolioId.get(entity.id)
      if (isCarrier && !carrierMap.has(entity.id) && !(boundPartyId && carrierMap.has(boundPartyId))) {
        carrierMap.set(entity.id, entity.name)
      }
    }
    // Fallback: include all counterparty entities if no explicit carrier exists yet
    if (carrierMap.size === 0) {
      for (const entity of catalog.entities) {
        if (!entity.roles.includes('我方') && !entity.usage.includes('我方主体')) {
          carrierMap.set(entity.id, entity.name)
        }
      }
    }

    return {
      vehicleGroups,
      carriers: [...carrierMap.entries()].map(([id, name]) => ({ id, name })),
    }
  }

  async saveVehicleGroupFreight(
    actor: PactaActor,
    vehicleGroupId: string,
    input: {
      carrierPartyId: string
      reference?: string
      grossVehicleAmount: string | number
      currency?: string
      borneBy?: 'company' | 'supplier' | 'customer'
      allocationBasis?: 'received_tonnage' | 'dispatched_tonnage'
      expectedPaymentDate?: string | null
      includeExternalSharedTonnage?: boolean
      externalSharedTonnageOverride?: string | number | null
      externalTonnageNote?: string | null
    },
  ) {
    if (!(await tableExists(this.pool, 'freight_orders'))) {
      throw new HttpError(503, '运费核心数据表尚未初始化')
    }
    const gross = requirePositiveDecimal(input.grossVehicleAmount, '整车运费总额')
    const currency = input.currency && VALID_CURRENCIES.has(input.currency) ? input.currency : 'CNY'
    const borneBy =
      input.borneBy === 'supplier' || input.borneBy === 'customer' ? input.borneBy : 'company'
    const allocationBasis =
      input.allocationBasis === 'dispatched_tonnage' ? 'dispatched_tonnage' : 'received_tonnage'
    const expectedPaymentDate = optionalDate(input.expectedPaymentDate, '预计付款日')

    const vg = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          code: string
          external_shared_tonnage: string | number | null
          external_tonnage_note: string | null
        }
      >('SELECT id, code, external_shared_tonnage, external_tonnage_note FROM pacta.vehicle_groups WHERE id = $1', [
        vehicleGroupId,
      ])
    ).rows[0]
    if (!vg) throw new HttpError(404, '车次分组不存在')

    const lines = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          customer_group_id: string | null
          ordered_qty_ton: string | number | null
          pickup_qty_ton: string | number | null
          received_qty_ton: string | number | null
          receipt_status: string
        }
      >(
        `SELECT fl.id, db.customer_group_id, fl.ordered_qty_ton, fl.pickup_qty_ton, fl.received_qty_ton, fl.receipt_status
         FROM pacta.fulfillment_lines fl
         JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
         WHERE fl.vehicle_group_id = $1 AND db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled'`,
        [vehicleGroupId],
      )
    ).rows
    if (lines.length === 0) throw new HttpError(400, '该车次下没有有效履约明细')
    for (const line of lines) {
      if (!this.store.canActorAccessCustomerGroup(actor, line.customer_group_id)) {
        throw new HttpError(403, '无权修改包含客户集团权限范围外订单的车次运费')
      }
    }

    const dispatchedTotal = lines.reduce((sum, l) => sum + toNum(l.pickup_qty_ton ?? l.ordered_qty_ton), 0)
    const receivedTotal = lines.reduce((sum, l) => sum + toNum(l.received_qty_ton), 0)
    const businessWeight =
      allocationBasis === 'received_tonnage' && receivedTotal > 0 ? receivedTotal : dispatchedTotal

    const rawExternal = input.includeExternalSharedTonnage
      ? toNum(input.externalSharedTonnageOverride ?? vg.external_shared_tonnage)
      : 0
    const externalTonnage = Math.max(0, rawExternal)
    const totalWeight = businessWeight + externalTonnage

    const externalAmount =
      totalWeight > 0 && externalTonnage > 0 ? Math.round((gross * externalTonnage) / totalWeight * 100) / 100 : 0
    const businessAmount = Math.max(0.01, Math.round((gross - externalAmount) * 100) / 100)
    const reference = (input.reference?.trim() || `FRT-${vg.code}`).slice(0, 120)
    const extNote = input.includeExternalSharedTonnage
      ? (input.externalTonnageNote?.trim() || vg.external_tonnage_note || null)
      : null

    const hasBindingsTable = await tableExists(this.pool, 'folio_source_bindings')
    let savedId = ''
    await this.store.withTransaction(async (client) => {
      const { partyId } = await resolveRicherCarrierPartyId(client, input.carrierPartyId, hasBindingsTable)

      if (input.includeExternalSharedTonnage !== undefined) {
        await client.query(
          `UPDATE pacta.vehicle_groups
           SET external_shared_tonnage = $2, external_tonnage_note = $3
           WHERE id = $1`,
          [vehicleGroupId, externalTonnage > 0 ? round3(externalTonnage) : null, extNote],
        )
      }

      const existing = (
        await client.query<{ id: string }>(
          'SELECT id FROM freight_orders WHERE pacta_vehicle_group_id = $1 ORDER BY created_at DESC LIMIT 1',
          [vehicleGroupId],
        )
      ).rows[0]

      if (existing) {
        savedId = existing.id
        await client.query(
          `UPDATE freight_orders
           SET carrier_party_id = $2, reference = $3, amount = $4, currency = $5,
               borne_by = $6, expected_payment_date = $7, allocation_basis = $8,
               gross_vehicle_amount = $9, external_shared_tonnage = $10,
               external_shared_amount = $11, external_tonnage_note = $12
           WHERE id = $1`,
          [
            savedId,
            partyId,
            reference,
            round2(businessAmount),
            currency,
            borneBy,
            expectedPaymentDate,
            allocationBasis,
            round2(gross),
            externalTonnage > 0 ? round3(externalTonnage) : null,
            externalAmount > 0 ? round2(externalAmount) : null,
            extNote,
          ],
        )
      } else {
        savedId = randomUUID()
        await client.query(
          `INSERT INTO freight_orders (
             id, carrier_party_id, reference, amount, currency, borne_by,
             expected_payment_date, allocation_basis, pacta_vehicle_group_id,
             pacta_vehicle_group_code, gross_vehicle_amount, external_shared_tonnage,
             external_shared_amount, external_tonnage_note, status, idempotency_key
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'allocated',$15)`,
          [
            savedId,
            partyId,
            reference,
            round2(businessAmount),
            currency,
            borneBy,
            expectedPaymentDate,
            allocationBasis,
            vehicleGroupId,
            vg.code,
            round2(gross),
            externalTonnage > 0 ? round3(externalTonnage) : null,
            externalAmount > 0 ? round2(externalAmount) : null,
            extNote,
            `pacta-vg-freight:${vehicleGroupId}:${Date.now()}`,
          ],
        )
      }

      // If Richer executions already exist for this vehicle group, update their freight_allocations proportionally
      const execRows = (
        await client
          .query<{ id: string; quantity: string; unit_weight_kg: string | null; received_quantity: string | null }>(
            'SELECT id, quantity, unit_weight_kg, received_quantity FROM executions WHERE pacta_vehicle_group_id = $1 ORDER BY id',
            [vehicleGroupId],
          )
          .catch(() => ({ rows: [] }))
      ).rows

      if (execRows.length > 0) {
        await client.query('DELETE FROM freight_allocations WHERE freight_order_id = $1', [savedId])
        const rawReceivedWeights = execRows.map((e) => {
          const qty = e.received_quantity != null ? toNum(e.received_quantity) : toNum(e.quantity)
          const unitKg = toNum(e.unit_weight_kg)
          return unitKg > 0 ? (qty * unitKg) / 1000 : qty
        })
        const dispatchedWeights = execRows.map((e) => {
          const qty = toNum(e.quantity)
          const unitKg = toNum(e.unit_weight_kg)
          return unitKg > 0 ? (qty * unitKg) / 1000 : qty
        })
        const totalReceivedWeight = rawReceivedWeights.reduce((a, b) => a + b, 0)
        const useReceivedWeights = allocationBasis === 'received_tonnage' && totalReceivedWeight > 0
        const weights = useReceivedWeights ? rawReceivedWeights : dispatchedWeights
        const sumWeight = weights.reduce((a, b) => a + b, 0) || execRows.length
        let allocatedSoFar = 0
        for (let idx = 0; idx < execRows.length; idx += 1) {
          const exec = execRows[idx]!
          const weight = weights[idx] ?? 0
          const share =
            idx === execRows.length - 1
              ? Math.max(0, Math.round((businessAmount - allocatedSoFar) * 100) / 100)
              : sumWeight > 0
                ? Math.round(((businessAmount * weight) / sumWeight) * 100) / 100
                : 0
          allocatedSoFar += share
          await client.query(
            `INSERT INTO freight_allocations (id, freight_order_id, execution_id, amount, basis, weight_value)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [randomUUID(), savedId, exec.id, round2(share), allocationBasis, weight.toFixed(4)],
          )
        }
      }

      // Note: audit in pacta.audit_logs
      await client.query(
        `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
         VALUES ($1, $2, 'save_vehicle_freight', 'vehicle_group', $3, $4::jsonb)`,
        [randomUUID(), actor.authUserId, vehicleGroupId, JSON.stringify({ freightOrderId: savedId, gross, businessAmount, borneBy })],
      )
    })

    const workspace = await this.listVehicleFreightWorkspace(actor)
    return workspace.vehicleGroups.find((item) => item.vehicleGroupId === vehicleGroupId) ?? null
  }

  // ---------------------------------------------------------------------------
  // 3. Other Business Costs (业务其他杂费)
  // ---------------------------------------------------------------------------
  async listOtherCostsWorkspace(actor: PactaActor): Promise<{
    items: PactaOtherCostItemView[]
    deals: Array<{ id: string; code: string; name: string }>
    contracts: Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
  }> {
    if (!(await tableExists(this.pool, 'other_cost_items'))) {
      return { items: [], deals: [], contracts: [] }
    }

    // Hard Constraint #6: Reuse unified business expense scope-clipping & authorized subtotal
    // so legacy GET /api/costs/other NEVER leaks cross-group full expense totals!
    const [unifiedWorkspace, dealsWorkspace] = await Promise.all([
      this.unifiedCosts.listBusinessExpensesWorkspace(actor),
      this.listDealsWorkspace(actor),
    ])

    const items: PactaOtherCostItemView[] = unifiedWorkspace.items.map((u) => {
      const primaryContract = u.contracts[0] ?? null
      return {
        id: u.id,
        dealId: u.dealId,
        dealName: u.dealName,
        contractId: primaryContract?.legalContractId ?? null,
        contractNumber: primaryContract?.contractNumber ?? null,
        costType: u.costType,
        label: u.label,
        currency: u.currency,
        periodStart: u.periodStart,
        periodEnd: u.periodEnd,
        expectedPaymentDate: u.expectedPaymentDate,
        notes: u.notes,
        estimatedAmount: u.isScopeTruncated ? null : (u.estimatedAmount ?? '0.00'),
        actualAmount: u.isScopeTruncated ? null : (u.actualAmount ?? '0.00'),
        offsetAmount: u.isScopeTruncated ? null : (u.offsetAmount ?? '0.00'),
        effectiveAmount: u.isScopeTruncated ? null : (u.effectiveAmount ?? '0.00'),
        scopedAllocatedTotal: u.scopedAllocatedTotal,
        orderAllocations: u.orderAllocations,
        isScopeTruncated: u.isScopeTruncated,
        status: u.status,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
      }
    })

    const allContracts = [
      ...dealsWorkspace.deals.flatMap((d) => d.contracts),
      ...dealsWorkspace.ungroupedContracts,
    ]

    return {
      items,
      deals: dealsWorkspace.deals
        .filter((d) => d.status === 'active')
        .map((d) => ({ id: d.id, code: d.code, name: d.name })),
      contracts: allContracts
        .filter((c) => c.status !== 'archived' && c.status !== 'terminated')
        .map((c) => ({
          id: c.legalContractId,
          contractNumber: c.contractNumber,
          title: c.title,
          dealId: c.dealId,
        })),
    }
  }

  async createOtherCost(
    actor: PactaActor,
    input: {
      dealId?: string | null
      contractId?: string | null
      costType: string
      label: string
      currency?: string
      entryType?: 'estimate' | 'actual'
      amount: string | number
      occurredOn: string
      periodStart?: string | null
      periodEnd?: string | null
      expectedPaymentDate?: string | null
      notes?: string
    },
  ): Promise<PactaOtherCostItemView> {
    if (!(await tableExists(this.pool, 'other_cost_items'))) {
      throw new HttpError(503, '业务杂费核心数据表尚未初始化')
    }
    const costType = VALID_COST_TYPES.has(input.costType) ? input.costType : null
    if (!costType) throw new HttpError(400, '费用类型无效')
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (!label || label.length > 160) throw new HttpError(400, '请填写费用说明（1~160字）')
    const currency = input.currency && VALID_CURRENCIES.has(input.currency) ? input.currency : 'CNY'
    const amount = requirePositiveDecimal(input.amount, '费用金额')
    const occurredOn = requireDate(input.occurredOn, '发生日期')
    const periodStart = optionalDate(input.periodStart, '费用周期开始日')
    const periodEnd = optionalDate(input.periodEnd, '费用周期结束日')
    if (periodStart && periodEnd && periodEnd < periodStart) {
      throw new HttpError(400, '费用周期结束日不能早于开始日')
    }
    const expectedPaymentDate = optionalDate(input.expectedPaymentDate, '预计付款日')
    const entryType = input.entryType === 'actual' ? 'actual' : 'estimate'
    const notes = (input.notes ?? '').trim().slice(0, 500)

    if (!input.dealId?.trim() && !input.contractId?.trim()) {
      throw new HttpError(400, '请至少关联一个合同归组或合同')
    }

    const itemId = randomUUID()
    await this.store.withTransaction(async (client) => {
      let resolvedDealId = input.dealId?.trim() || null
      let resolvedContractId: string | null = null
      if (input.contractId?.trim()) {
        const lc = await ensureRicherLegalContractRow(client, input.contractId.trim(), actor.authUserId)
        resolvedContractId = lc.id
        if (!resolvedDealId && lc.dealId) resolvedDealId = lc.dealId
      }
      if (resolvedDealId) {
        const deal = (
          await client.query<{ id: string; status: string }>('SELECT id, status FROM trade_deals WHERE id = $1', [
            resolvedDealId,
          ])
        ).rows[0]
        if (!deal) throw new HttpError(404, '关联的合同归组不存在')
        if (deal.status !== 'active') throw new HttpError(409, '已归档的合同归组不能新增费用')
      }

      const closedCheck = await inspectBusinessCostClosedPeriod(client, {
        occurredOn,
        currency,
        dealIds: resolvedDealId ? [resolvedDealId] : [],
        contractIds: resolvedContractId ? [resolvedContractId] : [],
      })
      if (closedCheck.locked) {
        throw new HttpError(409, closedCheck.reason ?? '所选发生日期所属期间已关账，禁止新增费用')
      }

      await client.query(
        `INSERT INTO other_cost_items (
           id, deal_id, contract_id, cost_type, label, currency,
           period_start, period_end, expected_payment_date, notes, created_by_auth_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          itemId,
          resolvedDealId,
          resolvedContractId,
          costType,
          label,
          currency,
          periodStart,
          periodEnd,
          expectedPaymentDate,
          notes,
          actor.authUserId,
        ],
      )
      await client.query(
        `INSERT INTO other_cost_entries (
           id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          randomUUID(),
          itemId,
          entryType,
          round2(amount),
          occurredOn,
          notes,
          actor.authUserId,
          `pacta-cost:${itemId}:init`,
        ],
      )
    })

    const workspace = await this.listOtherCostsWorkspace(actor)
    const created = workspace.items.find((i) => i.id === itemId)
    if (!created) throw new HttpError(500, '保存杂费后读取失败')
    return created
  }

  async reconcileOtherCost(
    actor: PactaActor,
    costItemId: string,
    input: { actualAmount: string | number; occurredOn: string; expectedPaymentDate?: string | null; notes?: string },
  ): Promise<PactaOtherCostItemView> {
    if (!(await tableExists(this.pool, 'other_cost_items'))) {
      throw new HttpError(503, '业务杂费核心数据表尚未初始化')
    }
    const actualAmount = requirePositiveDecimal(input.actualAmount, '实际账单金额')
    const occurredOn = requireDate(input.occurredOn, '对账发生日期')
    const expectedPaymentDate = optionalDate(input.expectedPaymentDate, '预计付款日')
    const notes = (input.notes ?? '').trim().slice(0, 500)

    await this.store.withTransaction(async (client) => {
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: costItemId }])
      const item = (
        await client.query<{ id: string }>('SELECT id FROM other_cost_items WHERE id = $1 FOR UPDATE', [costItemId])
      ).rows[0]
      if (!item) throw new HttpError(404, '杂费记录不存在')

      await assertActorCanAccessBusinessCostFully(client, actor, costItemId, '核平该业务费用')

      const lock = await inspectBusinessCostFinanceLock(client, costItemId, { occurredOn })
      if (lock.locked) {
        throw new HttpError(409, lock.reason ?? '该费用已进入财务对账、开票或付款流程，禁止修改')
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
           FROM other_cost_entries
           WHERE cost_item_id = $1
           ORDER BY created_at ASC, id ASC`,
          [costItemId],
        )
      ).rows
      const { netEstimateFen, netActualFen } = summarizeBusinessCostEntries(entries)
      const targetActualFen = parseMoneyToFen(round2(actualAmount))
      const key = `pacta-reconcile:${costItemId}:${Date.now()}`

      if (netActualFen === 0n) {
        await client.query(
          `INSERT INTO other_cost_entries (
             id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
           ) VALUES ($1,$2,'actual',$3,$4,$5,$6,$7)`,
          [randomUUID(), costItemId, formatFenToMoney(targetActualFen), occurredOn, notes, actor.authUserId, `${key}:actual`],
        )
        if (netEstimateFen > 0n) {
          await client.query(
            `INSERT INTO other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [
              randomUUID(),
              costItemId,
              formatFenToMoney(netEstimateFen),
              occurredOn,
              notes || '实际账单冲抵原预估',
              actor.authUserId,
              `${key}:est_offset`,
            ],
          )
        }
      } else {
        if (netEstimateFen > 0n) {
          await client.query(
            `INSERT INTO other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [
              randomUUID(),
              costItemId,
              formatFenToMoney(netEstimateFen),
              occurredOn,
              notes || '实际账单结清残余预估',
              actor.authUserId,
              `${key}:est_offset`,
            ],
          )
        }
        const diffFen = targetActualFen - netActualFen
        if (diffFen > 0n) {
          await client.query(
            `INSERT INTO other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'actual',$3,$4,$5,$6,$7)`,
            [randomUUID(), costItemId, formatFenToMoney(diffFen), occurredOn, notes || '实际金额调增', actor.authUserId, `${key}:actual_delta`],
          )
        } else if (diffFen < 0n) {
          await client.query(
            `INSERT INTO other_cost_entries (
               id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
             ) VALUES ($1,$2,'offset',$3,$4,$5,$6,$7)`,
            [randomUUID(), costItemId, formatFenToMoney(-diffFen), occurredOn, notes || '实际金额调减', actor.authUserId, `${key}:act_offset`],
          )
        }
      }
      if (expectedPaymentDate !== null) {
        await client.query(
          'UPDATE other_cost_items SET expected_payment_date = $2, updated_at = now() WHERE id = $1',
          [costItemId, expectedPaymentDate],
        )
      } else {
        await client.query('UPDATE other_cost_items SET updated_at = now() WHERE id = $1', [costItemId])
      }
    })

    const workspace = await this.listOtherCostsWorkspace(actor)
    const updated = workspace.items.find((i) => i.id === costItemId)
    if (!updated) throw new HttpError(404, '杂费记录不存在')
    return updated
  }

  // ---------------------------------------------------------------------------
  // 4. Cargo Loss & Variance / Extra Contract Amounts (货损与差额处理)
  // ---------------------------------------------------------------------------
  async listVariancesWorkspace(actor: PactaActor): Promise<{
    candidates: PactaVarianceCandidateView[]
    amountItems: PactaContractAmountItemView[]
    contracts: Array<{ id: string; contractNumber: string; title: string; direction: string }>
    carriers: Array<{ id: string; name: string }>
    ownEntities: Array<{ id: string; name: string }>
  }> {
    const hasAmountItems = await tableExists(this.pool, 'contract_amount_items')
    if (hasAmountItems) {
      await ensureContractAmountItemCarrierClaimSchema(this.pool)
    }

    const [varianceLinesRes, dealsWorkspace, catalog, richerToFolioGroupMap, expensesWorkspace, partiesRes, ownEntitiesRes] =
      await Promise.all([
        this.pool.query<
          QueryResultRow & {
            line_id: string
            dispatch_batch_id: string
            batch_code: string
            customer_group_id: string | null
            vehicle_group_code: string | null
            product_id: string
            package_unit: string | null
            pickup_box_qty: number | null
            ordered_box_qty: number
            received_box_qty: number | null
            variance_box_qty: number | null
            variance_reason: string | null
            receipt_status: string
            return_disposition: string | null
            actual_received_date: string | Date | null
          }
        >(
          `SELECT fl.id AS line_id, fl.dispatch_batch_id, db.code AS batch_code,
                  db.customer_group_id, vg.code AS vehicle_group_code,
                  fl.product_id, fl.package_unit,
                  fl.pickup_box_qty, fl.ordered_box_qty, fl.received_box_qty,
                  fl.variance_box_qty, fl.variance_reason, fl.receipt_status,
                  fl.return_disposition, db.actual_received_date
           FROM pacta.fulfillment_lines fl
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           LEFT JOIN pacta.vehicle_groups vg ON vg.id = fl.vehicle_group_id
           WHERE db.deleted_at IS NULL
             AND db.fulfillment_status <> 'cancelled'
             AND fl.variance_box_qty IS NOT NULL
             AND fl.variance_box_qty > 0
           ORDER BY db.actual_received_date DESC NULLS LAST, db.created_at DESC`,
        ),
        this.listDealsWorkspace(actor),
        this.store.loadCatalog(actor),
        this.loadCustomerGroupFolioIdMap(),
        this.listBusinessExpensesWorkspace(actor).catch(() => ({ items: [] as PactaBusinessExpenseView[] })),
        (await tableExists(this.pool, 'parties'))
          ? this.pool
              .query<QueryResultRow & { id: string; name: string }>(
                `SELECT id, name FROM public.parties WHERE status <> 'archived' ORDER BY name ASC`,
              )
              .catch(() => ({ rows: [] as Array<{ id: string; name: string }> }))
          : Promise.resolve({ rows: [] as Array<{ id: string; name: string }> }),
        (await tableExists(this.pool, 'own_entities'))
          ? this.pool
              .query<QueryResultRow & { id: string; name: string }>(
                `SELECT id, name FROM public.own_entities ORDER BY name ASC`,
              )
              .catch(() => ({ rows: [] as Array<{ id: string; name: string }> }))
          : Promise.resolve({ rows: [] as Array<{ id: string; name: string }> }),
      ])

    const productNameById = new Map(catalog.products.map((p) => [p.id, p.officialName]))
    const hasExecutions = await tableExists(this.pool, 'executions')

    // Map fulfillment line -> allocations -> legal contracts
    const allocsRes = await this.pool.query<
      QueryResultRow & {
        fulfillment_line_id: string
        contract_direction: 'purchase' | 'sale'
        folio_contract_id: string
      }
    >(
      `SELECT fulfillment_line_id, contract_direction, folio_contract_id
       FROM pacta.contract_allocations
       WHERE allocation_status <> 'cancelled'`,
    )

    const allContracts = [
      ...dealsWorkspace.deals.flatMap((d) => d.contracts),
      ...dealsWorkspace.ungroupedContracts,
    ]
    const contractByFolioId = new Map(
      allContracts.filter((c) => c.folioContractId).map((c) => [c.folioContractId!, c]),
    )

    const execByLineId = new Map<string, { id: string; resolvedAmountItemId: string | null }>()
    if (hasExecutions) {
      const execRes = await this.pool
        .query<{ id: string; pacta_fulfillment_line_id: string | null; variance_resolved_amount_item_id: string | null }>(
          `SELECT id, pacta_fulfillment_line_id, variance_resolved_amount_item_id
           FROM executions
           WHERE pacta_fulfillment_line_id IS NOT NULL`,
        )
        .catch(() => ({ rows: [] }))
      for (const e of execRes.rows) {
        if (e.pacta_fulfillment_line_id) {
          execByLineId.set(e.pacta_fulfillment_line_id, {
            id: e.id,
            resolvedAmountItemId: e.variance_resolved_amount_item_id,
          })
        }
      }
    }

    const amountItems: PactaContractAmountItemView[] = []
    const resolvedByLineId = new Map<string, string>()
    if (hasAmountItems) {
      const caiCols = await safeCoreTableColumns(this.pool, 'public', 'contract_amount_items')
      const hasCarrierCols = caiCols.has('party_id') && caiCols.has('own_entity_id') && caiCols.has('deal_id')
      const hasLineCol = caiCols.has('fulfillment_line_id')
      const hasEvidenceCol = caiCols.has('evidence_document_id')
      const hasDeleted = caiCols.has('deleted_at')
      const hasParties = await tableExists(this.pool, 'parties')
      const hasOwnEntities = await tableExists(this.pool, 'own_entities')
      const amtRes = await this.pool.query<
        QueryResultRow & {
          id: string
          contract_id: string | null
          contract_number: string | null
          party_id: string | null
          party_name: string | null
          own_entity_id: string | null
          own_entity_name: string | null
          deal_id: string | null
          deal_name: string | null
          deal_code: string | null
          deal_customer_group_id: string | null
          line_customer_group_id: string | null
          execution_id: string | null
          fulfillment_line_id: string | null
          amount_type: string
          financial_effect: string
          amount: string
          currency: string
          occurred_on: string | Date
          expected_payment_date: string | Date | null
          status: string
          reason: string
          notes: string
          evidence_document_id: string | null
          created_by_auth_user_id: string | null
          created_at: Date | string
        }
      >(
        `SELECT cai.id,
                cai.contract_id,
                lc.contract_number,
                ${hasCarrierCols ? 'COALESCE(cai.party_id, lc.party_id)' : 'lc.party_id'} AS party_id,
                ${hasParties ? 'p.name' : 'NULL::text'} AS party_name,
                ${hasCarrierCols ? 'COALESCE(cai.own_entity_id, lc.own_entity_id)' : 'lc.own_entity_id'} AS own_entity_id,
                ${hasOwnEntities ? 'oe.name' : 'NULL::text'} AS own_entity_name,
                ${hasCarrierCols ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'} AS deal_id,
                td.name AS deal_name,
                td.code AS deal_code,
                td.customer_group_id AS deal_customer_group_id,
                ${hasLineCol ? 'db_line.customer_group_id' : 'NULL::text'} AS line_customer_group_id,
                cai.execution_id,
                ${hasLineCol ? 'cai.fulfillment_line_id' : 'NULL::text'} AS fulfillment_line_id,
                cai.amount_type,
                cai.financial_effect,
                cai.amount,
                cai.currency,
                cai.occurred_on,
                cai.expected_payment_date,
                cai.status,
                cai.reason,
                cai.notes,
                ${hasEvidenceCol ? 'cai.evidence_document_id' : 'NULL::text'} AS evidence_document_id,
                cai.created_by_auth_user_id,
                cai.created_at
         FROM contract_amount_items cai
         LEFT JOIN legal_contracts lc ON lc.id = cai.contract_id
         LEFT JOIN trade_deals td ON td.id = ${hasCarrierCols ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'}
         ${hasParties ? `LEFT JOIN parties p ON p.id = ${hasCarrierCols ? 'COALESCE(cai.party_id, lc.party_id)' : 'lc.party_id'}` : ''}
         ${hasOwnEntities ? `LEFT JOIN own_entities oe ON oe.id = ${hasCarrierCols ? 'COALESCE(cai.own_entity_id, lc.own_entity_id)' : 'lc.own_entity_id'}` : ''}
         ${
           hasLineCol
             ? `LEFT JOIN pacta.fulfillment_lines fl_line ON fl_line.id = cai.fulfillment_line_id
                LEFT JOIN pacta.dispatch_batches db_line ON db_line.id = fl_line.dispatch_batch_id`
             : ''
         }
         ${hasDeleted ? 'WHERE cai.deleted_at IS NULL' : ''}
         ORDER BY cai.occurred_on DESC, cai.created_at DESC`,
      )
      for (const row of amtRes.rows) {
        const effectiveGroupId =
          row.line_customer_group_id ??
          toFolioCustomerGroupId(row.deal_customer_group_id, richerToFolioGroupMap)
        if (!this.store.canActorAccessCustomerGroup(actor, effectiveGroupId)) continue
        if (row.fulfillment_line_id && !resolvedByLineId.has(row.fulfillment_line_id)) {
          resolvedByLineId.set(row.fulfillment_line_id, row.id)
        }
        amountItems.push({
          id: row.id,
          claimTargetKind: row.contract_id ? 'contract' : 'carrier',
          contractId: row.contract_id,
          contractNumber: row.contract_number,
          partyId: row.party_id,
          partyName: row.party_name,
          ownEntityId: row.own_entity_id,
          ownEntityName: row.own_entity_name,
          dealId: row.deal_id,
          dealName: row.deal_name?.trim() || row.deal_code || null,
          executionId: row.execution_id,
          fulfillmentLineId: row.fulfillment_line_id,
          amountType: row.amount_type,
          financialEffect: row.financial_effect,
          amount: round2(toNum(row.amount)),
          currency: row.currency,
          occurredOn: toDateOnly(row.occurred_on) ?? '',
          expectedPaymentDate: toDateOnly(row.expected_payment_date),
          status: row.status,
          reason: row.reason,
          notes: row.notes ?? '',
          evidenceDocumentId: row.evidence_document_id ?? null,
          createdAt: toIso(row.created_at),
        })
      }
    }

    // Index strictly company-borne freight expenses per fulfillmentLineId (line-scoped) and batch-level (unallocated line)
    const freightByLineId = new Map<string, PactaVarianceLinkedFreightExpense[]>()
    const freightByBatchId = new Map<string, PactaVarianceLinkedFreightExpense[]>()
    for (const exp of expensesWorkspace.items) {
      if (exp.costType !== 'freight' || exp.borneBy !== 'company' || exp.isScopeTruncated || exp.effectiveAmount === null) {
        continue
      }
      const summary: PactaVarianceLinkedFreightExpense = {
        costItemId: exp.id,
        code: exp.code,
        label: exp.label,
        payeePartyId: exp.payeePartyId,
        payeePartyName: exp.payeePartyName,
        ownEntityId: exp.ownEntityId,
        currency: exp.currency,
        effectiveAmount: exp.effectiveAmount,
        canEdit: exp.canEdit,
      }
      for (const alloc of exp.orderAllocations) {
        if (alloc.fulfillmentLineId) {
          const list = freightByLineId.get(alloc.fulfillmentLineId) ?? []
          if (!list.some((x) => x.costItemId === summary.costItemId)) list.push(summary)
          freightByLineId.set(alloc.fulfillmentLineId, list)
        } else if (alloc.dispatchBatchId) {
          const list = freightByBatchId.get(alloc.dispatchBatchId) ?? []
          if (!list.some((x) => x.costItemId === summary.costItemId)) list.push(summary)
          freightByBatchId.set(alloc.dispatchBatchId, list)
        }
      }
    }

    const candidates: PactaVarianceCandidateView[] = []
    for (const row of varianceLinesRes.rows) {
      if (!this.store.canActorAccessCustomerGroup(actor, row.customer_group_id)) continue
      const lineAllocs = allocsRes.rows.filter((a) => a.fulfillment_line_id === row.line_id)
      const pAlloc = lineAllocs.find((a) => a.contract_direction === 'purchase')
      const sAlloc = lineAllocs.find((a) => a.contract_direction === 'sale')
      const pContract = pAlloc ? contractByFolioId.get(pAlloc.folio_contract_id) : undefined
      const sContract = sAlloc ? contractByFolioId.get(sAlloc.folio_contract_id) : undefined
      const exec = execByLineId.get(row.line_id)
      const resolvedId = exec?.resolvedAmountItemId ?? resolvedByLineId.get(row.line_id) ?? null
      const isExplicitReusable = row.receipt_status !== 'partial_receipt' && row.return_disposition === 'reusable'
      if (isExplicitReusable && !resolvedId) continue

      const linkedFreight = [
        ...(freightByLineId.get(row.line_id) ?? []),
        ...(freightByBatchId.get(row.dispatch_batch_id) ?? []),
      ].filter((item, idx, arr) => arr.findIndex((x) => x.costItemId === item.costItemId) === idx)
      const primaryCarrierExpense = linkedFreight.find((f) => f.payeePartyId) ?? linkedFreight[0]

      candidates.push({
        fulfillmentLineId: row.line_id,
        executionId: exec?.id ?? null,
        dispatchBatchId: row.dispatch_batch_id,
        batchCode: row.batch_code,
        vehicleGroupCode: row.vehicle_group_code,
        productName: productNameById.get(row.product_id) ?? row.product_id,
        packageUnit: row.package_unit?.trim() || '箱',
        pickupBoxQty: row.pickup_box_qty ?? row.ordered_box_qty,
        receivedBoxQty: row.received_box_qty ?? 0,
        varianceBoxQty: row.variance_box_qty ?? 0,
        varianceReason: row.variance_reason,
        receiptStatus: row.receipt_status,
        returnDisposition: row.return_disposition,
        actualReceivedDate: toDateOnly(row.actual_received_date),
        purchaseContractId: pContract?.legalContractId ?? pAlloc?.folio_contract_id ?? null,
        purchaseContractNumber: pContract?.contractNumber ?? null,
        saleContractId: sContract?.legalContractId ?? sAlloc?.folio_contract_id ?? null,
        saleContractNumber: sContract?.contractNumber ?? null,
        dealId: sContract?.dealId ?? pContract?.dealId ?? null,
        ownEntityId: primaryCarrierExpense?.ownEntityId ?? null,
        suggestedCarrierPartyId: primaryCarrierExpense?.payeePartyId ?? null,
        suggestedCarrierName: primaryCarrierExpense?.payeePartyName ?? null,
        linkedFreightExpenses: linkedFreight,
        resolvedAmountItemId: resolvedId,
      })
    }

    // Merge parties with catalog counterparty entities (dedup by id/name)
    const carrierMap = new Map<string, { id: string; name: string }>()
    for (const p of partiesRes.rows) {
      carrierMap.set(p.id, { id: p.id, name: p.name })
    }
    for (const ent of catalog.entities ?? []) {
      if (
        ent.usage.includes('往来主体') &&
        !carrierMap.has(ent.id) &&
        ![...carrierMap.values()].some((c) => c.name === ent.name)
      ) {
        carrierMap.set(ent.id, { id: ent.id, name: ent.name })
      }
    }

    const ownEntityMap = new Map<string, { id: string; name: string }>()
    for (const oe of ownEntitiesRes.rows) {
      ownEntityMap.set(oe.id, { id: oe.id, name: oe.name })
    }
    for (const sc of catalog.serviceCompanies ?? []) {
      if (!ownEntityMap.has(sc.id) && ![...ownEntityMap.values()].some((o) => o.name === sc.name)) {
        ownEntityMap.set(sc.id, { id: sc.id, name: sc.name })
      }
    }
    for (const ent of catalog.entities ?? []) {
      if (
        ent.usage.includes('我方主体') &&
        !ownEntityMap.has(ent.id) &&
        ![...ownEntityMap.values()].some((o) => o.name === ent.name)
      ) {
        ownEntityMap.set(ent.id, { id: ent.id, name: ent.name })
      }
    }

    return {
      candidates,
      amountItems,
      contracts: allContracts
        .filter((c) => c.status !== 'archived' && c.status !== 'terminated')
        .map((c) => ({
          id: c.legalContractId,
          contractNumber: c.contractNumber,
          title: c.title,
          direction: c.direction,
        })),
      carriers: [...carrierMap.values()],
      ownEntities: [...ownEntityMap.values()],
    }
  }

  async createVarianceAmountItem(
    actor: PactaActor,
    input: {
      claimTargetKind?: 'contract' | 'carrier'
      contractId?: string | null
      partyId?: string | null
      ownEntityId?: string | null
      dealId?: string | null
      fulfillmentLineId?: string | null
      executionId?: string | null
      amountType: string
      financialEffect: string
      amount: string | number
      currency?: string
      occurredOn: string
      expectedPaymentDate?: string | null
      status?: string
      reason: string
      notes?: string
      evidenceDocumentId?: string | null
    },
  ): Promise<PactaContractAmountItemView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有登记货损与扣款的权限')
    }
    if (!(await tableExists(this.pool, 'contract_amount_items'))) {
      throw new HttpError(503, '合同差额核心数据表尚未初始化')
    }
    await ensureContractAmountItemCarrierClaimSchema(this.pool)

    const isCarrierClaim = input.claimTargetKind === 'carrier' || (!input.contractId?.trim() && Boolean(input.partyId?.trim()))
    if (!isCarrierClaim && !input.contractId?.trim()) {
      throw new HttpError(400, '请选择关联合同，或切换为「向物流承运商索赔」并选择物流服务商')
    }
    if (isCarrierClaim && !input.partyId?.trim()) {
      throw new HttpError(400, '向物流承运商索赔时必须选择承运商/物流服务商')
    }
    if (!VALID_AMOUNT_TYPES.has(input.amountType)) throw new HttpError(400, '差额/赔付类型无效')
    if (!VALID_AMOUNT_EFFECTS.has(input.financialEffect)) throw new HttpError(400, '财务影响方向无效')
    if (isCarrierClaim && input.financialEffect !== 'increase_receivable') {
      throw new HttpError(400, '向物流承运商索赔仅允许「增加应收 / 追偿流入」方向，禁止反向应付')
    }
    const amount = requirePositiveDecimal(input.amount, '金额')
    const hasCurrencyInput = input.currency !== undefined && input.currency !== null
    const rawCurrency = hasCurrencyInput ? String(input.currency).trim().toUpperCase() : ''
    if (hasCurrencyInput && !rawCurrency) {
      throw new HttpError(400, '币种不能为空，仅支持 CNY/USD/HKD/EUR')
    }
    if (rawCurrency && !VALID_CURRENCIES.has(rawCurrency)) {
      throw new HttpError(400, '币种无效，仅支持 CNY/USD/HKD/EUR')
    }
    if (isCarrierClaim && !rawCurrency) {
      throw new HttpError(400, '向物流承运商索赔时必须明确币种（CNY/USD/HKD/EUR）')
    }
    let currency = rawCurrency
    const occurredOn = requireDate(input.occurredOn, '发生日期')
    const expectedPaymentDate = optionalDate(input.expectedPaymentDate, '预计收付日')
    if (input.status !== undefined && input.status !== null && String(input.status).trim() !== '' && !VALID_AMOUNT_STATUSES.has(String(input.status).trim())) {
      throw new HttpError(400, '状态无效')
    }
    const status = input.status && VALID_AMOUNT_STATUSES.has(input.status) ? input.status : 'expected'
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!reason || reason.length > 500) throw new HttpError(400, '请填写货损或差额原因（1~500字）')
    const notes = (input.notes ?? '').trim().slice(0, 500)
    const evidenceDocumentId =
      typeof input.evidenceDocumentId === 'string' && input.evidenceDocumentId.trim()
        ? input.evidenceDocumentId.trim()
        : null

    const richerToFolioGroupMap = await this.loadCustomerGroupFolioIdMap()
    const id = randomUUID()
    await this.store.withTransaction(async (client) => {
      const execId = input.executionId?.trim() || null
      let fulfillmentLineId = input.fulfillmentLineId?.trim() || null
      const itemCols = await safeCoreTableColumns(client, 'public', 'contract_amount_items')

      if (evidenceDocumentId && (await safeCoreTableExists(client, 'public', 'documents'))) {
        const docExists = await client.query('SELECT 1 FROM documents WHERE id = $1 LIMIT 1', [evidenceDocumentId])
        if (!docExists.rowCount) {
          throw new HttpError(400, '所选凭证文档不存在')
        }
      }

      // Pre-write IDOR & financial lock checks for target fulfillmentLineId
      if (fulfillmentLineId) {
        const lineRow = (
          await client.query<QueryResultRow & { id: string; customer_group_id: string | null }>(
            `SELECT fl.id, db.customer_group_id
             FROM pacta.fulfillment_lines fl
             JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
             WHERE fl.id = $1`,
            [fulfillmentLineId],
          )
        ).rows[0]
        if (!lineRow) throw new HttpError(404, '关联履约订单行不存在')
        if (!this.store.canActorAccessCustomerGroup(actor, lineRow.customer_group_id)) {
          throw new HttpError(403, '无权操作该客户集团的订单货损记录')
        }
        await this.store.assertLineNotFinanciallyLocked(client, fulfillmentLineId)
      }

      // Pre-write IDOR & financial lock checks for target executionId
      let execDealId: string | null = null
      let execOwnEntityId: string | null = null
      if (execId && (await safeCoreTableExists(client, 'public', 'executions'))) {
        const execCols = await safeCoreTableColumns(client, 'public', 'executions')
        const execMeta = (
          await client.query<
            QueryResultRow & {
              id: string
              deal_id: string | null
              purchase_contract_id: string | null
              sale_contract_id: string | null
              pacta_fulfillment_line_id: string | null
              execution_date: string | Date | null
              currency: string | null
              own_entity_id: string | null
              deal_customer_group_id: string | null
              line_customer_group_id: string | null
            }
          >(
            `SELECT e.id, e.deal_id,
                    ${execCols.has('purchase_contract_id') ? 'e.purchase_contract_id' : 'NULL::text AS purchase_contract_id'},
                    ${execCols.has('sale_contract_id') ? 'e.sale_contract_id' : 'NULL::text AS sale_contract_id'},
                    ${execCols.has('pacta_fulfillment_line_id') ? 'e.pacta_fulfillment_line_id' : 'NULL::text AS pacta_fulfillment_line_id'},
                    ${execCols.has('execution_date') ? 'e.execution_date' : 'NULL::date AS execution_date'},
                    COALESCE(sc.currency, pc.currency, $2) AS currency,
                    COALESCE(sc.own_entity_id, pc.own_entity_id) AS own_entity_id,
                    td.customer_group_id AS deal_customer_group_id,
                    db.customer_group_id AS line_customer_group_id
             FROM executions e
             LEFT JOIN legal_contracts sc ON sc.id = ${execCols.has('sale_contract_id') ? 'e.sale_contract_id' : 'NULL'}
             LEFT JOIN legal_contracts pc ON pc.id = ${execCols.has('purchase_contract_id') ? 'e.purchase_contract_id' : 'NULL'}
             LEFT JOIN trade_deals td ON td.id = e.deal_id
             LEFT JOIN pacta.fulfillment_lines fl ON fl.id = ${execCols.has('pacta_fulfillment_line_id') ? 'e.pacta_fulfillment_line_id' : 'NULL'}
             LEFT JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
             WHERE e.id = $1`,
            [execId, currency],
          )
        ).rows[0]
        if (!execMeta) throw new HttpError(404, '关联执行记录不存在')
        const effectiveExecGroup =
          execMeta.line_customer_group_id ?? toFolioCustomerGroupId(execMeta.deal_customer_group_id, richerToFolioGroupMap)
        if (!this.store.canActorAccessCustomerGroup(actor, effectiveExecGroup)) {
          throw new HttpError(403, '无权操作该客户集团的执行货损记录')
        }
        if (!fulfillmentLineId && execMeta.pacta_fulfillment_line_id) {
          fulfillmentLineId = execMeta.pacta_fulfillment_line_id
          await this.store.assertLineNotFinanciallyLocked(client, fulfillmentLineId)
        }
        const execDateStr = toDateOnly(execMeta.execution_date) ?? occurredOn
        const execLocked = await isExecutionMonthLocked(client, {
          executionId: execMeta.id,
          dealId: execMeta.deal_id,
          purchaseContractId: execMeta.purchase_contract_id,
          saleContractId: execMeta.sale_contract_id,
          executionDate: execDateStr,
          currency: execMeta.currency ?? (currency || 'CNY'),
        })
        if (execLocked) {
          throw new HttpError(409, '该执行记录已进入财务对账、结算确认或月度利润核实锁定，禁止新增货损/差额记录')
        }
        execDealId = execMeta.deal_id
        execOwnEntityId = execMeta.own_entity_id
      }

      if (isCarrierClaim) {
        const resolvedPartyId = await resolvePayeePartyId(client, input.partyId)
        if (!resolvedPartyId) throw new HttpError(400, '所选物流承运商不存在')

        let resolvedOwnEntityId = await resolveOwnEntityId(client, input.ownEntityId)
        let resolvedDealId = input.dealId?.trim() || execDealId || null
        if (!resolvedOwnEntityId && execOwnEntityId) resolvedOwnEntityId = execOwnEntityId

        if ((!resolvedOwnEntityId || !resolvedDealId) && fulfillmentLineId) {
          const lineContractMeta = (
            await client
              .query<QueryResultRow & { deal_id: string | null; own_entity_id: string | null }>(
                `SELECT lc.deal_id, lc.own_entity_id
                 FROM pacta.contract_allocations ca
                 JOIN legal_contracts lc ON lc.folio_contract_id = ca.folio_contract_id
                 WHERE ca.fulfillment_line_id = $1 AND ca.allocation_status <> 'cancelled'
                 ORDER BY CASE WHEN ca.contract_direction = 'sale' THEN 0 ELSE 1 END, ca.split_sequence ASC
                 LIMIT 1`,
                [fulfillmentLineId],
              )
              .catch(() => ({ rows: [] as Array<QueryResultRow & { deal_id: string | null; own_entity_id: string | null }> }))
          ).rows[0]
          if (!resolvedDealId && lineContractMeta?.deal_id) resolvedDealId = lineContractMeta.deal_id
          if (!resolvedOwnEntityId && lineContractMeta?.own_entity_id) resolvedOwnEntityId = lineContractMeta.own_entity_id
        }

        // Pre-write IDOR check on resolvedDealId (and block unattached global writes for scoped non-admin users)
        if (resolvedDealId && (await safeCoreTableExists(client, 'public', 'trade_deals'))) {
          const dealRow = (
            await client.query<QueryResultRow & { id: string; customer_group_id: string | null }>(
              'SELECT id, customer_group_id FROM trade_deals WHERE id = $1',
              [resolvedDealId],
            )
          ).rows[0]
          if (!dealRow) throw new HttpError(404, '关联业务不存在')
          const folioGroupId = toFolioCustomerGroupId(dealRow.customer_group_id, richerToFolioGroupMap)
          if (!this.store.canActorAccessCustomerGroup(actor, folioGroupId)) {
            throw new HttpError(403, '无权向该客户集团业务登记物流索赔')
          }
        } else if (!fulfillmentLineId && !execId && !this.store.canActorAccessCustomerGroup(actor, null)) {
          throw new HttpError(403, '受限客户集团账号登记物流索赔时必须关联本人管辖范围内的订单或业务')
        }

        if (!resolvedOwnEntityId) {
          throw new HttpError(400, '向物流承运商索赔时必须明确我方收款主体')
        }

        const closedLock = await inspectBusinessCostClosedPeriod(client, {
          occurredOn,
          currency,
          ownEntityId: resolvedOwnEntityId,
          payeePartyId: resolvedPartyId,
          dealIds: resolvedDealId ? [resolvedDealId] : [],
          contractIds: [],
        })
        if (closedLock.locked) {
          throw new HttpError(409, closedLock.reason ?? '发生日期所属业务月份已核实关账，禁止新增物流赔款')
        }

        await client.query(
          `INSERT INTO contract_amount_items (
             id, contract_id, party_id, own_entity_id, deal_id, fulfillment_line_id,
             execution_id, amount_type, financial_effect,
             amount, currency, occurred_on, expected_payment_date, status,
             reason, notes${itemCols.has('evidence_document_id') ? ', evidence_document_id' : ''}, created_by_auth_user_id
           ) VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15${itemCols.has('evidence_document_id') ? ', $16, $17' : ', $16'})`,
          itemCols.has('evidence_document_id')
            ? [
                id,
                resolvedPartyId,
                resolvedOwnEntityId,
                resolvedDealId,
                fulfillmentLineId,
                execId,
                input.amountType,
                input.financialEffect,
                round2(amount),
                currency,
                occurredOn,
                expectedPaymentDate,
                status,
                reason,
                notes,
                evidenceDocumentId,
                actor.authUserId,
              ]
            : [
                id,
                resolvedPartyId,
                resolvedOwnEntityId,
                resolvedDealId,
                fulfillmentLineId,
                execId,
                input.amountType,
                input.financialEffect,
                round2(amount),
                currency,
                occurredOn,
                expectedPaymentDate,
                status,
                reason,
                notes,
                actor.authUserId,
              ],
        )
      } else {
        const rawContractId = input.contractId!.trim()
        // Pre-write IDOR check on target contract BEFORE creating/mutating legal_contracts or contract_amount_items
        const contractScopeRow = (
          await client
            .query<
              QueryResultRow & {
                legal_id: string | null
                deal_id: string | null
                own_entity_id: string | null
                contract_currency: string | null
                folio_group_id: string | null
                deal_group_id: string | null
                party_group_id: string | null
              }
            >(
              `SELECT lc.id AS legal_id, lc.deal_id, lc.own_entity_id,
                      COALESCE(lc.currency, fc.currency) AS contract_currency,
                      fc.customer_group_id AS folio_group_id,
                      td.customer_group_id AS deal_group_id,
                      p.customer_group_id AS party_group_id
               FROM legal_contracts lc
               LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
               LEFT JOIN trade_deals td ON td.id = lc.deal_id
               LEFT JOIN parties p ON p.id = lc.party_id
               WHERE lc.id = $1 OR lc.folio_contract_id = $1
               LIMIT 1`,
              [rawContractId],
            )
            .catch(() => ({ rows: [] as Array<QueryResultRow & { legal_id: string | null; deal_id: string | null; own_entity_id: string | null; contract_currency: string | null; folio_group_id: string | null; deal_group_id: string | null; party_group_id: string | null }> }))
        ).rows[0]
        const folioFallbackRow = !contractScopeRow
          ? (
              await client
                .query<QueryResultRow & { customer_group_id: string | null; currency: string | null }>(
                  `SELECT customer_group_id, currency FROM folio.contracts WHERE id = $1 LIMIT 1`,
                  [rawContractId],
                )
                .catch(() => ({ rows: [] as Array<QueryResultRow & { customer_group_id: string | null; currency: string | null }> }))
            ).rows[0]
          : undefined
        const effectiveContractGroup =
          contractScopeRow?.folio_group_id ??
          folioFallbackRow?.customer_group_id ??
          toFolioCustomerGroupId(
            contractScopeRow?.deal_group_id ?? contractScopeRow?.party_group_id ?? null,
            richerToFolioGroupMap,
          )
        if (!this.store.canActorAccessCustomerGroup(actor, effectiveContractGroup)) {
          throw new HttpError(403, '无权向该客户集团的合同登记差额与扣款')
        }

        if (!currency) {
          const inherited = (contractScopeRow?.contract_currency ?? folioFallbackRow?.currency ?? '').trim().toUpperCase()
          if (!inherited || !VALID_CURRENCIES.has(inherited)) {
            throw new HttpError(400, '关联合同缺少有效币种，请明确填写币种（CNY/USD/HKD/EUR）')
          }
          currency = inherited
        }

        const lc = await ensureRicherLegalContractRow(client, rawContractId, actor.authUserId)
        const closedLock = await inspectBusinessCostClosedPeriod(client, {
          occurredOn,
          currency,
          ownEntityId: contractScopeRow?.own_entity_id ?? null,
          payeePartyId: null,
          dealIds: contractScopeRow?.deal_id ? [contractScopeRow.deal_id] : [],
          contractIds: [lc.id],
        })
        if (closedLock.locked) {
          throw new HttpError(409, closedLock.reason ?? '发生日期所属业务月份已核实关账，禁止新增合同差额记录')
        }

        await client.query(
          `INSERT INTO contract_amount_items (
             id, contract_id, fulfillment_line_id, execution_id, amount_type, financial_effect,
             amount, currency, occurred_on, expected_payment_date, status,
             reason, notes${itemCols.has('evidence_document_id') ? ', evidence_document_id' : ''}, created_by_auth_user_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13${itemCols.has('evidence_document_id') ? ',$14,$15' : ',$14'})`,
          itemCols.has('evidence_document_id')
            ? [
                id,
                lc.id,
                fulfillmentLineId,
                execId,
                input.amountType,
                input.financialEffect,
                round2(amount),
                currency,
                occurredOn,
                expectedPaymentDate,
                status,
                reason,
                notes,
                evidenceDocumentId,
                actor.authUserId,
              ]
            : [
                id,
                lc.id,
                fulfillmentLineId,
                execId,
                input.amountType,
                input.financialEffect,
                round2(amount),
                currency,
                occurredOn,
                expectedPaymentDate,
                status,
                reason,
                notes,
                actor.authUserId,
              ],
        )

        // P0 #2: NEVER overwrite an existing variance_resolved_amount_item_id (protects sale anti-double-deduction link),
        // and NEVER write carrier claims into executions.variance_resolved_amount_item_id (they link via fulfillment_line_id/execution_id).
        if (execId) {
          await client
            .query(
              'UPDATE executions SET variance_resolved_amount_item_id = $2 WHERE id = $1 AND variance_resolved_amount_item_id IS NULL',
              [execId, id],
            )
            .catch(() => undefined)
        }
      }
    })

    const workspace = await this.listVariancesWorkspace(actor)
    const created = workspace.amountItems.find((item) => item.id === id)
    if (!created) throw new HttpError(500, '保存货损差额记录后读取失败')
    return created
  }

  async updateVarianceAmountStatus(
    actor: PactaActor,
    id: string,
    input: { status: string; expectedPaymentDate?: string | null; evidenceDocumentId?: string | null },
  ): Promise<PactaContractAmountItemView> {
    if (!hasPactaPermission(actor, 'pacta.contracts.write')) {
      throw new HttpError(403, '没有更新货损与扣款状态的权限')
    }
    if (!(await tableExists(this.pool, 'contract_amount_items'))) {
      throw new HttpError(503, '合同差额核心数据表尚未初始化')
    }
    if (!VALID_AMOUNT_STATUSES.has(input.status)) throw new HttpError(400, '状态无效')
    const expectedPaymentDate =
      input.expectedPaymentDate !== undefined ? optionalDate(input.expectedPaymentDate, '预计收付日') : undefined
    const hasEvidenceInput = input.evidenceDocumentId !== undefined
    const nextEvidenceDocumentId =
      typeof input.evidenceDocumentId === 'string' && input.evidenceDocumentId.trim()
        ? input.evidenceDocumentId.trim()
        : null

    const richerToFolioGroupMap = await this.loadCustomerGroupFolioIdMap()
    await this.store.withTransaction(async (client) => {
      const lockRes = await client.query<{ id: string }>(
        'SELECT id FROM contract_amount_items WHERE id = $1 FOR UPDATE',
        [id],
      )
      if (!lockRes.rowCount) throw new HttpError(404, '差额记录不存在')

      const itemCols = await safeCoreTableColumns(client, 'public', 'contract_amount_items')
      const hasCarrierCols = itemCols.has('party_id') && itemCols.has('deal_id')
      const hasLineCol = itemCols.has('fulfillment_line_id')
      const existing = (
        await client.query<
          QueryResultRow & {
            id: string
            contract_id: string | null
            deal_id: string | null
            own_entity_id: string | null
            party_id: string | null
            execution_id: string | null
            fulfillment_line_id: string | null
            occurred_on: string | Date
            currency: string
            deal_customer_group_id: string | null
            line_customer_group_id: string | null
            folio_contract_group_id: string | null
          }
        >(
          `SELECT cai.id, cai.contract_id,
                  ${hasCarrierCols ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'} AS deal_id,
                  ${hasCarrierCols ? 'COALESCE(cai.own_entity_id, lc.own_entity_id)' : 'lc.own_entity_id'} AS own_entity_id,
                  ${hasCarrierCols ? 'COALESCE(cai.party_id, lc.party_id)' : 'lc.party_id'} AS party_id,
                  cai.execution_id,
                  ${hasLineCol ? 'cai.fulfillment_line_id' : 'NULL::text AS fulfillment_line_id'},
                  cai.occurred_on, cai.currency,
                  td.customer_group_id AS deal_customer_group_id,
                  ${hasLineCol ? 'db.customer_group_id' : 'NULL::text'} AS line_customer_group_id,
                  fc.customer_group_id AS folio_contract_group_id
           FROM contract_amount_items cai
           LEFT JOIN legal_contracts lc ON lc.id = cai.contract_id
           LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
           LEFT JOIN trade_deals td ON td.id = ${hasCarrierCols ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'}
           ${
             hasLineCol
               ? `LEFT JOIN pacta.fulfillment_lines fl ON fl.id = cai.fulfillment_line_id
                  LEFT JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id`
               : ''
           }
           WHERE cai.id = $1`,
          [id],
        )
      ).rows[0]
      if (!existing) throw new HttpError(404, '差额记录不存在')

      const effectiveGroupId =
        existing.line_customer_group_id ??
        existing.folio_contract_group_id ??
        toFolioCustomerGroupId(existing.deal_customer_group_id, richerToFolioGroupMap)
      if (!this.store.canActorAccessCustomerGroup(actor, effectiveGroupId)) {
        throw new HttpError(403, '无权修改该客户集团的货损与扣款记录')
      }

      if (hasEvidenceInput && nextEvidenceDocumentId && (await safeCoreTableExists(client, 'public', 'documents'))) {
        const docExists = await client.query('SELECT 1 FROM documents WHERE id = $1 LIMIT 1', [nextEvidenceDocumentId])
        if (!docExists.rowCount) throw new HttpError(400, '所选凭证文档不存在')
      }

      // Financial lock checks before mutating status
      if (await safeCoreTableExists(client, 'public', 'ar_ap_statement_lines')) {
        const billed = await client.query(
          `SELECT 1 FROM ar_ap_statement_lines sl
           JOIN ar_ap_statements s ON s.id = sl.statement_id
           WHERE sl.is_active_head = true
             AND s.status = 'confirmed'
             AND sl.source_type = 'contract_amount_item'
             AND sl.source_id = $1
           LIMIT 1`,
          [id],
        )
        if (billed.rowCount) {
          throw new HttpError(409, '该差额/赔款记录已进入已确认 AR/AP 对账单，禁止修改状态')
        }
      }
      if (await safeCoreTableExists(client, 'public', 'payment_reminder_settlements')) {
        const settled = await client.query(
          `SELECT 1 FROM payment_reminder_settlements
           WHERE reminder_key IN ($1, $2)
           LIMIT 1`,
          [`amount:${id}`, `contract_amount_item:${id}`],
        )
        if (settled.rowCount) {
          throw new HttpError(409, '该差额/赔款记录已在财务完成核销锁定，禁止修改状态')
        }
      }
      if (existing.fulfillment_line_id) {
        await this.store.assertLineNotFinanciallyLocked(client, existing.fulfillment_line_id)
      }
      const occurredOnStr = toDateOnly(existing.occurred_on) ?? new Date().toISOString().slice(0, 10)
      const closedLock = await inspectBusinessCostClosedPeriod(client, {
        occurredOn: occurredOnStr,
        currency: existing.currency,
        ownEntityId: existing.own_entity_id,
        payeePartyId: existing.party_id,
        dealIds: existing.deal_id ? [existing.deal_id] : [],
        contractIds: existing.contract_id ? [existing.contract_id] : [],
      })
      if (closedLock.locked) {
        throw new HttpError(409, closedLock.reason ?? '所属业务月份已核实关账，禁止修改差额/赔款状态')
      }

      const sets = ['status = $2']
      const params: unknown[] = [id, input.status]
      if (expectedPaymentDate !== undefined) {
        params.push(expectedPaymentDate)
        sets.push(`expected_payment_date = $${params.length}`)
      }
      if (hasEvidenceInput && itemCols.has('evidence_document_id')) {
        params.push(nextEvidenceDocumentId)
        sets.push(`evidence_document_id = $${params.length}`)
      }
      await client.query(`UPDATE contract_amount_items SET ${sets.join(', ')} WHERE id = $1`, params)
    })

    const workspace = await this.listVariancesWorkspace(actor)
    const updated = workspace.amountItems.find((item) => item.id === id)
    if (!updated) throw new HttpError(404, '差额记录不存在')
    return updated
  }
}
