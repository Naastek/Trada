import { isGlobalReader } from './domain.js'
import { createHash,randomUUID } from 'node:crypto'

import pg,{ type Pool,type PoolClient,type QueryResultRow } from 'pg'
import {
  safeCoreTableColumns,
  safeCoreTableExists,
  toDateOnly,
} from '@trada/core-db/folio-read'


import type { ExecutionBasisInput } from './businessRepositoryTypes.js'

import { visibleOwnerAuthUserIds, type ContractAmountItem, type ContractLegalEvent, type ContractLine, type ContractLink, type Currency, type Execution, type ExecutionBasis, type FolioReferenceSnapshot, type LegalContract, type OtherCostEntry, type OtherCostItem, type OwnEntity, type Party, type PriceInterval, type Product, type QuotaDeductionBasis, type ReportingFilters, type RicherActor, type SettlementQtyStatus } from './domain.js'

export { visibleOwnerAuthUserIds }

import { deriveContractLifecycle } from './contractLifecycle.js'

import { allocateMoneyByWeights,DecimalValue,sumDecimals } from './decimal.js'

import { HttpError } from './httpError.js'

import { permissionDebugAuditRow } from './permissionDebugContext.js'

import { calculateProfitSnapshot,type ProfitSnapshot,type ProfitSnapshotInput } from './profit.js'

import { decimalString } from './validation.js'




import { withOtherCostAmounts } from './otherCosts.js'

import { mapDealRows,nowIso,type CostRow,type DealRow,type LegRow,type TermsRow } from './postgresDealRows.js'



export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>


// Richer date fields are calendar dates, not instants. Keep PostgreSQL `date`
// values as YYYY-MM-DD strings so the host timezone cannot shift business dates.
pg.types.setTypeParser(pg.types.builtins.DATE, value => value)


export type MasterDataRow = QueryResultRow & {
  id: string
  name: string
  short_name: string | null
  tax_id: string | null
  code: string
  category_id: string
  specification: string | null
  unit: string
  status: 'active' | 'inactive'
  created_at: Date
  updated_at: Date
}

export type FolioSnapshotRow = QueryResultRow & { owner_type: string; owner_id: string; snapshot: unknown }

export type FolioOwnerType = 'trade_deal' | 'legal_contract_revision' | 'freight_order' | 'input_draft'


export function assertFolioReferenceSources(value: FolioReferenceSnapshot[] | undefined, sources: Array<{ sourceTable: FolioReferenceSnapshot['sourceTable']; sourceRecordId: string | null }>) {
  if (!value) return
  const allowed = new Set(sources.filter((source): source is { sourceTable: FolioReferenceSnapshot['sourceTable']; sourceRecordId: string } => Boolean(source.sourceRecordId)).map(source => `${source.sourceTable}:${source.sourceRecordId}`))
  if (value.some(snapshot => !allowed.has(`${snapshot.sourceTable}:${snapshot.sourceRecordId}`))) throw new HttpError(409, '共同资料版本证据与当前业务资料不一致，请重新加载后再保存')
}

export function normalizeFolioReferences(value: FolioReferenceSnapshot[] | undefined) {
  if (!value) return []
  const keys = new Set<string>()
  return value.map((snapshot) => {
    if (!snapshot || !['customer_groups', 'own_entities', 'parties', 'products'].includes(snapshot.sourceTable) || !snapshot.sourceRecordId?.trim() || !['initial', 'reselect'].includes(snapshot.selectionMode) || !Array.isArray(snapshot.revisions) || !snapshot.revisions.length) throw new HttpError(400, 'Folio 版本证据无效')
    const key = `${snapshot.sourceTable}:${snapshot.sourceRecordId}`
    if (keys.has(key)) throw new HttpError(400, 'Folio 版本证据重复')
    keys.add(key)
    return structuredClone(snapshot)
  })
}

export async function replaceFolioReferences(client: Queryable, ownerType: FolioOwnerType, ownerId: string, value: FolioReferenceSnapshot[] | undefined) {
  if (!value) return { changed: false, previous: [] as FolioReferenceSnapshot[] }
  const snapshots = normalizeFolioReferences(value)
  const current = await folioReferencesByOwner(client, ownerType, [ownerId])
  const previous = current.get(ownerId) ?? []
  if (JSON.stringify(previous) === JSON.stringify(snapshots)) return { changed: false, previous }
  await client.query('update folio_reference_snapshots set is_current=false where owner_type=$1 and owner_id=$2 and is_current=true', [ownerType, ownerId])
  for (const snapshot of snapshots) {
    await client.query('insert into folio_reference_snapshots(id,owner_type,owner_id,source_table,source_record_id,selection_mode,snapshot,is_current,selected_at) values($1,$2,$3,$4,$5,$6,$7::jsonb,true,$8)', [randomUUID(), ownerType, ownerId, snapshot.sourceTable, snapshot.sourceRecordId, snapshot.selectionMode, JSON.stringify(snapshot), snapshot.selectedAt])
  }
  return { changed: true, previous }
}

export async function folioReferencesByOwner(client: Queryable, ownerType: FolioOwnerType, ownerIds: string[]) {
  if (!ownerIds.length) return new Map<string, FolioReferenceSnapshot[]>()
  const rows = (await client.query<FolioSnapshotRow>('select owner_type,owner_id,snapshot from folio_reference_snapshots where owner_type=$1 and owner_id=any($2::text[]) and is_current=true order by selected_at,id', [ownerType, ownerIds])).rows
  const grouped = new Map<string, FolioReferenceSnapshot[]>()
  for (const row of rows) {
    if (!row.snapshot || typeof row.snapshot !== 'object' || Array.isArray(row.snapshot)) continue
    const current = grouped.get(row.owner_id) ?? []
    current.push(row.snapshot as FolioReferenceSnapshot)
    grouped.set(row.owner_id, current)
  }
  return grouped
}

export const required = (value: string, field: string, max = 200) => {
  const result = value?.trim()
  if (!result) throw new HttpError(400, `${field} 不能为空`)
  if (result.length > max) throw new HttpError(400, `${field} 过长`)
  return result
}

export const validDate = (value: string, field: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new HttpError(400, `${field} 必须是有效日期`)
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() !== Number(match[2]) - 1 || parsed.getUTCDate() !== Number(match[3])) throw new HttpError(400, `${field} 必须是有效日期`)
  return value
}

export const normalizedReportingFilters = (filters: ReportingFilters = {}) => {
  const customerGroupId = filters.customerGroupId?.trim() || undefined
  const businessPortfolioId = filters.businessPortfolioId?.trim() || undefined
  const dealId = filters.dealId?.trim() || undefined
  const customerPartyId = filters.customerPartyId?.trim() || undefined
  const productId = filters.productId?.trim() || undefined
  const tradeType = filters.tradeType?.trim() || undefined
  const month = filters.month?.trim() || undefined
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
  return { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType, month }
}

export const dec = (value: string, field: string, positive = false, scale = 6) => {
  try {
    return DecimalValue.parse(decimalString(value, field, scale, { positive, nonNegative: !positive }), { field, positive, nonNegative: !positive })
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, error instanceof Error ? error.message : `${field} 无效`)
  }
}

export const visibleSql = (actor: RicherActor, alias = 'td') => (!isGlobalReader(actor) ? ` and ${alias}.owner_auth_user_id = any($2::text[])` : '')

export const auditReason = 'Richer business operation'

export const ownEntityFrom = (row: MasterDataRow): OwnEntity => ({
  id: row.id,
  name: row.name,
  shortName: row.short_name,
  taxId: row.tax_id,
  status: row.status,
  createdAt: nowIso(row.created_at),
  updatedAt: nowIso(row.updated_at)
})

export const productFrom = (row: MasterDataRow): Product => ({
  id: row.id,
  code: row.code,
  name: row.name,
  categoryId: row.category_id,
  specification: row.specification,
  status: row.status,
  createdAt: nowIso(row.created_at),
  updatedAt: nowIso(row.updated_at)
})

export async function requireActiveCategory(queryable: Queryable, categoryId: string) {
  if (!(await queryable.query("select 1 from categories where id=$1 and status='active' for update", [categoryId])).rowCount) throw new HttpError(400, '请选择有效品类')
}


export function businessProfitSnapshot(input: ProfitSnapshotInput) {
  try {
    return calculateProfitSnapshot(input)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, error instanceof Error ? error.message : '利润计算输入无效')
  }
}


export function effectiveContractUnitPrice(value: Pick<LegalContract, 'pricingMode' | 'unitPrice' | 'totalAmount' | 'quantity'>) {
  if (value.pricingMode === 'unit_price') return value.unitPrice
  if (!value.totalAmount || !value.quantity) return null
  return DecimalValue.parse(value.totalAmount).divide(DecimalValue.parse(value.quantity)).toString(6)
}


export function totalPriceAllocations(
  contract: Pick<LegalContract, 'pricingMode' | 'totalAmount' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (contract.pricingMode !== 'total_amount' || !contract.totalAmount || !contract.quantity) return null
  const consumed = sumDecimals(executions.map(row => DecimalValue.parse(row.quantity)))
  const accrued = DecimalValue.parse(contract.totalAmount).multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map(row => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}


export function directCostAllocations(
  contract: Pick<LegalContract, 'directCosts' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (!contract.quantity) return new Map<string, string>()
  const total = sumDecimals(contract.directCosts.map(cost => DecimalValue.parse(cost.amount)))
  const consumed = sumDecimals(executions.map(row => DecimalValue.parse(row.quantity)))
  const accrued = total.multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map(row => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}


export function requestFingerprint(value: unknown) {
  const canonical = (input: unknown): unknown =>
    Array.isArray(input)
      ? input.map(canonical)
      : input && typeof input === 'object'
      ? Object.fromEntries(
          Object.entries(input as Record<string, unknown>)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, entry]) => [key, canonical(entry)])
        )
      : input
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')
}


export async function idempotencyReplay(client: PoolClient, operation: string, key: string, actor: RicherActor, fingerprint: string) {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [`richer:${operation}:${key}`])
  const row = (
    await client.query<{
      actor_auth_user_id: string
      request_fingerprint: string
      resource_id: string
    }>('select actor_auth_user_id,request_fingerprint,resource_id from idempotency_requests where operation=$1 and idempotency_key=$2', [operation, key])
  ).rows[0]
  if (!row) return null
  if (row.actor_auth_user_id !== actor.authUserId || row.request_fingerprint !== fingerprint) throw new HttpError(409, 'Idempotency-Key 已用于不同请求')
  return row.resource_id
}


export async function recordIdempotency(client: PoolClient, operation: string, key: string, actor: RicherActor, fingerprint: string, resourceId: string) {
  await client.query('insert into idempotency_requests(id,operation,idempotency_key,actor_auth_user_id,request_fingerprint,resource_id) values($1,$2,$3,$4,$5,$6)', [randomUUID(), operation, key, actor.authUserId, fingerprint, resourceId])
}


export async function audit(client: Queryable, actor: RicherActor, action: string, targetType: string, targetId: string) {
  await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), action, actor.authUserId, targetType, targetId, auditReason])
  const debugRow = permissionDebugAuditRow(action, targetType, targetId, actor.authUserId)
  if (debugRow) {
    await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), debugRow.action, debugRow.actorAuthUserId, debugRow.targetType, debugRow.targetId, debugRow.reason])
  }
}


export type PartyRow = QueryResultRow & {
  id: string
  name: string
  tax_id: string | null
  customer_group_id: string | null
  customer_group_name: string | null
  status: 'active' | 'inactive'
  created_at: Date
  updated_at: Date
  roles: string[]
  contact_name: string | null
  contact_phone: string | null
}

export const partyFrom = (row: PartyRow): Party => ({
  id: row.id,
  name: row.name,
  taxId: row.tax_id,
  customerGroupId: row.customer_group_id,
  customerGroupName: row.customer_group_name,
  roles: row.roles as Party['roles'],
  contactName: row.contact_name,
  contactPhone: row.contact_phone,
  status: row.status,
  createdAt: nowIso(row.created_at),
  updatedAt: nowIso(row.updated_at)
})

export const partyQuery = `select p.*,cg.name customer_group_name,coalesce((select array_agg(pr.role order by pr.role) from party_roles pr where pr.party_id=p.id), '{}') roles,
  (select pc.name from party_contacts pc where pc.party_id=p.id order by pc.is_primary desc,pc.created_at limit 1) contact_name,
  (select pc.phone from party_contacts pc where pc.party_id=p.id order by pc.is_primary desc,pc.created_at limit 1) contact_phone from parties p left join customer_groups cg on cg.id=p.customer_group_id`


export type ContractCommercialRow = {
  own_entity_id: string | null
  party_id: string | null
  customer_title_id: string | null
  currency: Currency | null
  quantity: string | null
  quantity_unit: string | null
  pricing_mode: LegalContract['pricingMode']
  unit_price: string | null
  total_amount: string | null
  tax_basis: LegalContract['taxBasis']
  tax_rate: string | null
  price_basis: LegalContract['priceBasis']
  trade_term?: LegalContract['tradeTerm']
  payment_days: number | null
  execution_start_date: string | null
  execution_end_date: string | null
}

export type ContractRow = QueryResultRow &
  ContractCommercialRow & {
    id: string
    deal_id: string | null
    direction: 'purchase' | 'sale' | 'other'
    folio_contract_kind?: 'purchase' | 'sale' | 'transport' | 'tripartite' | 'other' | null
    contract_structure: LegalContract['contractStructure']
    document_nature?: LegalContract['documentNature']
    title?: string | null
    owner_auth_user_id?: string
    party_id: string | null
    contract_number: string
    quota_deduction_basis?: QuotaDeductionBasis | null
    signed_date: string | null
    effective_date: string | null
    expiry_date: string | null
    status: LegalContract['status']
    current_revision: number
    created_at: Date
    updated_at: Date
  }

export type ContractRevisionRow = QueryResultRow &
  ContractCommercialRow & {
    id: string
    contract_id: string
    revision_number: number
    amendment_type: LegalContract['revisions'][number]['amendmentType']
    change_reason: string
    contract_number: string
    quota_deduction_basis?: QuotaDeductionBasis | null
    signed_date: string | null
    effective_date: string | null
    expiry_date: string | null
    status: LegalContract['status']
    created_by_auth_user_id: string
    created_at: Date
  }


export type ExecutionBasisRow = QueryResultRow & {
  id: string
  contract_id: string
  basis_number: string
  source_type: ExecutionBasis['sourceType']
  source_document_id: string
  contract_revision_id: string
  purpose: ExecutionBasis['purpose']
  target_basis_id: string | null
  entry_status: ExecutionBasis['entryStatus']
  quantity: string | null
  quantity_unit: string | null
  valid_from: string | null
  valid_to: string | null
  created_by_auth_user_id: string
  completed_at: Date | null
  created_at: Date
  updated_at: Date
}

export type PriceIntervalRow = QueryResultRow & {
  id: string
  basis_id: string
  origin_draft_basis_id: string | null
  contract_revision_id: string
  source_document_id: string
  start_date: string | null
  end_date: string | null
  currency: Currency | null
  pricing_mode: PriceInterval['pricingMode']
  unit_price: string | null
  total_amount: string | null
  tax_basis: PriceInterval['taxBasis']
  tax_rate: string | null
  price_basis: PriceInterval['priceBasis']
  payment_days: number | null
  direct_costs: unknown
  entry_status: PriceInterval['entryStatus']
  change_reason: string
  created_by_auth_user_id: string
  created_at: Date
}

export type ContractLegalEventRow = QueryResultRow & {
  id: string
  contract_id: string
  event_type: ContractLegalEvent['eventType']
  last_executable_date: string
  reason: string
  evidence_document_id: string
  created_by_auth_user_id: string
  created_at: Date
}

export type ContractAmountItemRow = QueryResultRow & {
  id: string
  contract_id: string | null
  party_id?: string | null
  own_entity_id?: string | null
  deal_id?: string | null
  fulfillment_line_id?: string | null
  legal_event_id: string | null
  execution_id: string | null
  settlement_period_id: string | null
  amount_type: ContractAmountItem['amountType']
  financial_effect: ContractAmountItem['financialEffect']
  amount: string
  currency: Currency
  occurred_on: string
  expected_payment_date: string | null
  status: ContractAmountItem['status']
  reason: string
  notes: string
  evidence_document_id: string | null
  created_by_auth_user_id: string
  created_at: Date
}

export async function loadStandaloneAmountItems(
  queryable: Queryable,
  actor: RicherActor,
): Promise<ContractAmountItem[]> {
  if (!(await safeCoreTableExists(queryable, 'public', 'contract_amount_items'))) return []
  const cols = await safeCoreTableColumns(queryable, 'public', 'contract_amount_items')
  if (!cols.has('party_id')) return []
  const hasDeletedAt = cols.has('deleted_at')
  const params: unknown[] = []
  let ownerWhere = ''
  if (!isGlobalReader(actor)) {
    const owners = visibleOwnerAuthUserIds(actor)
    if (!owners.length) return []
    params.push(owners)
    ownerWhere = ` and coalesce(td.owner_auth_user_id, td_exec.owner_auth_user_id, cai.created_by_auth_user_id) = any($${params.length}::text[])`
  }
  const hasExecs = await safeCoreTableExists(queryable, 'public', 'executions')
  const rows = (
    await queryable.query<ContractAmountItemRow>(
      `select cai.id, cai.contract_id, cai.party_id, cai.own_entity_id,
              ${cols.has('deal_id') ? 'cai.deal_id' : 'null::text as deal_id'},
              ${cols.has('fulfillment_line_id') ? 'cai.fulfillment_line_id' : 'null::text as fulfillment_line_id'},
              cai.legal_event_id, cai.execution_id, cai.settlement_period_id,
              cai.amount_type, cai.financial_effect, cai.amount, cai.currency,
              cai.occurred_on, cai.expected_payment_date, cai.status,
              cai.reason, cai.notes, cai.evidence_document_id,
              cai.created_by_auth_user_id, cai.created_at
       from contract_amount_items cai
       left join trade_deals td on td.id = ${cols.has('deal_id') ? 'cai.deal_id' : 'null'}
       ${hasExecs ? 'left join executions ex on ex.id = cai.execution_id left join trade_deals td_exec on td_exec.id = ex.deal_id' : 'left join trade_deals td_exec on false'}
       where cai.contract_id is null
         ${hasDeletedAt ? 'and cai.deleted_at is null' : ''}
         ${ownerWhere}
       order by cai.occurred_on, cai.created_at, cai.id`,
      params,
    )
  ).rows
  return rows.map((item): ContractAmountItem => ({
    id: item.id,
    contractId: item.contract_id,
    partyId: item.party_id ?? null,
    ownEntityId: item.own_entity_id ?? null,
    dealId: item.deal_id ?? null,
    fulfillmentLineId: item.fulfillment_line_id ?? null,
    legalEventId: item.legal_event_id,
    executionId: item.execution_id,
    settlementPeriodId: item.settlement_period_id,
    amountType: item.amount_type,
    financialEffect: item.financial_effect,
    amount: DecimalValue.parse(String(item.amount)).toString(2),
    currency: item.currency,
    occurredOn: toDateOnly(item.occurred_on) ?? String(item.occurred_on),
    expectedPaymentDate: toDateOnly(item.expected_payment_date),
    status: item.status,
    reason: item.reason,
    notes: item.notes,
    evidenceDocumentId: item.evidence_document_id,
    createdByAuthUserId: item.created_by_auth_user_id,
    createdAt: nowIso(item.created_at),
  }))
}


export function directCostsFromJson(value: unknown): PriceInterval['directCosts'] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item, index) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.label !== 'string' || typeof row.amount !== 'string') return []
    return [{ id: typeof row.id === 'string' ? row.id : `price-direct-cost-${index}`, label: row.label, amount: row.amount, allocationPolicy: 'quantity' as const }]
  })
}


export function normalizeExecutionBasisInput(input: ExecutionBasisInput, contractStatus: LegalContract['status']) {
  if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
  const saveAsDraft = input.saveAsDraft === true
  const basisNumber = required(input.basisNumber, '执行依据编号', 120)
  if (!['contract', 'quotation', 'addendum', 'confirmed_order'].includes(input.sourceType)) throw new HttpError(400, '执行依据来源无效')
  const purpose = input.purpose ?? 'independent'
  if (purpose !== 'independent' && purpose !== 'price_change') throw new HttpError(400, '执行依据作用无效')
  const quantity = input.quantity ? dec(input.quantity, '可执行数量', true, 3).toString(3) : null
  const quantityUnit = input.quantityUnit?.trim() || null
  if (quantityUnit && quantityUnit.length > 40) throw new HttpError(400, '数量单位过长')
  const validFrom = input.validFrom ? validDate(input.validFrom, '履行开始日期') : null
  const validTo = input.validTo ? validDate(input.validTo, '履行结束日期') : null
  if (validFrom && validTo && validTo < validFrom) throw new HttpError(400, '履行结束日期不能早于开始日期')
  const priceStartDate = input.priceStartDate ? validDate(input.priceStartDate, '价格生效日期') : null
  const priceEndDate = input.priceEndDate ? validDate(input.priceEndDate, '价格结束日期') : null
  if (priceStartDate && priceEndDate && priceEndDate < priceStartDate) throw new HttpError(400, '价格结束日期不能早于生效日期')
  const currency = input.currency ?? null
  if (currency && !['CNY', 'USD', 'HKD', 'EUR'].includes(currency)) throw new HttpError(400, '币种无效')
  const pricingMode = input.pricingMode ?? 'unit_price'
  if (pricingMode !== 'unit_price' && pricingMode !== 'total_amount') throw new HttpError(400, '计价方式无效')
  const unitPrice = pricingMode === 'unit_price' && input.unitPrice ? dec(input.unitPrice, '单价').toString(6) : null
  const totalAmount = pricingMode === 'total_amount' && input.totalAmount ? dec(input.totalAmount, '合同总价', false, 2).toString(2) : null
  const taxBasis = input.taxBasis ?? null
  if (taxBasis && taxBasis !== 'tax_inclusive' && taxBasis !== 'tax_exclusive') throw new HttpError(400, '计价税基无效')
  const taxRate = input.taxRate ? dec(input.taxRate, '增值税率', false, 2).toString(2) : null
  if (taxRate && DecimalValue.parse(taxRate).isGreaterThan(DecimalValue.parse('100'))) throw new HttpError(400, '增值税率必须在 0 到 100 之间')
  const priceBasis = input.priceBasis ?? null
  if (priceBasis && priceBasis !== 'delivered' && priceBasis !== 'ex_works') throw new HttpError(400, '报价交付方式无效')
  const paymentDays = input.paymentDays ?? null
  if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '账期天数无效')
  const directCosts: LegalContract['directCosts'] = []
  if (!saveAsDraft) {
    if (!quantity || !quantityUnit || !validFrom || !validTo || !priceStartDate || !currency || !taxBasis || taxRate === null || !priceBasis || paymentDays === null || (pricingMode === 'unit_price' ? unitPrice === null : totalAmount === null)) throw new HttpError(400, '完成执行依据前必须补齐数量、期间、价格、税率、账期和交付方式')
    if (purpose === 'price_change' && !input.targetBasisId) throw new HttpError(400, '调整现有执行依据时必须选择目标执行依据')
    if (contractStatus === 'draft') throw new HttpError(409, '合同录入尚未完成，不能完成执行依据')
  }
  return { saveAsDraft, basisNumber, purpose, quantity, quantityUnit, validFrom, validTo, priceStartDate, priceEndDate, currency, pricingMode, unitPrice, totalAmount, taxBasis, taxRate, priceBasis, paymentDays, directCosts, changeReason: input.changeReason?.trim() || (purpose === 'price_change' ? '价格调整' : '新增执行依据') }
}


export function previousDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}


export type ContractLinkValidationRow = {
  id: string
  direction: 'purchase' | 'sale' | 'other'
  dealId: string | null
  status: LegalContract['status']
}

export async function loadContractLinkValidationRows(
  queryable: Queryable,
  actor: RicherActor,
  contractIds: readonly [string, string],
): Promise<Map<string, ContractLinkValidationRow>> {
  const uniqueIds = [...new Set(contractIds.filter(Boolean))]
  if (uniqueIds.length === 0) return new Map()
  const params: unknown[] = [...uniqueIds]
  const idPlaceholders = uniqueIds.map((_, index) => `$${index + 1}`).join(', ')
  const clauses: string[] = [`lc.id in (${idPlaceholders})`]

  if (!isGlobalReader(actor)) {
    const ownerIds = visibleOwnerAuthUserIds(actor)
    if (ownerIds.length === 0) return new Map()
    const ownerStart = params.length + 1
    params.push(...ownerIds)
    const ownerPlaceholders = ownerIds.map((_, index) => `$${ownerStart + index}`).join(', ')
    clauses.push(`coalesce(td.owner_auth_user_id, lc.owner_auth_user_id) in (${ownerPlaceholders})`)
  }

  const hasFolioContracts = await safeCoreTableExists(queryable, 'folio', 'contracts')
  const folioJoin = hasFolioContracts ? ' left join folio.contracts fc on fc.id=lc.folio_contract_id' : ''
  if (hasFolioContracts) {
    clauses.push(`(fc.id is null or fc.status <> 'deleted')`)
  }

  const rows = (
    await queryable.query<
      QueryResultRow & {
        id: string
        direction: 'purchase' | 'sale' | 'other'
        deal_id: string | null
        status: LegalContract['status']
      }
    >(
      `select lc.id, lc.direction, lc.deal_id, lc.status
       from legal_contracts lc
       left join trade_deals td on td.id=lc.deal_id${folioJoin}
       where ${clauses.join(' and ')}`,
      params,
    )
  ).rows

  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        direction: row.direction,
        dealId: row.deal_id,
        status: row.status,
      },
    ]),
  )
}

export async function loadContracts(queryable: Queryable, actor: RicherActor, id?: string, dealId?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (id) {
    params.push(id)
    where += ` and lc.id=$${params.length}`
  }
  if (dealId) {
    params.push(dealId)
    where += ` and lc.deal_id=$${params.length}`
  }
  if (!isGlobalReader(actor)) {
    params.push(visibleOwnerAuthUserIds(actor))
    where += ` and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($${params.length}::text[])`
  }
  const hasFolioContracts = await safeCoreTableExists(queryable, 'folio', 'contracts')
  const folioJoin = hasFolioContracts ? ' left join folio.contracts fc on fc.id=lc.folio_contract_id' : ''
  if (hasFolioContracts) {
    where += ` and (fc.id is null or fc.status <> 'deleted')`
  }
  const rows = (await queryable.query<ContractRow>(`select lc.* from legal_contracts lc left join trade_deals td on td.id=lc.deal_id${folioJoin} ${where} order by lc.updated_at desc,lc.created_at desc`, params)).rows
  if (!rows.length) return []
  const revisions = (await queryable.query<ContractRevisionRow>('select * from legal_contract_revisions where contract_id=any($1::text[]) order by contract_id,revision_number', [rows.map(row => row.id)])).rows
  const folioReferences = await folioReferencesByOwner(queryable, 'legal_contract_revision', revisions.map(row => row.id))
  const contractProducts = (await queryable.query<{ contract_id: string; product_id: string }>('select contract_id,product_id from legal_contract_products where contract_id=any($1::text[]) order by contract_id,sort_order', [rows.map(row => row.id)])).rows
  const revisionProducts = revisions.length ? (await queryable.query<{ contract_revision_id: string; product_id: string }>('select contract_revision_id,product_id from legal_contract_revision_products where contract_revision_id=any($1::text[]) order by contract_revision_id,sort_order', [revisions.map(row => row.id)])).rows : []
  const costs = (
    await queryable.query<
      QueryResultRow & {
        id: string
        contract_revision_id: string
        label: string
        amount: string
      }
    >('select id,contract_revision_id,label,amount from direct_costs where contract_revision_id=any($1::text[]) order by created_at,id', [revisions.map(revision => revision.id)])
  ).rows
  const contractIds = rows.map(row => row.id)
  const hasContractLinesTable = await safeCoreTableExists(queryable, 'public', 'contract_lines')
  const lineRows = hasContractLinesTable
    ? (await queryable.query<QueryResultRow & {
        id: string; contract_id: string; product_id: string; quantity: string | null; quantity_unit: string | null
        unit_weight_kg: string | null; pricing_mode: 'unit_price' | 'total_amount'; unit_price: string | null
        total_amount: string | null; tax_rate?: string | null; tax_basis?: LegalContract['taxBasis']; trade_term?: LegalContract['tradeTerm']; price_basis?: LegalContract['priceBasis']; payment_days?: number | null; valid_from: string | null; valid_to: string | null; source_file_id: string | null
        change_reason: string; sort_order: number; created_at: Date; updated_at: Date
      }>(
        "select * from contract_lines where contract_id=any($1::text[]) and coalesce(change_reason, '') <> 'folio_line_removed_fk_retained' order by sort_order asc,created_at asc,id asc",
        [contractIds],
      )).rows
    : []
  const basisRows = (await queryable.query<ExecutionBasisRow>('select * from execution_bases where contract_id=any($1::text[]) order by created_at,id', [contractIds])).rows
  const basisIds = basisRows.map(row => row.id)
  const intervalRows = basisIds.length ? (await queryable.query<PriceIntervalRow>('select * from price_intervals where basis_id=any($1::text[]) or origin_draft_basis_id=any($1::text[]) order by created_at,id', [basisIds])).rows : []
  const legalEventRows = (await queryable.query<ContractLegalEventRow>('select * from contract_legal_events where contract_id=any($1::text[]) order by created_at,id', [contractIds])).rows
  const hasAmountDeletedAt = await hasDeletedAtColumn(queryable, 'contract_amount_items')
  const hasExecDeletedAt = await hasDeletedAtColumn(queryable, 'executions')
  const amountRows = (await queryable.query<ContractAmountItemRow>(`select * from contract_amount_items where contract_id=any($1::text[])${hasAmountDeletedAt ? ' and deleted_at is null' : ''} order by occurred_on,created_at,id`, [contractIds])).rows
  const mainDocumentContractIds = new Set((await queryable.query<{ contract_id: string }>('select contract_id from contract_document_heads where contract_id=any($1::text[])', [contractIds])).rows.map(row => row.contract_id))
  const consumedRows = basisIds.length ? (await queryable.query<{ basis_id: string; consumed_quantity: string }>(`
    select basis_id,sum(quantity)::text consumed_quantity from (
      select purchase_execution_basis_id basis_id,quantity from executions where purchase_execution_basis_id=any($1::text[])${hasExecDeletedAt ? ' and deleted_at is null' : ''}
      union all
      select sale_execution_basis_id basis_id,quantity from executions where sale_execution_basis_id=any($1::text[])${hasExecDeletedAt ? ' and deleted_at is null' : ''}
    ) consumed group by basis_id`, [basisIds])).rows : []
  const consumedByBasis = new Map(consumedRows.map(row => [row.basis_id, row.consumed_quantity]))
  const commercial = (value: ContractCommercialRow, revisionId?: string) => ({
    ownEntityId: value.own_entity_id,
    customerTitleId: value.customer_title_id,
    currency: value.currency,
    quantity: value.quantity != null ? String(value.quantity) : null,
    quantityUnit: value.quantity_unit,
    pricingMode: value.pricing_mode,
    unitPrice: value.unit_price != null ? String(value.unit_price) : null,
    totalAmount: value.total_amount != null ? String(value.total_amount) : null,
    taxBasis: value.tax_basis,
    taxRate: value.tax_rate != null ? String(value.tax_rate) : null,
    priceBasis: value.price_basis,
    tradeTerm: value.trade_term ?? null,
    paymentDays: value.payment_days != null ? Number(value.payment_days) : null,
    executionStartDate: toDateOnly(value.execution_start_date),
    executionEndDate: toDateOnly(value.execution_end_date),
    directCosts: revisionId
      ? costs
          .filter(cost => cost.contract_revision_id === revisionId)
          .map(cost => ({
            id: cost.id,
            label: cost.label,
            amount: DecimalValue.parse(String(cost.amount)).toString(2),
            allocationPolicy: 'quantity' as const
          }))
      : []
  })
  return rows.map((row): LegalContract => {
    const contractRevisions = revisions.filter(revision => revision.contract_id === row.id)
    const currentRevision = contractRevisions.find(revision => revision.revision_number === row.current_revision)
    const legalEvents = legalEventRows.filter(event => event.contract_id === row.id).map((event): ContractLegalEvent => ({
      id: event.id, contractId: event.contract_id, eventType: event.event_type, lastExecutableDate: toDateOnly(event.last_executable_date) ?? String(event.last_executable_date), reason: event.reason,
      evidenceDocumentId: event.evidence_document_id, createdByAuthUserId: event.created_by_auth_user_id, createdAt: nowIso(event.created_at),
    }))
    const amountItems = amountRows.filter(item => item.contract_id === row.id).map((item): ContractAmountItem => ({
      id: item.id, contractId: item.contract_id, partyId: item.party_id ?? null, ownEntityId: item.own_entity_id ?? null, dealId: item.deal_id ?? row.deal_id ?? null, fulfillmentLineId: item.fulfillment_line_id ?? null, legalEventId: item.legal_event_id, executionId: item.execution_id, settlementPeriodId: item.settlement_period_id,
      amountType: item.amount_type, financialEffect: item.financial_effect, amount: DecimalValue.parse(String(item.amount)).toString(2), currency: item.currency, occurredOn: toDateOnly(item.occurred_on) ?? String(item.occurred_on),
      expectedPaymentDate: toDateOnly(item.expected_payment_date), status: item.status, reason: item.reason, notes: item.notes, evidenceDocumentId: item.evidence_document_id,
      createdByAuthUserId: item.created_by_auth_user_id, createdAt: nowIso(item.created_at),
    }))
    const executionBases = basisRows.filter(basis => basis.contract_id === row.id).map((basis): ExecutionBasis => {
      const consumed = consumedByBasis.get(basis.id) ?? '0.000'
      const remaining = basis.quantity ? DecimalValue.parse(basis.quantity).subtract(DecimalValue.parse(consumed)).toString(3) : null
      const priceIntervals = intervalRows.filter(interval => interval.basis_id === basis.id).map((interval): PriceInterval => ({
        id: interval.id, basisId: interval.basis_id, originDraftBasisId: interval.origin_draft_basis_id, contractRevisionId: interval.contract_revision_id, sourceDocumentId: interval.source_document_id,
        startDate: interval.start_date, endDate: interval.end_date, currency: interval.currency, pricingMode: interval.pricing_mode, unitPrice: interval.unit_price, totalAmount: interval.total_amount,
        taxBasis: interval.tax_basis, taxRate: interval.tax_rate, priceBasis: interval.price_basis, paymentDays: interval.payment_days, directCosts: directCostsFromJson(interval.direct_costs),
        entryStatus: interval.entry_status, changeReason: interval.change_reason, createdByAuthUserId: interval.created_by_auth_user_id, createdAt: nowIso(interval.created_at),
      }))
      return {
        id: basis.id, contractId: basis.contract_id, basisNumber: basis.basis_number, sourceType: basis.source_type, sourceDocumentId: basis.source_document_id, contractRevisionId: basis.contract_revision_id,
        purpose: basis.purpose, targetBasisId: basis.target_basis_id, entryStatus: basis.entry_status, quantity: basis.quantity, quantityUnit: basis.quantity_unit, validFrom: basis.valid_from, validTo: basis.valid_to,
        consumedQuantity: DecimalValue.parse(consumed).toString(3), remainingQuantity: remaining, priceIntervals, createdByAuthUserId: basis.created_by_auth_user_id,
        completedAt: basis.completed_at ? nowIso(basis.completed_at) : null, createdAt: nowIso(basis.created_at), updatedAt: nowIso(basis.updated_at),
      }
    })
    const lines: ContractLine[] = lineRows.filter(line => line.contract_id === row.id).map(line => {
      const extLine = line as Record<string, unknown>
      return {
        id: line.id,
        contractId: line.contract_id,
        productId: line.product_id,
        folioContractProductId: typeof extLine.folio_contract_product_id === 'string' ? extLine.folio_contract_product_id : null,
        tierIndex: extLine.tier_index != null ? Number(extLine.tier_index) : 0,
        tierLabel: typeof extLine.tier_label === 'string' ? extLine.tier_label : null,
        ratioPercent: extLine.ratio_percent != null ? String(extLine.ratio_percent) : null,
        quantity: line.quantity != null ? String(line.quantity) : null,
        quantityUnit: line.quantity_unit,
        unitWeightKg: line.unit_weight_kg != null ? String(line.unit_weight_kg) : null,
        pricingMode: line.pricing_mode,
        unitPrice: line.unit_price != null ? String(line.unit_price) : null,
        totalAmount: line.total_amount != null ? String(line.total_amount) : null,
        taxRate: line.tax_rate != null ? String(line.tax_rate) : null,
        taxBasis: line.tax_basis ?? null,
        tradeTerm: line.trade_term ?? null,
        priceBasis: line.price_basis ?? null,
        paymentDays: line.payment_days != null ? Number(line.payment_days) : null,
        validFrom: toDateOnly(line.valid_from),
        validTo: toDateOnly(line.valid_to),
        sourceFileId: line.source_file_id,
        changeReason: line.change_reason ?? '',
        sortOrder: Number(line.sort_order),
        createdAt: nowIso(line.created_at),
        updatedAt: nowIso(line.updated_at),
      }
    })
    const extRow = row as Record<string, unknown>
    const contract = {
      id: row.id,
      dealId: row.deal_id ?? null,
      parentContractId: typeof extRow.parent_contract_id === 'string' ? extRow.parent_contract_id : null,
      addendumMode: (extRow.addendum_mode === 'incremental' || extRow.addendum_mode === 'override' ? extRow.addendum_mode : null) as LegalContract['addendumMode'],
      effectiveBoundaryDate: toDateOnly(extRow.effective_boundary_date as string | Date | null | undefined),
      settlementCycle: (typeof extRow.settlement_cycle === 'string' ? extRow.settlement_cycle : null) as LegalContract['settlementCycle'],
      reconciliationDay: extRow.reconciliation_day != null ? Number(extRow.reconciliation_day) : null,
      reconciliationDaySecondary: extRow.reconciliation_day_secondary != null ? Number(extRow.reconciliation_day_secondary) : null,
      paymentAnchor: (typeof extRow.payment_anchor === 'string' ? extRow.payment_anchor : null) as LegalContract['paymentAnchor'],
      productIds: contractProducts.filter(item => item.contract_id === row.id).map(item => item.product_id),
      lines,
      direction: row.direction,
      folioContractKind: row.folio_contract_kind ?? null,
      contractStructure: row.contract_structure,
      documentNature: row.document_nature ?? (row.contract_structure === 'framework' ? 'framework' : 'formal'),
      title: row.title ?? null,
      ownerAuthUserId: row.owner_auth_user_id,
      ...commercial(row, currentRevision?.id),
      partyId: row.party_id,
      contractNumber: row.contract_number,
      folioContractId: (row as ContractRow & { folio_contract_id?: string | null }).folio_contract_id ?? null,
      folioCode: (row as ContractRow & { folio_code?: string | null }).folio_code ?? null,
      quotaDeductionBasis: (row.quota_deduction_basis as QuotaDeductionBasis | null | undefined) ?? 'auto_direction',
      signedDate: toDateOnly(row.signed_date),
      effectiveDate: toDateOnly(row.effective_date),
      expiryDate: toDateOnly(row.expiry_date),
      status: row.status,
      currentRevision: row.current_revision,
      createdAt: nowIso(row.created_at),
      updatedAt: nowIso(row.updated_at),
      revisions: contractRevisions.map(revision => ({
        id: revision.id,
        contractId: row.id,
        productIds: revisionProducts.filter(item => item.contract_revision_id === revision.id).map(item => item.product_id),
        revisionNumber: revision.revision_number,
        amendmentType: revision.amendment_type,
        changeReason: revision.change_reason,
        contractNumber: revision.contract_number,
        ...commercial(revision, revision.id),
        partyId: revision.party_id ?? row.party_id,
        signedDate: toDateOnly(revision.signed_date),
        effectiveDate: toDateOnly(revision.effective_date),
        expiryDate: toDateOnly(revision.expiry_date),
        status: revision.status,
        createdByAuthUserId: revision.created_by_auth_user_id,
        createdAt: nowIso(revision.created_at),
        ...(folioReferences.get(revision.id)?.length ? { folioReferences: folioReferences.get(revision.id) } : {}),
      })),
      legalEvents,
      executionBases,
      amountItems,
    }
    return { ...contract, ...deriveContractLifecycle(contract, { hasCurrentMainDocument: mainDocumentContractIds.has(row.id), legalEvents, executionBases }) }
  })
}


export async function loadContractLinks(queryable: Queryable, actor: RicherActor, dealId?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (dealId) {
    params.push(dealId)
    where += ` and cl.deal_id=$${params.length}`
  }
  if (!isGlobalReader(actor)) {
    params.push(visibleOwnerAuthUserIds(actor))
    where += ` and td.owner_auth_user_id=any($${params.length}::text[])`
  }
  const rows = (await queryable.query<QueryResultRow & {
    id: string
    deal_id: string
    purchase_contract_id: string
    sale_contract_id: string
    created_by_auth_user_id: string
    created_at: Date
  }>(`select cl.* from contract_links cl join trade_deals td on td.id=cl.deal_id ${where} order by cl.created_at desc,cl.id`, params)).rows
  return rows.map((row): ContractLink => ({
    id: row.id,
    dealId: row.deal_id,
    purchaseContractId: row.purchase_contract_id,
    saleContractId: row.sale_contract_id,
    createdByAuthUserId: row.created_by_auth_user_id,
    createdAt: nowIso(row.created_at),
  }))
}


export type OtherCostItemRow = QueryResultRow & {
  id: string; contract_id: string | null; contract_link_id: string | null; deal_id: string | null; purchase_contract_id: string | null; sale_contract_id: string | null
  cost_type: OtherCostItem['costType']; label: string; currency: Currency; period_start: string | null; period_end: string | null
  expected_payment_date: string | null; notes: string; created_by_auth_user_id: string; created_at: Date; updated_at: Date
}

export type OtherCostEntryRow = QueryResultRow & {
  id: string; cost_item_id: string; entry_type: OtherCostEntry['entryType']; amount: string; occurred_on: string
  evidence_document_id: string | null; notes: string; created_by_auth_user_id: string; created_at: Date
}


export async function loadOtherCosts(queryable: Queryable, actor: RicherActor, filters: { dealId?: string; contractId?: string; contractLinkId?: string; id?: string } = {}) {
  const itemCols = await safeCoreTableColumns(queryable, 'public', 'other_cost_items')
  const entryCols = await safeCoreTableColumns(queryable, 'public', 'other_cost_entries')
  const hasOrderAllocs = await safeCoreTableExists(queryable, 'public', 'other_cost_order_allocations')
  const hasLedger = await safeCoreTableExists(queryable, 'public', 'other_cost_allocation_ledger')
  const hasCostContracts = await safeCoreTableExists(queryable, 'public', 'other_cost_contracts')

  const params: unknown[] = []
  const clauses: string[] = []
  if (itemCols.has('deleted_at')) {
    clauses.push('oci.deleted_at is null')
  }
  if (filters.dealId) {
    params.push(filters.dealId)
    clauses.push(`(lc_direct.deal_id=$${params.length} or oci.deal_id=$${params.length} or cl.deal_id=$${params.length}${hasOrderAllocs ? ` or exists(select 1 from other_cost_order_allocations oca join executions ex_a on ex_a.id=oca.legacy_execution_id where oca.cost_item_id=oci.id and ex_a.deal_id=$${params.length})` : ''})`)
  }
  if (filters.contractId) {
    params.push(filters.contractId)
    clauses.push(`(oci.contract_id=$${params.length}${hasCostContracts ? ` or exists(select 1 from other_cost_contracts occ where occ.cost_item_id=oci.id and occ.legal_contract_id=$${params.length})` : ''})`)
  }
  if (filters.contractLinkId) {
    params.push(filters.contractLinkId)
    clauses.push(`oci.contract_link_id=$${params.length}`)
  }
  if (filters.id) {
    params.push(filters.id)
    clauses.push(`oci.id=$${params.length}`)
  }
  const visibleOwners = !isGlobalReader(actor) ? visibleOwnerAuthUserIds(actor) : null
  if (visibleOwners) {
    params.push(visibleOwners)
    const p = `$${params.length}::text[]`
    const allocOwnerClause = hasOrderAllocs
      ? ` or exists(select 1 from other_cost_order_allocations oca left join executions ex_a on ex_a.id=oca.legacy_execution_id left join trade_deals td_a on td_a.id=ex_a.deal_id left join legal_contracts lc_as on lc_as.id=ex_a.sale_contract_id left join legal_contracts lc_ap on lc_ap.id=ex_a.purchase_contract_id where oca.cost_item_id=oci.id and coalesce(td_a.owner_auth_user_id, lc_as.owner_auth_user_id, lc_ap.owner_auth_user_id)=any(${p}))`
      : ''
    const contractMapOwnerClause = hasCostContracts
      ? ` or exists(select 1 from other_cost_contracts occ join legal_contracts lc_m on lc_m.id=occ.legal_contract_id left join trade_deals td_m on td_m.id=lc_m.deal_id where occ.cost_item_id=oci.id and coalesce(td_m.owner_auth_user_id, lc_m.owner_auth_user_id)=any(${p}))`
      : ''
    clauses.push(`(coalesce(td_contract.owner_auth_user_id, lc_direct.owner_auth_user_id, td_direct.owner_auth_user_id, td_link.owner_auth_user_id)=any(${p})${allocOwnerClause}${contractMapOwnerClause})`)
  }
  const where = clauses.length ? `where ${clauses.join(' and ')}` : ''
  const items = (await queryable.query<OtherCostItemRow & Record<string, unknown>>(
    `select oci.id,oci.contract_id,oci.contract_link_id,coalesce(lc_direct.deal_id,oci.deal_id,cl.deal_id) as deal_id,cl.purchase_contract_id,cl.sale_contract_id,
            oci.cost_type,oci.label,oci.currency,oci.period_start,oci.period_end,oci.expected_payment_date,oci.notes,
            oci.created_by_auth_user_id,oci.created_at,oci.updated_at
            ${itemCols.has('code') ? ',oci.code' : ''}
            ${itemCols.has('reference_no') ? ',oci.reference_no' : ''}
            ${itemCols.has('allocation_scope') ? ',oci.allocation_scope' : ''}
            ${itemCols.has('allocation_basis') ? ',oci.allocation_basis' : ''}
            ${itemCols.has('borne_by') ? ',oci.borne_by' : ''}
            ${itemCols.has('own_entity_id') ? ',oci.own_entity_id' : ''}
            ${itemCols.has('payee_party_id') ? ',oci.payee_party_id' : ''}
            ${itemCols.has('gross_amount') ? ',oci.gross_amount' : ''}
            ${itemCols.has('external_shared_tonnage') ? ',oci.external_shared_tonnage' : ''}
            ${itemCols.has('external_shared_amount') ? ',oci.external_shared_amount' : ''}
            ${itemCols.has('external_tonnage_note') ? ',oci.external_tonnage_note' : ''}
            ${itemCols.has('legacy_freight_order_id') ? ',oci.legacy_freight_order_id' : ''}
            ${itemCols.has('legacy_vehicle_group_id') ? ',oci.legacy_vehicle_group_id' : ''}
            ${itemCols.has('legacy_execution_id') ? ',oci.legacy_execution_id' : ''}
     from other_cost_items oci
     left join legal_contracts lc_direct on lc_direct.id=oci.contract_id
     left join trade_deals td_contract on td_contract.id=lc_direct.deal_id
     left join contract_links cl on cl.id=oci.contract_link_id
     left join trade_deals td_direct on td_direct.id=oci.deal_id
     left join trade_deals td_link on td_link.id=cl.deal_id
     ${where} order by oci.created_at desc,oci.id`,
    params,
  )).rows
  if (!items.length) return []
  const itemIds = items.map(item => item.id)
  const entries = (await queryable.query<OtherCostEntryRow & Record<string, unknown>>(
    `select id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,created_at
            ${entryCols.has('source_statement_id') ? ',source_statement_id' : ''}
            ${entryCols.has('source_statement_revision') ? ',source_statement_revision' : ''}
            ${entryCols.has('reversal_of_entry_id') ? ',reversal_of_entry_id' : ''}
            ${entryCols.has('idempotency_key') ? ',idempotency_key' : ''}
     from other_cost_entries
     where cost_item_id=any($1::text[])
     order by created_at,id`,
    [itemIds],
  )).rows

  const allocsByCost = new Map<string, NonNullable<OtherCostItem['orderAllocations']>>()
  if (hasOrderAllocs) {
    const visibleOwnerSet = visibleOwners ? new Set(visibleOwners) : null
    const allocRows = (await queryable.query<QueryResultRow>(
      `select oca.id,oca.cost_item_id,oca.dispatch_batch_id,oca.fulfillment_line_id,oca.legacy_execution_id,
              oca.weight_ton,oca.weight_source,oca.allocated_amount,oca.is_manual_override,
              coalesce(td_a.owner_auth_user_id, lc_as.owner_auth_user_id, lc_ap.owner_auth_user_id) as owner_auth_user_id
       from other_cost_order_allocations oca
       left join executions ex_a on ex_a.id=oca.legacy_execution_id
       left join trade_deals td_a on td_a.id=ex_a.deal_id
       left join legal_contracts lc_as on lc_as.id=ex_a.sale_contract_id
       left join legal_contracts lc_ap on lc_ap.id=ex_a.purchase_contract_id
       where oca.cost_item_id=any($1::text[])
       order by oca.id`,
      [itemIds],
    )).rows
    for (const r of allocRows) {
      if (visibleOwnerSet && (!r.owner_auth_user_id || !visibleOwnerSet.has(String(r.owner_auth_user_id)))) continue
      const list = allocsByCost.get(String(r.cost_item_id)) ?? []
      list.push({
        id: String(r.id),
        costItemId: String(r.cost_item_id),
        dispatchBatchId: r.dispatch_batch_id ? String(r.dispatch_batch_id) : null,
        fulfillmentLineId: r.fulfillment_line_id ? String(r.fulfillment_line_id) : null,
        legacyExecutionId: r.legacy_execution_id ? String(r.legacy_execution_id) : null,
        weightTon: r.weight_ton != null ? String(r.weight_ton) : null,
        weightSource: String(r.weight_source ?? 'manual'),
        allocatedAmount: String(r.allocated_amount),
        isManualOverride: Boolean(r.is_manual_override),
      })
      allocsByCost.set(String(r.cost_item_id), list)
    }
  }

  const ledgerByCost = new Map<string, NonNullable<OtherCostItem['allocationLedgerEntries']>>()
  if (hasLedger) {
    const visibleOwnerSet = visibleOwners ? new Set(visibleOwners) : null
    const ledgerRows = (await queryable.query<QueryResultRow>(
      `select l.id,l.cost_item_id,l.target_key,l.dispatch_batch_id,l.fulfillment_line_id,l.execution_id,l.deal_id,
              l.currency,l.effective_month,l.delta_amount,l.entry_kind,l.source_entry_id,
              l.source_statement_id,l.source_statement_revision,l.idempotency_key,l.created_at,
              coalesce(td_l.owner_auth_user_id, td_ex.owner_auth_user_id, lc_s.owner_auth_user_id, lc_p.owner_auth_user_id) as owner_auth_user_id
       from other_cost_allocation_ledger l
       left join trade_deals td_l on td_l.id=l.deal_id
       left join executions ex on ex.id=l.execution_id
       left join trade_deals td_ex on td_ex.id=ex.deal_id
       left join legal_contracts lc_s on lc_s.id=ex.sale_contract_id
       left join legal_contracts lc_p on lc_p.id=ex.purchase_contract_id
       where l.cost_item_id=any($1::text[])
       order by l.created_at,l.id`,
      [itemIds],
    )).rows
    for (const r of ledgerRows) {
      if (visibleOwnerSet && (!r.owner_auth_user_id || !visibleOwnerSet.has(String(r.owner_auth_user_id)))) continue
      const list = ledgerByCost.get(String(r.cost_item_id)) ?? []
      list.push({
        id: String(r.id),
        costItemId: String(r.cost_item_id),
        targetKey: String(r.target_key),
        dispatchBatchId: r.dispatch_batch_id ? String(r.dispatch_batch_id) : null,
        fulfillmentLineId: r.fulfillment_line_id ? String(r.fulfillment_line_id) : null,
        executionId: r.execution_id ? String(r.execution_id) : null,
        dealId: r.deal_id ? String(r.deal_id) : null,
        currency: r.currency as OtherCostItem['currency'],
        effectiveMonth: String(r.effective_month),
        deltaAmount: String(r.delta_amount),
        entryKind: r.entry_kind as NonNullable<OtherCostItem['allocationLedgerEntries']>[number]['entryKind'],
        sourceEntryId: r.source_entry_id ? String(r.source_entry_id) : null,
        sourceStatementId: r.source_statement_id ? String(r.source_statement_id) : null,
        sourceStatementRevision: r.source_statement_revision != null ? Number(r.source_statement_revision) : null,
        idempotencyKey: String(r.idempotency_key),
        createdAt: nowIso(r.created_at as Date),
      })
      ledgerByCost.set(String(r.cost_item_id), list)
    }
  }

  const contractsByCost = new Map<string, string[]>()
  if (hasCostContracts) {
    const cRows = (await queryable.query<QueryResultRow & { cost_item_id: string; legal_contract_id: string | null }>(
      `select cost_item_id, legal_contract_id from other_cost_contracts where cost_item_id=any($1::text[]) and legal_contract_id is not null`,
      [itemIds],
    )).rows
    for (const r of cRows) {
      if (!r.legal_contract_id) continue
      const list = contractsByCost.get(r.cost_item_id) ?? []
      list.push(r.legal_contract_id)
      contractsByCost.set(r.cost_item_id, list)
    }
  }

  return items.map((item) => withOtherCostAmounts({
    id: item.id,
    code: item.code ? String(item.code) : null,
    referenceNo: item.reference_no ? String(item.reference_no) : null,
    contractId: item.contract_id,
    contractLinkId: item.contract_link_id,
    dealId: item.deal_id,
    purchaseContractId: item.purchase_contract_id,
    saleContractId: item.sale_contract_id,
    costType: item.cost_type,
    label: item.label,
    currency: item.currency,
    allocationScope: (item.allocation_scope === 'order_allocated' ? 'order_allocated' : 'contract_only') as OtherCostItem['allocationScope'],
    allocationBasis: item.allocation_basis ? (String(item.allocation_basis) as OtherCostItem['allocationBasis']) : null,
    borneBy: (item.borne_by === 'supplier' || item.borne_by === 'customer' ? item.borne_by : 'company') as OtherCostItem['borneBy'],
    ownEntityId: item.own_entity_id ? String(item.own_entity_id) : null,
    payeePartyId: item.payee_party_id ? String(item.payee_party_id) : null,
    grossAmount: item.gross_amount != null ? String(item.gross_amount) : null,
    externalSharedTonnage: item.external_shared_tonnage != null ? String(item.external_shared_tonnage) : null,
    externalSharedAmount: item.external_shared_amount != null ? String(item.external_shared_amount) : null,
    externalTonnageNote: item.external_tonnage_note ? String(item.external_tonnage_note) : null,
    legacyFreightOrderId: item.legacy_freight_order_id ? String(item.legacy_freight_order_id) : null,
    legacyVehicleGroupId: item.legacy_vehicle_group_id ? String(item.legacy_vehicle_group_id) : null,
    legacyExecutionId: item.legacy_execution_id ? String(item.legacy_execution_id) : null,
    periodStart: toDateOnly(item.period_start),
    periodEnd: toDateOnly(item.period_end),
    expectedPaymentDate: toDateOnly(item.expected_payment_date),
    notes: item.notes,
    createdByAuthUserId: item.created_by_auth_user_id,
    createdAt: nowIso(item.created_at),
    updatedAt: nowIso(item.updated_at),
    orderAllocations: allocsByCost.get(item.id) ?? [],
    allocationLedgerEntries: ledgerByCost.get(item.id) ?? [],
    contractIds: contractsByCost.get(item.id) ?? (item.contract_id ? [item.contract_id] : []),
    entries: entries.filter(entry => entry.cost_item_id === item.id).map((entry): OtherCostEntry => ({
      id: entry.id,
      costItemId: entry.cost_item_id,
      entryType: entry.entry_type,
      amount: String(entry.amount),
      occurredOn: toDateOnly(entry.occurred_on) ?? String(entry.occurred_on),
      evidenceDocumentId: entry.evidence_document_id,
      sourceStatementId: entry.source_statement_id ? String(entry.source_statement_id) : null,
      sourceStatementRevision: entry.source_statement_revision != null ? Number(entry.source_statement_revision) : null,
      reversalOfEntryId: entry.reversal_of_entry_id ? String(entry.reversal_of_entry_id) : null,
      idempotencyKey: entry.idempotency_key ? String(entry.idempotency_key) : null,
      notes: entry.notes,
      createdByAuthUserId: entry.created_by_auth_user_id,
      createdAt: nowIso(entry.created_at),
    })),
  }))
}


export async function loadDeals(queryable: Queryable, actor: RicherActor, id?: string) {
  const params: unknown[] = id ? [id] : []
  let where = id ? ' where td.id=$1' : ' where true'
  if (!isGlobalReader(actor)) {
    params.push(visibleOwnerAuthUserIds(actor))
    where += ` and td.owner_auth_user_id=any($${params.length}::text[])`
  }
  const deals = (await queryable.query<DealRow>(`select td.*,c.name category,p.name product_name,cg.name customer_group_name,bp.name business_portfolio_name,customer.name customer_name from trade_deals td left join categories c on c.id=td.category_id left join products p on p.id=td.product_id left join customer_groups cg on cg.id=td.customer_group_id left join business_portfolios bp on bp.id=td.business_portfolio_id left join parties customer on customer.id=td.customer_party_id${where} order by td.created_at desc`, params)).rows
  if (deals.length === 0) return []
  const ids = deals.map(deal => deal.id)
  const folioReferences = await folioReferencesByOwner(queryable, 'trade_deal', ids)
  const terms = (await queryable.query<TermsRow>('select * from deal_terms_versions where deal_id=any($1::text[]) order by deal_id,version', [ids])).rows
  const termIds = terms.map(term => term.id)
  const legs = termIds.length ? (await queryable.query<LegRow>('select * from deal_leg_terms where terms_version_id=any($1::text[]) order by direction', [termIds])).rows : []
  const costs = termIds.length ? (await queryable.query<CostRow>('select * from direct_costs where terms_version_id=any($1::text[]) order by created_at,id', [termIds])).rows : []
  return mapDealRows(deals, terms, legs, costs, folioReferences)
}


export type ExecutionRow = QueryResultRow & {
  id: string
  deal_id: string | null
  terms_version: number | null
  purchase_contract_id: string | null
  sale_contract_id: string | null
  purchase_contract_revision_id: string | null
  sale_contract_revision_id: string | null
  purchase_execution_basis_id: string | null
  sale_execution_basis_id: string | null
  purchase_price_interval_id: string | null
  sale_price_interval_id: string | null
  pacta_sync_key?: string | null
  pacta_fulfillment_line_id?: string | null
  pacta_purchase_allocation_id?: string | null
  pacta_sale_allocation_id?: string | null
  pacta_vehicle_group_id?: string | null
  pacta_batch_code?: string | null
  pacta_vehicle_group_code?: string | null
  product_id?: string | null
  purchase_contract_line_id?: string | null
  sale_contract_line_id?: string | null
  ordered_quantity?: string | null
  pickup_quantity?: string | null
  received_quantity?: string | null
  quantity_unit?: string | null
  unit_weight_kg?: string | null
  settlement_qty_status?: SettlementQtyStatus | null
  pickup_date?: Date | string | null
  arrival_date?: Date | string | null
  actual_received_date?: Date | string | null
  variance_quantity?: string | null
  variance_reason?: string | null
  variance_resolved_amount_item_id?: string | null
  execution_date: Date | string
  quantity: string
  reference: string
  status: 'posted'
  created_by_auth_user_id: string
  created_at: Date
}

type ProfitSnapshotRow = QueryResultRow & {
  id: string
  execution_id: string
  revision: number
  policy_version: string
  terms_version: number | null
  tax_basis: ProfitSnapshot['taxBasis']
  quantity: string
  revenue_amount: string
  purchase_cost_amount: string
  freight_cost_amount: string
  allocated_direct_cost_amount: string
  contribution_margin_amount: string
  contribution_margin_rate: string
  input_hash: string
  created_at: Date | string
}

export async function loadExecutions(queryable: Queryable, actor: RicherActor, dealId?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (dealId) {
    params.push(dealId)
    where += ` and e.deal_id=$${params.length}`
  }
  if (!isGlobalReader(actor)) {
    params.push(visibleOwnerAuthUserIds(actor))
    where += ` and coalesce(td.owner_auth_user_id, plc.owner_auth_user_id, slc.owner_auth_user_id, e.created_by_auth_user_id)=any($${params.length}::text[])`
  }
  const hasExecDeletedAt = await hasDeletedAtColumn(queryable, 'executions')
  const rows = (
    await queryable.query<ExecutionRow>(
      `select e.*, dtv.version terms_version
    from executions e
    left join trade_deals td on td.id=e.deal_id
    left join legal_contracts plc on plc.id=e.purchase_contract_id
    left join legal_contracts slc on slc.id=e.sale_contract_id
    left join deal_terms_versions dtv on dtv.id=e.terms_version_id
    ${where}${hasExecDeletedAt ? ' and e.deleted_at is null' : ''} order by e.execution_date desc,e.created_at desc`,
      params
    )
  ).rows
  if (!rows.length) return []
  const snapshotRows = (
    await queryable.query<ProfitSnapshotRow>(
      `select ps.id, ps.execution_id, ps.revision, ps.policy_version, ps.terms_version, ps.tax_basis,
              ps.quantity::text as quantity,
              ps.revenue_amount::text as revenue_amount,
              ps.purchase_cost_amount::text as purchase_cost_amount,
              ps.freight_cost_amount::text as freight_cost_amount,
              ps.allocated_direct_cost_amount::text as allocated_direct_cost_amount,
              ps.contribution_margin_amount::text as contribution_margin_amount,
              ps.contribution_margin_rate::text as contribution_margin_rate,
              ps.input_hash, ps.created_at
       from profit_snapshots ps
       where ps.execution_id=any($1::text[])
       order by ps.execution_id, ps.revision desc`,
      [rows.map(row => row.id)]
    )
  ).rows
  const latestSnapshotByExecId = new Map<string, ProfitSnapshotRow>()
  for (const ps of snapshotRows) {
    if (!latestSnapshotByExecId.has(ps.execution_id)) {
      latestSnapshotByExecId.set(ps.execution_id, ps)
    }
  }
  return rows.flatMap((row): Execution[] => {
    const ps = latestSnapshotByExecId.get(row.id)
    if (!ps) return []
    const fmtDec = (value: string | number | null | undefined, scale: number) =>
      value == null ? null : DecimalValue.parse(String(value)).toString(scale)
    const snapshot: ProfitSnapshot = {
      id: ps.id,
      executionId: row.id,
      dealId: row.deal_id ?? null,
      termsVersion: ps.terms_version,
      revision: Number(ps.revision),
      policyVersion: ps.policy_version,
      taxBasis: ps.tax_basis,
      quantity: fmtDec(ps.quantity, 3)!,
      revenueAmount: fmtDec(ps.revenue_amount, 2)!,
      purchaseCostAmount: fmtDec(ps.purchase_cost_amount, 2)!,
      freightCostAmount: fmtDec(ps.freight_cost_amount, 2)!,
      allocatedDirectCostAmount: fmtDec(ps.allocated_direct_cost_amount, 2)!,
      contributionMarginAmount: fmtDec(ps.contribution_margin_amount, 2)!,
      contributionMarginRate: fmtDec(ps.contribution_margin_rate, 2)!,
      inputHash: ps.input_hash,
      createdAt: nowIso(ps.created_at),
    }
    return [{
      id: row.id,
      dealId: row.deal_id ?? null,
      termsVersion: row.terms_version ?? snapshot.termsVersion,
      purchaseContractId: row.purchase_contract_id,
      saleContractId: row.sale_contract_id,
      purchaseContractRevisionId: row.purchase_contract_revision_id,
      saleContractRevisionId: row.sale_contract_revision_id,
      purchaseExecutionBasisId: row.purchase_execution_basis_id,
      saleExecutionBasisId: row.sale_execution_basis_id,
      purchasePriceIntervalId: row.purchase_price_interval_id,
      salePriceIntervalId: row.sale_price_interval_id,
      ...(() => {
        const extExec = row as Record<string, unknown>
        return {
          ...(extExec.purchase_fulfillment_role ? { purchaseFulfillmentRole: extExec.purchase_fulfillment_role as Execution['purchaseFulfillmentRole'] } : {}),
          ...(extExec.cost_source_mode ? { costSourceMode: extExec.cost_source_mode as Execution['costSourceMode'] } : {}),
          ...(extExec.explicit_fx_rate != null ? { explicitFxRate: String(extExec.explicit_fx_rate) } : {}),
          ...(typeof extExec.target_warehouse_folio_id === 'string' ? { targetWarehouseFolioId: extExec.target_warehouse_folio_id } : {}),
          ...(extExec.frozen_purchase_payment_days != null ? { frozenPurchasePaymentDays: Number(extExec.frozen_purchase_payment_days) } : {}),
          ...(extExec.frozen_sale_payment_days != null ? { frozenSalePaymentDays: Number(extExec.frozen_sale_payment_days) } : {}),
          ...(extExec.frozen_purchase_settlement_json ? { frozenPurchaseSettlementJson: extExec.frozen_purchase_settlement_json as Record<string, unknown> } : {}),
          ...(extExec.frozen_sale_settlement_json ? { frozenSaleSettlementJson: extExec.frozen_sale_settlement_json as Record<string, unknown> } : {}),
          ...(extExec.frozen_purchase_unit_price != null ? { frozenPurchaseUnitPrice: String(extExec.frozen_purchase_unit_price) } : {}),
          ...(extExec.frozen_sale_unit_price != null ? { frozenSaleUnitPrice: String(extExec.frozen_sale_unit_price) } : {}),
          ...(typeof extExec.override_retroactive_addendum_id === 'string' ? { overrideRetroactiveAddendumId: extExec.override_retroactive_addendum_id } : {}),
          ...(extExec.override_retroactive_authorized_at != null
            ? {
                overrideRetroactiveAuthorizedAt:
                  extExec.override_retroactive_authorized_at instanceof Date
                    ? extExec.override_retroactive_authorized_at.toISOString()
                    : String(extExec.override_retroactive_authorized_at),
              }
            : {}),
        }
      })(),
      ...(row.pacta_sync_key ? {
        pactaSyncKey: row.pacta_sync_key,
        pactaFulfillmentLineId: row.pacta_fulfillment_line_id ?? null,
        pactaPurchaseAllocationId: row.pacta_purchase_allocation_id ?? null,
        pactaSaleAllocationId: row.pacta_sale_allocation_id ?? null,
        pactaVehicleGroupId: row.pacta_vehicle_group_id ?? null,
        pactaBatchCode: row.pacta_batch_code ?? null,
        pactaVehicleGroupCode: row.pacta_vehicle_group_code ?? null,
        productId: row.product_id ?? null,
        purchaseContractLineId: row.purchase_contract_line_id ?? null,
        saleContractLineId: row.sale_contract_line_id ?? null,
        orderedQuantity: fmtDec(row.ordered_quantity, 3),
        pickupQuantity: fmtDec(row.pickup_quantity, 3),
        receivedQuantity: fmtDec(row.received_quantity, 3),
        quantityUnit: row.quantity_unit ?? null,
        unitWeightKg: fmtDec(row.unit_weight_kg, 4),
        settlementQtyStatus: row.settlement_qty_status ?? null,
        pickupDate: toDateOnly(row.pickup_date),
        arrivalDate: toDateOnly(row.arrival_date),
        actualReceivedDate: toDateOnly(row.actual_received_date),
        varianceQuantity: fmtDec(row.variance_quantity, 3),
        varianceReason: row.variance_reason ?? null,
        varianceResolvedAmountItemId: row.variance_resolved_amount_item_id ?? null,
      } : {}),
      executionDate: toDateOnly(row.execution_date) ?? String(row.execution_date),
      quantity: fmtDec(row.quantity, 3)!,
      reference: row.reference,
      status: row.status,
      createdByAuthUserId: row.created_by_auth_user_id,
      createdAt: nowIso(row.created_at),
      profitSnapshot: snapshot,
    }]
  })
}


export async function insertSnapshot(client: Queryable, snapshot: ProfitSnapshot) {
  await client.query(
    `insert into profit_snapshots(id,execution_id,revision,policy_version,terms_version,tax_basis,quantity,revenue_amount,purchase_cost_amount,freight_cost_amount,allocated_direct_cost_amount,contribution_margin_amount,contribution_margin_rate,input_hash,created_at)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [snapshot.id, snapshot.executionId, snapshot.revision, snapshot.policyVersion, snapshot.termsVersion, snapshot.taxBasis, snapshot.quantity, snapshot.revenueAmount, snapshot.purchaseCostAmount, snapshot.freightCostAmount, snapshot.allocatedDirectCostAmount, snapshot.contributionMarginAmount, snapshot.contributionMarginRate, snapshot.inputHash, snapshot.createdAt]
  )
}


export async function hasDeletedAtColumn(queryable: Queryable, tableName: string): Promise<boolean> {
  try {
    const cols = await safeCoreTableColumns(queryable, 'public', tableName)
    return cols.has('deleted_at')
  } catch {
    return false
  }
}

export async function withTransaction<T>(pool: Pool | PoolClient, operation: (client: PoolClient) => Promise<T>) {
  if ('release' in pool) return operation(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query("set local statement_timeout='10s'")
    const result = await operation(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}
