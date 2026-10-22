import { createHash, randomUUID } from 'node:crypto'
import pg, { type Pool, type PoolClient, type QueryResultRow } from 'pg'

import type { BusinessPortfolioInput, ConfirmSettlementInput, ContractEvidenceDocumentInput, ContractMainDocumentInput, CreateContractAmountItemInput, CreateContractLegalEventInput, CreateContractLinkInput, CreateExecutionInput, CreateFreightInput, CreateLegalContractInput, CreateOtherCostInput, CreatePartyInput, CreateProductInput, CreateSettlementPeriodInput, CreateTradeDealInput, CustomerGroupBusinessSettingsInput, CustomerGroupInput, CustomerTitleInput, ExecutionBasisInput, InsertDocumentInput, OwnEntityBusinessSettingsInput, OwnEntityInput, PartyBusinessSettingsInput, ProductBusinessSettingsInput, ReconcileOtherCostInput, ReviseLegalContractInput, RicherBusinessRepository, UpdateBusinessPortfolioInput, UpdateDraftLegalContractInput, UpdatePartyInput, UpdateProductInput, UpdateTradeDealInput } from './businessRepository.js'
import type { AuditEvent, BusinessPortfolio, Category, ContractAmountItem, ContractLegalEvent, ContractLink, ContributionFilters, ContributionReport, CreateVerifiedProfitDeclarationInput, Currency, CustomerGroup, CustomerTitle, Execution, ExecutionBasis, FolioReferenceSnapshot, FreightOrder, LegalContract, OtherCostEntry, OtherCostItem, OwnEntity, Party, PriceInterval, Product, ReportingFilters, ReportingSummary, RicherActor, RicherDocument, SettlementDirection, SettlementPeriod, TradeDeal, VerifiedProfitDeclaration, VerifiedProfitReview } from './domain.js'
import { assertContractExecutableOn, deriveContractLifecycle, priceIntervalAppliesOn } from './contractLifecycle.js'
import { allocateMoneyByWeights, DecimalValue, sumDecimals } from './decimal.js'
import { HttpError } from './httpError.js'
import { permissionDebugAuditRow } from './permissionDebugContext.js'
import { calculateProfitSnapshot, type ProfitSnapshot, type ProfitSnapshotInput } from './profit.js'
import { decimalString } from './validation.js'
import { dealCodePrefix, nextDealCode } from './dealCode.js'
import { nextProductCode } from './productCode.js'
import { buildContractAmountSummary, buildFullCyclePortfolio, buildReportingAnalytics, calculateContributionMarginRate, deriveCashBaseDates } from './reporting.js'
import { otherCostForReportingMonth, withOtherCostAmounts } from './otherCosts.js'
import { buildContributionReport, buildVerifiedProfitReview, prepareVerifiedProfitComponents, type ContributionSourceData } from './verifiedProfit.js'

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>

// Richer date fields are calendar dates, not instants. Keep PostgreSQL `date`
// values as YYYY-MM-DD strings so the host timezone cannot shift business dates.
pg.types.setTypeParser(pg.types.builtins.DATE, value => value)

type MasterDataRow = QueryResultRow & {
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
const nowIso = (value: Date | string) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString())
type FolioSnapshotRow = QueryResultRow & { owner_type: string; owner_id: string; snapshot: unknown }
type FolioOwnerType = 'trade_deal' | 'legal_contract_revision' | 'freight_order' | 'input_draft'

function assertFolioReferenceSources(value: FolioReferenceSnapshot[] | undefined, sources: Array<{ sourceTable: FolioReferenceSnapshot['sourceTable']; sourceRecordId: string | null }>) {
  if (!value) return
  const allowed = new Set(sources.filter((source): source is { sourceTable: FolioReferenceSnapshot['sourceTable']; sourceRecordId: string } => Boolean(source.sourceRecordId)).map(source => `${source.sourceTable}:${source.sourceRecordId}`))
  if (value.some(snapshot => !allowed.has(`${snapshot.sourceTable}:${snapshot.sourceRecordId}`))) throw new HttpError(409, '共同资料版本证据与当前业务资料不一致，请重新加载后再保存')
}
function normalizeFolioReferences(value: FolioReferenceSnapshot[] | undefined) {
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
async function replaceFolioReferences(client: Queryable, ownerType: FolioOwnerType, ownerId: string, value: FolioReferenceSnapshot[] | undefined) {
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
async function folioReferencesByOwner(client: Queryable, ownerType: FolioOwnerType, ownerIds: string[]) {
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
const required = (value: string, field: string, max = 200) => {
  const result = value?.trim()
  if (!result) throw new HttpError(400, `${field} 不能为空`)
  if (result.length > max) throw new HttpError(400, `${field} 过长`)
  return result
}
const validDate = (value: string, field: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new HttpError(400, `${field} 必须是有效日期`)
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() !== Number(match[2]) - 1 || parsed.getUTCDate() !== Number(match[3])) throw new HttpError(400, `${field} 必须是有效日期`)
  return value
}
const normalizedReportingFilters = (filters: ReportingFilters = {}) => {
  const customerGroupId = filters.customerGroupId?.trim() || undefined
  const businessPortfolioId = filters.businessPortfolioId?.trim() || undefined
  const dealId = filters.dealId?.trim() || undefined
  const customerPartyId = filters.customerPartyId?.trim() || undefined
  const productId = filters.productId?.trim() || undefined
  const month = filters.month?.trim() || undefined
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
  return { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, month }
}
const dec = (value: string, field: string, positive = false, scale = 6) => {
  try {
    return DecimalValue.parse(decimalString(value, field, scale, { positive, nonNegative: !positive }), { field, positive, nonNegative: !positive })
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, error instanceof Error ? error.message : `${field} 无效`)
  }
}
const visibleSql = (actor: RicherActor, alias = 'td') => (actor.role === 'sales' ? ` and ${alias}.owner_auth_user_id = $2` : '')
const auditReason = 'Richer business operation'
function frozenReferenceField(references: FolioReferenceSnapshot[] | undefined, sourceTable: FolioReferenceSnapshot['sourceTable'], sourceRecordId: string | null, field: string) {
  const reference = references?.find(item => item.sourceTable === sourceTable && item.sourceRecordId === sourceRecordId)
  return reference ? reference.fields[field] ?? '当时名称未记录' : null
}
const ownEntityFrom = (row: MasterDataRow): OwnEntity => ({
  id: row.id,
  name: row.name,
  shortName: row.short_name,
  taxId: row.tax_id,
  status: row.status,
  createdAt: nowIso(row.created_at),
  updatedAt: nowIso(row.updated_at)
})
const productFrom = (row: MasterDataRow): Product => ({
  id: row.id,
  code: row.code,
  name: row.name,
  categoryId: row.category_id,
  specification: row.specification,
  status: row.status,
  createdAt: nowIso(row.created_at),
  updatedAt: nowIso(row.updated_at)
})
async function requireActiveCategory(queryable: Queryable, categoryId: string) {
  if (!(await queryable.query("select 1 from categories where id=$1 and status='active' for update", [categoryId])).rowCount) throw new HttpError(400, '请选择有效品类')
}

function businessProfitSnapshot(input: ProfitSnapshotInput) {
  try {
    return calculateProfitSnapshot(input)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, error instanceof Error ? error.message : '利润计算输入无效')
  }
}

function effectiveContractUnitPrice(value: Pick<LegalContract, 'pricingMode' | 'unitPrice' | 'totalAmount' | 'quantity'>) {
  if (value.pricingMode === 'unit_price') return value.unitPrice
  if (!value.totalAmount || !value.quantity) return null
  return DecimalValue.parse(value.totalAmount).divide(DecimalValue.parse(value.quantity)).toString(6)
}

function totalPriceAllocations(
  contract: Pick<LegalContract, 'pricingMode' | 'totalAmount' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (contract.pricingMode !== 'total_amount' || !contract.totalAmount || !contract.quantity) return null
  const consumed = sumDecimals(executions.map(row => DecimalValue.parse(row.quantity)))
  const accrued = DecimalValue.parse(contract.totalAmount).multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map(row => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}

function directCostAllocations(
  contract: Pick<LegalContract, 'directCosts' | 'quantity'>,
  executions: Array<Pick<Execution, 'id' | 'quantity'>>,
) {
  if (!contract.quantity) return new Map<string, string>()
  const total = sumDecimals(contract.directCosts.map(cost => DecimalValue.parse(cost.amount)))
  const consumed = sumDecimals(executions.map(row => DecimalValue.parse(row.quantity)))
  const accrued = total.multiply(consumed).divide(DecimalValue.parse(contract.quantity))
  return allocateMoneyByWeights(accrued, executions.map(row => ({ key: row.id, weight: DecimalValue.parse(row.quantity) })))
}

function requestFingerprint(value: unknown) {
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

async function idempotencyReplay(client: PoolClient, operation: string, key: string, actor: RicherActor, fingerprint: string) {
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

async function recordIdempotency(client: PoolClient, operation: string, key: string, actor: RicherActor, fingerprint: string, resourceId: string) {
  await client.query('insert into idempotency_requests(id,operation,idempotency_key,actor_auth_user_id,request_fingerprint,resource_id) values($1,$2,$3,$4,$5,$6)', [randomUUID(), operation, key, actor.authUserId, fingerprint, resourceId])
}

async function audit(client: Queryable, actor: RicherActor, action: string, targetType: string, targetId: string) {
  await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), action, actor.authUserId, targetType, targetId, auditReason])
  const debugRow = permissionDebugAuditRow(action, targetType, targetId, actor.authUserId)
  if (debugRow) {
    await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), debugRow.action, debugRow.actorAuthUserId, debugRow.targetType, debugRow.targetId, debugRow.reason])
  }
}

type PartyRow = QueryResultRow & {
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
const partyFrom = (row: PartyRow): Party => ({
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
const partyQuery = `select p.*,cg.name customer_group_name,coalesce((select array_agg(pr.role order by pr.role) from party_roles pr where pr.party_id=p.id), '{}') roles,
  (select pc.name from party_contacts pc where pc.party_id=p.id order by pc.is_primary desc,pc.created_at limit 1) contact_name,
  (select pc.phone from party_contacts pc where pc.party_id=p.id order by pc.is_primary desc,pc.created_at limit 1) contact_phone from parties p left join customer_groups cg on cg.id=p.customer_group_id`

type ContractCommercialRow = {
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
  payment_days: number | null
  execution_start_date: string | null
  execution_end_date: string | null
}
type ContractRow = QueryResultRow &
  ContractCommercialRow & {
    id: string
    deal_id: string
    direction: 'purchase' | 'sale'
    contract_structure: LegalContract['contractStructure']
    party_id: string
    contract_number: string
    signed_date: string | null
    effective_date: string | null
    expiry_date: string | null
    status: LegalContract['status']
    current_revision: number
    created_at: Date
    updated_at: Date
  }
type ContractRevisionRow = QueryResultRow &
  ContractCommercialRow & {
    id: string
    contract_id: string
    revision_number: number
    amendment_type: LegalContract['revisions'][number]['amendmentType']
    change_reason: string
    contract_number: string
    signed_date: string | null
    effective_date: string | null
    expiry_date: string | null
    status: LegalContract['status']
    created_by_auth_user_id: string
    created_at: Date
  }

type ExecutionBasisRow = QueryResultRow & {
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
type PriceIntervalRow = QueryResultRow & {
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
type ContractLegalEventRow = QueryResultRow & {
  id: string
  contract_id: string
  event_type: ContractLegalEvent['eventType']
  last_executable_date: string
  reason: string
  evidence_document_id: string
  created_by_auth_user_id: string
  created_at: Date
}
type ContractAmountItemRow = QueryResultRow & {
  id: string
  contract_id: string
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

function directCostsFromJson(value: unknown): PriceInterval['directCosts'] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item, index) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.label !== 'string' || typeof row.amount !== 'string') return []
    return [{ id: typeof row.id === 'string' ? row.id : `price-direct-cost-${index}`, label: row.label, amount: row.amount, allocationPolicy: 'quantity' as const }]
  })
}

function normalizeExecutionBasisInput(input: ExecutionBasisInput, contractStatus: LegalContract['status']) {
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

function previousDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

async function loadContracts(queryable: Queryable, actor: RicherActor, id?: string, dealId?: string) {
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
  if (actor.role === 'sales') {
    params.push(actor.authUserId)
    where += ` and td.owner_auth_user_id=$${params.length}`
  }
  const rows = (await queryable.query<ContractRow>(`select lc.* from legal_contracts lc join trade_deals td on td.id=lc.deal_id ${where} order by lc.updated_at desc,lc.created_at desc`, params)).rows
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
  const basisRows = (await queryable.query<ExecutionBasisRow>('select * from execution_bases where contract_id=any($1::text[]) order by created_at,id', [contractIds])).rows
  const basisIds = basisRows.map(row => row.id)
  const intervalRows = basisIds.length ? (await queryable.query<PriceIntervalRow>('select * from price_intervals where basis_id=any($1::text[]) or origin_draft_basis_id=any($1::text[]) order by created_at,id', [basisIds])).rows : []
  const legalEventRows = (await queryable.query<ContractLegalEventRow>('select * from contract_legal_events where contract_id=any($1::text[]) order by created_at,id', [contractIds])).rows
  const amountRows = (await queryable.query<ContractAmountItemRow>('select * from contract_amount_items where contract_id=any($1::text[]) order by occurred_on,created_at,id', [contractIds])).rows
  const mainDocumentContractIds = new Set((await queryable.query<{ contract_id: string }>('select contract_id from contract_document_heads where contract_id=any($1::text[])', [contractIds])).rows.map(row => row.contract_id))
  const consumedRows = basisIds.length ? (await queryable.query<{ basis_id: string; consumed_quantity: string }>(`
    select basis_id,sum(quantity)::text consumed_quantity from (
      select purchase_execution_basis_id basis_id,quantity from executions where purchase_execution_basis_id=any($1::text[])
      union all
      select sale_execution_basis_id basis_id,quantity from executions where sale_execution_basis_id=any($1::text[])
    ) consumed group by basis_id`, [basisIds])).rows : []
  const consumedByBasis = new Map(consumedRows.map(row => [row.basis_id, row.consumed_quantity]))
  const commercial = (value: ContractCommercialRow, revisionId?: string) => ({
    ownEntityId: value.own_entity_id,
    customerTitleId: value.customer_title_id,
    currency: value.currency,
    quantity: value.quantity,
    quantityUnit: value.quantity_unit,
    pricingMode: value.pricing_mode,
    unitPrice: value.unit_price,
    totalAmount: value.total_amount,
    taxBasis: value.tax_basis,
    taxRate: value.tax_rate,
    priceBasis: value.price_basis,
    paymentDays: value.payment_days,
    executionStartDate: value.execution_start_date,
    executionEndDate: value.execution_end_date,
    directCosts: revisionId
      ? costs
          .filter(cost => cost.contract_revision_id === revisionId)
          .map(cost => ({
            id: cost.id,
            label: cost.label,
            amount: cost.amount,
            allocationPolicy: 'quantity' as const
          }))
      : []
  })
  return rows.map((row): LegalContract => {
    const contractRevisions = revisions.filter(revision => revision.contract_id === row.id)
    const currentRevision = contractRevisions.find(revision => revision.revision_number === row.current_revision)
    const legalEvents = legalEventRows.filter(event => event.contract_id === row.id).map((event): ContractLegalEvent => ({
      id: event.id, contractId: event.contract_id, eventType: event.event_type, lastExecutableDate: event.last_executable_date, reason: event.reason,
      evidenceDocumentId: event.evidence_document_id, createdByAuthUserId: event.created_by_auth_user_id, createdAt: nowIso(event.created_at),
    }))
    const amountItems = amountRows.filter(item => item.contract_id === row.id).map((item): ContractAmountItem => ({
      id: item.id, contractId: item.contract_id, legalEventId: item.legal_event_id, executionId: item.execution_id, settlementPeriodId: item.settlement_period_id,
      amountType: item.amount_type, financialEffect: item.financial_effect, amount: item.amount, currency: item.currency, occurredOn: item.occurred_on,
      expectedPaymentDate: item.expected_payment_date, status: item.status, reason: item.reason, notes: item.notes, evidenceDocumentId: item.evidence_document_id,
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
    const contract = {
      id: row.id,
      dealId: row.deal_id,
      productIds: contractProducts.filter(item => item.contract_id === row.id).map(item => item.product_id),
      direction: row.direction,
      contractStructure: row.contract_structure,
      ...commercial(row, currentRevision?.id),
      partyId: row.party_id,
      contractNumber: row.contract_number,
      signedDate: row.signed_date,
      effectiveDate: row.effective_date,
      expiryDate: row.expiry_date,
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
        signedDate: revision.signed_date,
        effectiveDate: revision.effective_date,
        expiryDate: revision.expiry_date,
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

async function loadContractLinks(queryable: Queryable, actor: RicherActor, dealId?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (dealId) {
    params.push(dealId)
    where += ` and cl.deal_id=$${params.length}`
  }
  if (actor.role === 'sales') {
    params.push(actor.authUserId)
    where += ` and td.owner_auth_user_id=$${params.length}`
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

type OtherCostItemRow = QueryResultRow & {
  id: string; contract_link_id: string; deal_id: string; purchase_contract_id: string; sale_contract_id: string
  cost_type: OtherCostItem['costType']; label: string; currency: Currency; period_start: string | null; period_end: string | null
  expected_payment_date: string | null; notes: string; created_by_auth_user_id: string; created_at: Date; updated_at: Date
}
type OtherCostEntryRow = QueryResultRow & {
  id: string; cost_item_id: string; entry_type: OtherCostEntry['entryType']; amount: string; occurred_on: string
  evidence_document_id: string | null; notes: string; created_by_auth_user_id: string; created_at: Date
}

async function loadOtherCosts(queryable: Queryable, actor: RicherActor, filters: { dealId?: string; contractLinkId?: string; id?: string } = {}) {
  const params: unknown[] = []
  let where = 'where true'
  const add = (clause: string, value: string) => { params.push(value); where += ` and ${clause}=$${params.length}` }
  if (filters.dealId) add('cl.deal_id', filters.dealId)
  if (filters.contractLinkId) add('oci.contract_link_id', filters.contractLinkId)
  if (filters.id) add('oci.id', filters.id)
  if (actor.role === 'sales') add('td.owner_auth_user_id', actor.authUserId)
  const items = (await queryable.query<OtherCostItemRow>(`select oci.*,cl.deal_id,cl.purchase_contract_id,cl.sale_contract_id from other_cost_items oci join contract_links cl on cl.id=oci.contract_link_id join trade_deals td on td.id=cl.deal_id ${where} order by oci.created_at desc,oci.id`, params)).rows
  if (!items.length) return []
  const entries = (await queryable.query<OtherCostEntryRow>('select * from other_cost_entries where cost_item_id=any($1::text[]) order by created_at,id', [items.map(item => item.id)])).rows
  return items.map((item) => withOtherCostAmounts({
    id: item.id, contractLinkId: item.contract_link_id, dealId: item.deal_id, purchaseContractId: item.purchase_contract_id, saleContractId: item.sale_contract_id,
    costType: item.cost_type, label: item.label, currency: item.currency, periodStart: item.period_start, periodEnd: item.period_end,
    expectedPaymentDate: item.expected_payment_date, notes: item.notes, createdByAuthUserId: item.created_by_auth_user_id,
    createdAt: nowIso(item.created_at), updatedAt: nowIso(item.updated_at),
    entries: entries.filter(entry => entry.cost_item_id === item.id).map((entry): OtherCostEntry => ({
      id: entry.id, costItemId: entry.cost_item_id, entryType: entry.entry_type, amount: entry.amount, occurredOn: entry.occurred_on,
      evidenceDocumentId: entry.evidence_document_id, notes: entry.notes, createdByAuthUserId: entry.created_by_auth_user_id, createdAt: nowIso(entry.created_at),
    })),
  }))
}

type DealRow = QueryResultRow & {
  id: string
  code: string
  product_id: string | null
  product_name: string | null
  category: string
  customer_group_id: string | null
  customer_group_name: string | null
  business_portfolio_id: string | null
  business_portfolio_name: string | null
  customer_party_id: string | null
  customer_name: string | null
  owner_auth_user_id: string
  committed_quantity: string | null
  execution_start_date: string | null
  execution_end_date: string | null
  currency: Currency | null
  status: TradeDeal['status']
  current_terms_version: number
  created_at: Date
  updated_at: Date
}
type TermsRow = QueryResultRow & {
  id: string
  deal_id: string
  version: number
  tax_basis: 'tax_inclusive' | 'tax_exclusive'
  created_at: Date
}
type LegRow = QueryResultRow & {
  terms_version_id: string
  direction: 'purchase' | 'sale'
  party_id: string
  unit_price: string
  tax_rate: string | null
  price_basis: 'delivered' | 'ex_works'
  payment_days: number
}
type CostRow = QueryResultRow & {
  id: string
  terms_version_id: string
  label: string
  amount: string
}

async function loadDeals(queryable: Queryable, actor: RicherActor, id?: string) {
  const params: unknown[] = id ? [id] : []
  let where = id ? ' where td.id=$1' : ' where true'
  if (actor.role === 'sales') {
    params.push(actor.authUserId)
    where += ` and td.owner_auth_user_id=$${params.length}`
  }
  const deals = (await queryable.query<DealRow>(`select td.*,c.name category,p.name product_name,cg.name customer_group_name,bp.name business_portfolio_name,customer.name customer_name from trade_deals td join categories c on c.id=td.category_id left join products p on p.id=td.product_id left join customer_groups cg on cg.id=td.customer_group_id left join business_portfolios bp on bp.id=td.business_portfolio_id left join parties customer on customer.id=td.customer_party_id${where} order by td.created_at desc`, params)).rows
  if (deals.length === 0) return []
  const ids = deals.map(deal => deal.id)
  const folioReferences = await folioReferencesByOwner(queryable, 'trade_deal', ids)
  const terms = (await queryable.query<TermsRow>('select * from deal_terms_versions where deal_id=any($1::text[]) order by deal_id,version', [ids])).rows
  const termIds = terms.map(term => term.id)
  const legs = termIds.length ? (await queryable.query<LegRow>('select * from deal_leg_terms where terms_version_id=any($1::text[]) order by direction', [termIds])).rows : []
  const costs = termIds.length ? (await queryable.query<CostRow>('select * from direct_costs where terms_version_id=any($1::text[]) order by created_at,id', [termIds])).rows : []
  const termsByDeal = new Map<string, TermsRow[]>()
  const legsByTerm = new Map<string, Partial<Record<LegRow['direction'], LegRow>>>()
  const costsByTerm = new Map<string, CostRow[]>()
  for (const term of terms) {
    const group = termsByDeal.get(term.deal_id) ?? []
    group.push(term)
    termsByDeal.set(term.deal_id, group)
  }
  for (const leg of legs) {
    const group = legsByTerm.get(leg.terms_version_id) ?? {}
    group[leg.direction] ??= leg
    legsByTerm.set(leg.terms_version_id, group)
  }
  for (const cost of costs) {
    const group = costsByTerm.get(cost.terms_version_id) ?? []
    group.push(cost)
    costsByTerm.set(cost.terms_version_id, group)
  }
  return deals.map(
    (deal): TradeDeal => {
      const references = folioReferences.get(deal.id)
      return ({
      id: deal.id,
      code: deal.code,
      productId: deal.product_id,
      productName: frozenReferenceField(references, 'products', deal.product_id, 'name') ?? deal.product_name,
      category: deal.category,
      customerGroupId: deal.customer_group_id,
      customerGroupName: frozenReferenceField(references, 'customer_groups', deal.customer_group_id, 'name') ?? deal.customer_group_name,
      businessPortfolioId: deal.business_portfolio_id,
      businessPortfolioName: deal.business_portfolio_name,
      customerPartyId: deal.customer_party_id,
      customerName: frozenReferenceField(references, 'parties', deal.customer_party_id, 'name') ?? deal.customer_name,
      ownerAuthUserId: deal.owner_auth_user_id,
      committedQuantity: deal.committed_quantity,
      executionStartDate: deal.execution_start_date,
      executionEndDate: deal.execution_end_date,
      currency: deal.currency,
      status: deal.status,
      currentTermsVersion: deal.current_terms_version,
      ...(references?.length ? { folioReferences: references } : {}),
      createdAt: nowIso(deal.created_at),
      updatedAt: nowIso(deal.updated_at),
      terms: (termsByDeal.get(deal.id) ?? [])
        .map(term => {
          const purchase = legsByTerm.get(term.id)!.purchase!
          const sale = legsByTerm.get(term.id)!.sale!
          return {
            version: term.version,
            taxBasis: term.tax_basis,
            purchasePartyId: purchase.party_id,
            salePartyId: sale.party_id,
            purchaseUnitPrice: purchase.unit_price,
            saleUnitPrice: sale.unit_price,
            purchaseTaxRate: purchase.tax_rate,
            saleTaxRate: sale.tax_rate,
            purchasePriceBasis: purchase.price_basis,
            salePriceBasis: sale.price_basis,
            purchasePaymentDays: purchase.payment_days,
            salePaymentDays: sale.payment_days,
            directCosts: (costsByTerm.get(term.id) ?? [])
              .map(cost => ({
                id: cost.id,
                label: cost.label,
                amount: cost.amount,
                allocationPolicy: 'quantity' as const
              })),
            createdAt: nowIso(term.created_at)
          }
        })
    })
    }
  )
}

type ExecutionRow = QueryResultRow & {
  id: string
  deal_id: string
  terms_version: number | null
  purchase_contract_id: string | null
  sale_contract_id: string | null
  purchase_contract_revision_id: string | null
  sale_contract_revision_id: string | null
  purchase_execution_basis_id: string | null
  sale_execution_basis_id: string | null
  purchase_price_interval_id: string | null
  sale_price_interval_id: string | null
  execution_date: string
  quantity: string
  reference: string
  status: 'posted'
  created_by_auth_user_id: string
  created_at: Date
  snapshot: ProfitSnapshot
}
async function loadExecutions(queryable: Queryable, actor: RicherActor, dealId?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (dealId) {
    params.push(dealId)
    where += ` and e.deal_id=$${params.length}`
  }
  if (actor.role === 'sales') {
    params.push(actor.authUserId)
    where += ` and td.owner_auth_user_id=$${params.length}`
  }
  const rows = (
    await queryable.query<ExecutionRow>(
      `select e.*,dtv.version terms_version,
    jsonb_build_object('id',ps.id,'executionId',e.id,'dealId',e.deal_id,'termsVersion',ps.terms_version,'revision',ps.revision,'policyVersion',ps.policy_version,'taxBasis',ps.tax_basis,'quantity',ps.quantity::text,'revenueAmount',ps.revenue_amount::text,'purchaseCostAmount',ps.purchase_cost_amount::text,'freightCostAmount',ps.freight_cost_amount::text,'allocatedDirectCostAmount',ps.allocated_direct_cost_amount::text,'contributionMarginAmount',ps.contribution_margin_amount::text,'contributionMarginRate',ps.contribution_margin_rate::text,'inputHash',ps.input_hash,'createdAt',ps.created_at) snapshot
    from executions e join trade_deals td on td.id=e.deal_id left join deal_terms_versions dtv on dtv.id=e.terms_version_id
    join lateral (select * from profit_snapshots p where p.execution_id=e.id order by revision desc limit 1) ps on true ${where} order by e.execution_date desc,e.created_at desc`,
      params
    )
  ).rows
  return rows.map(
    (row): Execution => ({
      id: row.id,
      dealId: row.deal_id,
      termsVersion: row.terms_version ?? row.snapshot.termsVersion,
      purchaseContractId: row.purchase_contract_id,
      saleContractId: row.sale_contract_id,
      purchaseContractRevisionId: row.purchase_contract_revision_id,
      saleContractRevisionId: row.sale_contract_revision_id,
      purchaseExecutionBasisId: row.purchase_execution_basis_id,
      saleExecutionBasisId: row.sale_execution_basis_id,
      purchasePriceIntervalId: row.purchase_price_interval_id,
      salePriceIntervalId: row.sale_price_interval_id,
      executionDate: row.execution_date,
      quantity: row.quantity,
      reference: row.reference,
      status: row.status,
      createdByAuthUserId: row.created_by_auth_user_id,
      createdAt: nowIso(row.created_at),
      profitSnapshot: {
        ...row.snapshot,
        createdAt: nowIso(row.snapshot.createdAt)
      }
    })
  )
}

async function insertSnapshot(client: Queryable, snapshot: ProfitSnapshot) {
  await client.query(
    `insert into profit_snapshots(id,execution_id,revision,policy_version,terms_version,tax_basis,quantity,revenue_amount,purchase_cost_amount,freight_cost_amount,allocated_direct_cost_amount,contribution_margin_amount,contribution_margin_rate,input_hash,created_at)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [snapshot.id, snapshot.executionId, snapshot.revision, snapshot.policyVersion, snapshot.termsVersion, snapshot.taxBasis, snapshot.quantity, snapshot.revenueAmount, snapshot.purchaseCostAmount, snapshot.freightCostAmount, snapshot.allocatedDirectCostAmount, snapshot.contributionMarginAmount, snapshot.contributionMarginRate, snapshot.inputHash, snapshot.createdAt]
  )
}

async function withTransaction<T>(pool: Pool | PoolClient, operation: (client: PoolClient) => Promise<T>) {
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

export class PostgresRicherBusinessRepository implements RicherBusinessRepository {
  constructor(private readonly pool: Pool | PoolClient) {}

  private async assertFolioSourceAvailable(client: Queryable, sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products', sourceId: string) {
    const [availability, pending] = await Promise.all([
      client.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', [sourceTable, sourceId]),
      client.query('select 1 from folio_source_bindings where source_table=$1 and source_id=$2 and status=$3', [sourceTable, sourceId, 'pending']),
    ])
    if (availability.rows[0]?.availability === 'archived') throw new HttpError(409, '该共同资料已在 Folio 归档，不能用于新业务')
    if (pending.rowCount) throw new HttpError(409, '该共同资料正在登记 Folio，完成前不能用于新业务')
  }

  private async insertContractEvidence(client: PoolClient, contractId: string, revisionId: string, input: ContractEvidenceDocumentInput, actor: RicherActor) {
    const documentId = randomUUID()
    let rootDocumentId: string = documentId
    let version = 1
    if (input.documentKind === 'main_contract') {
      const current = (await client.query<{ id: string; root_document_id: string | null; version: number }>('select d.id,d.root_document_id,d.version from contract_document_heads h join documents d on d.id=h.document_id where h.contract_id=$1 for update', [contractId])).rows[0]
      if (current) {
        await client.query('update documents set is_current=0 where id=$1', [current.id])
        rootDocumentId = current.root_document_id ?? current.id
        version = current.version + 1
      }
    }
    await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason,contract_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12)', [documentId, required(input.fileName, '文件名', 255), input.mimeType, input.byteSize, input.sha256, input.storageKey, actor.authUserId, rootDocumentId, version, input.documentKind, '', revisionId])
    await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'legal_contract',$3)", [randomUUID(), documentId, contractId])
    if (input.documentKind === 'main_contract') await client.query('insert into contract_document_heads(contract_id,document_id,updated_at) values($1,$2,now()) on conflict(contract_id) do update set document_id=excluded.document_id,updated_at=excluded.updated_at', [contractId, documentId])
    await audit(client, actor, 'document.created', 'document', documentId)
    return documentId
  }

  private async saveExecutionBasis(client: PoolClient, contract: LegalContract, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput, existingId?: string) {
    const normalized = normalizeExecutionBasisInput(input, contract.status)
    const deal = (await client.query<{ status: TradeDeal['status'] }>('select status from trade_deals where id=$1 for update', [contract.dealId])).rows[0]
    if (deal?.status !== 'active') throw new HttpError(409, '已归档业务不能维护执行依据')
    if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以维护执行依据')
    const existing = existingId ? (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1 for update', [existingId])).rows[0] : undefined
    if (existingId && (!existing || existing.contract_id !== contract.id)) throw new HttpError(404, '执行依据草稿不存在')
    if (existing && existing.entry_status !== 'draft') throw new HttpError(409, '只有未完成的执行依据草稿可以继续编辑')
    const duplicate = await client.query('select 1 from execution_bases where contract_id=$1 and basis_number=$2 and id<>coalesce($3,\'\') limit 1', [contract.id, normalized.basisNumber, existingId ?? null])
    if (duplicate.rowCount) throw new HttpError(409, '执行依据编号已存在')
    const target = normalized.purpose === 'price_change' && input.targetBasisId ? (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1 for update', [input.targetBasisId])).rows[0] : undefined
    if (normalized.purpose === 'price_change' && (!target || target.contract_id !== contract.id || target.entry_status !== 'completed')) throw new HttpError(400, '目标执行依据不存在或尚未完成')
    if (!document && !existing) throw new HttpError(400, '执行依据必须上传报价单、补充协议、合同正文或已确认订单')

    let overlappingInterval: PriceIntervalRow | undefined
    if (!normalized.saveAsDraft && target) {
      const start = normalized.priceStartDate!
      overlappingInterval = (await client.query<PriceIntervalRow>("select * from price_intervals where basis_id=$1 and entry_status='completed' and (start_date is null or start_date<=$2) and (end_date is null or end_date>=$2) for update", [target.id, start])).rows[0]
      if (overlappingInterval?.start_date === start) throw new HttpError(409, '该日期已经有价格区间；请调整生效日期或新建独立执行依据')
      const affected = (await client.query<{ id: string; reference: string }>('select id,reference from executions where (purchase_execution_basis_id=$1 or sale_execution_basis_id=$1) and execution_date>=$2 order by execution_date,id', [target.id, start])).rows
      if (affected.length) throw new HttpError(409, `价格生效日会影响已有订单：${affected.map(row => row.reference || row.id).join('、')}；请先核对并重新选择边界`)
      const overlap = await client.query("select 1 from price_intervals where basis_id=$1 and ($2::text is null or id<>$2) and entry_status='completed' and ($4::date is null or start_date is null or start_date<=$4) and (end_date is null or end_date>=$3) limit 1", [target.id, overlappingInterval?.id ?? null, start, normalized.priceEndDate])
      if (overlap.rowCount) throw new HttpError(409, '新价格区间与已有区间重叠')
    }

    const revision = contract.revisions.find(row => row.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
    const sourceDocumentId = document ? await this.insertContractEvidence(client, contract.id, revision.id, document, actor) : existing!.source_document_id
    const id = existingId ?? randomUUID()
    const entryStatus: ExecutionBasis['entryStatus'] = normalized.saveAsDraft ? 'draft' : target ? 'applied' : 'completed'
    if (existing) {
      await client.query('update execution_bases set basis_number=$2,source_type=$3,source_document_id=$4,contract_revision_id=$5,purpose=$6,target_basis_id=$7,entry_status=$8,quantity=$9,quantity_unit=$10,valid_from=$11,valid_to=$12,completed_at=$13,updated_at=now() where id=$1', [id, normalized.basisNumber, input.sourceType, sourceDocumentId, revision.id, normalized.purpose, target?.id ?? null, entryStatus, normalized.quantity, normalized.quantityUnit, normalized.validFrom, normalized.validTo, normalized.saveAsDraft ? null : new Date()])
    } else {
      await client.query('insert into execution_bases(id,contract_id,basis_number,source_type,source_document_id,contract_revision_id,purpose,target_basis_id,entry_status,quantity,quantity_unit,valid_from,valid_to,created_by_auth_user_id,completed_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [id, contract.id, normalized.basisNumber, input.sourceType, sourceDocumentId, revision.id, normalized.purpose, target?.id ?? null, entryStatus, normalized.quantity, normalized.quantityUnit, normalized.validFrom, normalized.validTo, actor.authUserId, normalized.saveAsDraft ? null : new Date()])
    }
    const existingInterval = existing ? (await client.query<PriceIntervalRow>('select * from price_intervals where basis_id=$1 and entry_status=\'draft\' order by created_at limit 1 for update', [id])).rows[0] : undefined
    const intervalId = existingInterval?.id ?? randomUUID()
    const intervalBasisId = target && !normalized.saveAsDraft ? target.id : id
    const intervalValues = [intervalBasisId, target && !normalized.saveAsDraft ? id : null, revision.id, sourceDocumentId, normalized.priceStartDate, normalized.priceEndDate, normalized.currency, normalized.pricingMode, normalized.unitPrice, normalized.totalAmount, normalized.taxBasis, normalized.taxRate, normalized.priceBasis, normalized.paymentDays, JSON.stringify(normalized.directCosts), normalized.saveAsDraft ? 'draft' : 'completed', normalized.changeReason, actor.authUserId]
    if (existingInterval) await client.query('update price_intervals set basis_id=$2,origin_draft_basis_id=$3,contract_revision_id=$4,source_document_id=$5,start_date=$6,end_date=$7,currency=$8,pricing_mode=$9,unit_price=$10,total_amount=$11,tax_basis=$12,tax_rate=$13,price_basis=$14,payment_days=$15,direct_costs=$16::jsonb,entry_status=$17,change_reason=$18,created_by_auth_user_id=$19 where id=$1', [intervalId, ...intervalValues])
    else await client.query('insert into price_intervals(id,basis_id,origin_draft_basis_id,contract_revision_id,source_document_id,start_date,end_date,currency,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,direct_costs,entry_status,change_reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19)', [intervalId, ...intervalValues])
    if (overlappingInterval) await client.query('update price_intervals set end_date=$2 where id=$1', [overlappingInterval.id, previousDate(normalized.priceStartDate!)])
    await audit(client, actor, existing ? 'execution_basis.updated' : 'execution_basis.created', 'execution_basis', id)
    if (!normalized.saveAsDraft) await audit(client, actor, target ? 'price_interval.created' : 'execution_basis.completed', target ? 'price_interval' : 'execution_basis', target ? intervalId : id)
    const refreshed = (await loadContracts(client, actor, contract.id))[0]!
    return refreshed.executionBases!.find(basis => basis.id === id)!
  }
  async listParties() {
    return (await this.pool.query<PartyRow>(`${partyQuery} order by p.name`)).rows.map(partyFrom)
  }
  async listCustomerGroups() {
    const rows = (await this.pool.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups order by name')).rows
    return rows.map((row): CustomerGroup => ({ id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }
  async createCustomerGroup(input: CustomerGroupInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const id = randomUUID()
      try { await client.query('insert into customer_groups(id,name) values($1,$2)', [id, required(input.name, '客户集团名称')]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '客户集团名称已存在'); throw error }
      await audit(client, actor, 'customer_group.created', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_groups where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户集团不存在')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户集团状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from parties where customer_group_id=$1 and status='active' union all select 1 from business_portfolios where customer_group_id=$1 and status='active' union all select 1 from trade_deals where customer_group_id=$1 and status='active' limit 1", [id])).rowCount) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
      try { await client.query('update customer_groups set name=$2,status=$3,updated_at=now() where id=$1', [id, required(input.name, '客户集团名称'), input.status]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '客户集团名称已存在'); throw error }
      await audit(client, actor, 'customer_group.updated', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ status: CustomerGroup['status'] }>('select status from customer_groups where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '客户集团不存在')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '客户集团状态无效')
      if (status === 'inactive' && (await client.query("select 1 from parties where customer_group_id=$1 and status='active' union all select 1 from business_portfolios where customer_group_id=$1 and status='active' union all select 1 from trade_deals where customer_group_id=$1 and status='active' limit 1", [id])).rowCount) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
      await client.query('update customer_groups set status=$2,updated_at=now() where id=$1', [id, status])
      await audit(client, actor, 'customer_group.updated', 'customer_group', id)
      const row = (await client.query<{ id: string; name: string; status: CustomerGroup['status']; created_at: Date; updated_at: Date }>('select * from customer_groups where id=$1', [id])).rows[0]!
      return { id: row.id, name: row.name, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async deleteCustomerGroup(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_groups where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户集团不存在')
      if ((await client.query('select 1 from parties where customer_group_id=$1 union all select 1 from business_portfolios where customer_group_id=$1 union all select 1 from trade_deals where customer_group_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户集团已有往来单位、业务组或业务引用，不能删除')
      await client.query('delete from customer_groups where id=$1', [id])
      await audit(client, actor, 'customer_group.deleted', 'customer_group', id)
    })
  }
  async listBusinessPortfolios(actor: RicherActor) {
    const scope = actor.role === 'sales' ? ' and td.owner_auth_user_id=$1' : ''
    const visibility = actor.role === 'sales' ? `where exists(select 1 from trade_deals visible_td where visible_td.business_portfolio_id=bp.id and visible_td.owner_auth_user_id=$1)
       or (bp.created_by_auth_user_id=$1 and not exists(select 1 from trade_deals any_td where any_td.business_portfolio_id=bp.id))` : ''
    const params = actor.role === 'sales' ? [actor.authUserId] : []
    const rows = (await this.pool.query<QueryResultRow & {
      id: string; customer_group_id: string; customer_group_name: string; name: string; status: BusinessPortfolio['status']; created_by_auth_user_id: string; deal_count: number; active_deal_count: number; created_at: Date; updated_at: Date
    }>(`select bp.*,cg.name customer_group_name,count(td.id)::int deal_count,count(td.id) filter(where td.status='active')::int active_deal_count
       from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id
       left join trade_deals td on td.business_portfolio_id=bp.id${scope}
       ${visibility}
       group by bp.id,cg.name order by bp.name,bp.id`, params)).rows
    return rows.map((row): BusinessPortfolio => ({ id: row.id, customerGroupId: row.customer_group_id, customerGroupName: row.customer_group_name, name: row.name, status: row.status, createdByAuthUserId: row.created_by_auth_user_id, dealCount: row.deal_count, activeDealCount: row.active_deal_count, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }
  async createBusinessPortfolio(input: BusinessPortfolioInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const customerGroupId = required(input.customerGroupId, '客户集团', 120)
      const customerGroup = (await client.query<{ name: string }>("select name from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rows[0]
      if (!customerGroup) throw new HttpError(400, '请选择启用的客户集团')
      await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      const id = randomUUID()
      try { await client.query('insert into business_portfolios(id,customer_group_id,name,created_by_auth_user_id) values($1,$2,$3,$4)', [id, customerGroupId, required(input.name, '业务组名称'), actor.authUserId]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户集团下业务组名称已存在'); throw error }
      await audit(client, actor, 'business_portfolio.created', 'business_portfolio', id)
      const row = (await client.query<{ name: string; status: BusinessPortfolio['status']; created_at: Date; updated_at: Date }>('select name,status,created_at,updated_at from business_portfolios where id=$1', [id])).rows[0]!
      return { id, customerGroupId, customerGroupName: customerGroup.name, name: row.name, status: row.status, createdByAuthUserId: actor.authUserId, dealCount: 0, activeDealCount: 0, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async updateBusinessPortfolio(id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ customer_group_id: string; customer_group_name: string; customer_group_status: CustomerGroup['status']; created_by_auth_user_id: string; created_at: Date }>('select bp.customer_group_id,cg.name customer_group_name,cg.status customer_group_status,bp.created_by_auth_user_id,bp.created_at from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id where bp.id=$1 for update of cg,bp', [id])).rows[0]
      if (!current) throw new HttpError(404, '业务组不存在')
      if (!['active', 'archived'].includes(input.status)) throw new HttpError(400, '业务组状态无效')
      if (input.status === 'active' && current.customer_group_status !== 'active') throw new HttpError(409, '停用客户集团下的业务组不能启用')
      if (input.status === 'active') await this.assertFolioSourceAvailable(client, 'customer_groups', current.customer_group_id)
      try { await client.query('update business_portfolios set name=$2,status=$3,updated_at=now() where id=$1', [id, required(input.name, '业务组名称'), input.status]) }
      catch (error) { if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户集团下业务组名称已存在'); throw error }
      await audit(client, actor, 'business_portfolio.updated', 'business_portfolio', id)
      const row = (await client.query<{ name: string; status: BusinessPortfolio['status']; updated_at: Date; deal_count: number; active_deal_count: number }>(`select bp.name,bp.status,bp.updated_at,count(td.id)::int deal_count,count(td.id) filter(where td.status='active')::int active_deal_count from business_portfolios bp left join trade_deals td on td.business_portfolio_id=bp.id where bp.id=$1 group by bp.id`, [id])).rows[0]!
      return { id, customerGroupId: current.customer_group_id, customerGroupName: current.customer_group_name, name: row.name, status: row.status, createdByAuthUserId: current.created_by_auth_user_id, dealCount: row.deal_count, activeDealCount: row.active_deal_count, createdAt: nowIso(current.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async deleteBusinessPortfolio(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from business_portfolios where id=$1 for update', [id])).rowCount) throw new HttpError(404, '业务组不存在')
      if ((await client.query('select 1 from trade_deals where business_portfolio_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '业务组已有业务引用，不能删除')
      await client.query('delete from business_portfolios where id=$1', [id])
      await audit(client, actor, 'business_portfolio.deleted', 'business_portfolio', id)
    })
  }
  async createParty(input: CreatePartyInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!Array.isArray(input.roles)) throw new HttpError(400, 'roles 必须是数组')
      const roles = [...new Set(input.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      const id = randomUUID()
      const name = required(input.name, '往来单位名称')
      let customerGroupId = input.customerGroupId?.trim() || null
      if (roles.includes('customer')) {
        if (!customerGroupId) {
          const existing = (await client.query<{ id: string; status: CustomerGroup['status'] }>('select id,status from customer_groups where name=$1 for update', [name])).rows[0]
          customerGroupId = existing?.id ?? randomUUID()
          if (!existing) await client.query('insert into customer_groups(id,name) values($1,$2)', [customerGroupId, name])
        }
        if (!(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      try {
        await client.query('insert into parties(id,name,tax_id,customer_group_id) values($1,$2,$3,$4)', [id, name, input.taxId?.trim() || null, customerGroupId])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '往来单位名称或税号已存在')
        throw error
      }
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3)', [randomUUID(), id, role])
      if (input.contactName?.trim() || input.contactPhone?.trim()) await client.query('insert into party_contacts(id,party_id,name,phone) values($1,$2,$3,$4)', [randomUUID(), id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      await audit(client, actor, 'party.created', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }
  async updateParty(id: string, input: UpdatePartyInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<PartyRow>(`${partyQuery} where p.id=$1 for update of p`, [id])).rows[0]
      if (!current) throw new HttpError(404, '往来单位不存在')
      const roles = [...new Set(input.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '往来单位状态无效')
      const customerGroupId = input.customerGroupId?.trim() || null
      if (roles.includes('customer')) {
        if (!customerGroupId || !(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
        if (customerGroupId !== current.customer_group_id) await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      if (current.customer_group_id && current.customer_group_id !== customerGroupId && (await client.query("select 1 from legal_contracts where party_id=$1 and direction='sale' limit 1", [id])).rowCount) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
      const referenced = (await client.query<{ role: Party['roles'][number] }>(`select distinct case when dlt.direction='purchase' then 'supplier' else 'customer' end role from deal_leg_terms dlt where dlt.party_id=$1 union select 'customer' role from trade_deals where customer_party_id=$1 union select 'customer' role from customer_titles where customer_party_id=$1 union select 'carrier' role from freight_orders where carrier_party_id=$1`, [id])).rows.map(row => row.role)
      if (referenced.some(role => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
      if (input.status === 'inactive') {
        const active = await client.query(`select 1 from trade_deals td where td.customer_party_id=$1 and td.status='active' union all select 1 from trade_deals td join deal_terms_versions dtv on dtv.deal_id=td.id join deal_leg_terms dlt on dlt.terms_version_id=dtv.id where dlt.party_id=$1 and td.status='active' union all select 1 from legal_contracts where party_id=$1 and status='effective' limit 1`, [id])
        if (active.rowCount) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
      }
      try {
        await client.query('update parties set name=$2,tax_id=$3,customer_group_id=$4,status=$5,updated_at=now() where id=$1', [id, required(input.name, '往来单位名称'), input.taxId?.trim() || null, customerGroupId, input.status])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '往来单位名称或税号已存在')
        throw error
      }
      await client.query('delete from party_roles where party_id=$1 and not(role=any($2::text[]))', [id, roles])
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3) on conflict(party_id,role) do nothing', [randomUUID(), id, role])
      const contact = await client.query<{ id: string }>('select id from party_contacts where party_id=$1 order by is_primary desc,created_at limit 1 for update', [id])
      if (contact.rows[0]) await client.query('update party_contacts set name=$2,phone=$3 where id=$1', [contact.rows[0].id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      else if (input.contactName?.trim() || input.contactPhone?.trim()) await client.query('insert into party_contacts(id,party_id,name,phone,is_primary) values($1,$2,$3,$4,1)', [randomUUID(), id, input.contactName?.trim() || '', input.contactPhone?.trim() || ''])
      await audit(client, actor, 'party.updated', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }
  async updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<PartyRow>(`${partyQuery} where p.id=$1 for update of p`, [id])).rows[0]
      if (!current) throw new HttpError(404, '往来单位不存在')
      const roles = [...new Set(input.roles ?? current.roles)]
      if (!roles.length || roles.some(role => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
      const customerGroupId = input.customerGroupId === undefined ? current.customer_group_id : input.customerGroupId
      if (roles.includes('customer')) {
        if (!customerGroupId || !(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [customerGroupId])).rowCount) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
        if (customerGroupId !== current.customer_group_id) await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroupId)
      } else if (customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
      if (current.customer_group_id && current.customer_group_id !== customerGroupId && (await client.query("select 1 from legal_contracts where party_id=$1 and direction='sale' limit 1", [id])).rowCount) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
      const referenced = (await client.query<{ role: Party['roles'][number] }>(`select distinct case when dlt.direction='purchase' then 'supplier' else 'customer' end role from deal_leg_terms dlt where dlt.party_id=$1 union select 'customer' role from trade_deals where customer_party_id=$1 union select 'customer' role from customer_titles where customer_party_id=$1 union select 'carrier' role from freight_orders where carrier_party_id=$1`, [id])).rows.map(row => row.role)
      if (referenced.some(role => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '往来单位状态无效')
      if (status === 'inactive') {
        const active = await client.query(`select 1 from trade_deals td where td.customer_party_id=$1 and td.status='active' union all select 1 from trade_deals td join deal_terms_versions dtv on dtv.deal_id=td.id join deal_leg_terms dlt on dlt.terms_version_id=dtv.id where dlt.party_id=$1 and td.status='active' union all select 1 from legal_contracts where party_id=$1 and status='effective' limit 1`, [id])
        if (active.rowCount) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
      }
      await client.query('update parties set customer_group_id=$2,status=$3,updated_at=now() where id=$1', [id, customerGroupId, status])
      await client.query('delete from party_roles where party_id=$1 and not(role=any($2::text[]))', [id, roles])
      for (const role of roles) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3) on conflict(party_id,role) do nothing', [randomUUID(), id, role])
      const contactName = input.contactName === undefined ? current.contact_name : input.contactName
      const contactPhone = input.contactPhone === undefined ? current.contact_phone : input.contactPhone
      const contact = await client.query<{ id: string }>('select id from party_contacts where party_id=$1 order by is_primary desc,created_at limit 1 for update', [id])
      if (contact.rows[0]) await client.query('update party_contacts set name=$2,phone=$3 where id=$1', [contact.rows[0].id, contactName || '', contactPhone || ''])
      else if (contactName || contactPhone) await client.query('insert into party_contacts(id,party_id,name,phone,is_primary) values($1,$2,$3,$4,1)', [randomUUID(), id, contactName || '', contactPhone || ''])
      await audit(client, actor, 'party.updated', 'party', id)
      return partyFrom((await client.query<PartyRow>(`${partyQuery} where p.id=$1`, [id])).rows[0]!)
    })
  }
  async deleteParty(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from parties where id=$1 for update', [id])).rowCount) throw new HttpError(404, '往来单位不存在')
      const referenced = await client.query(`
        select 1 from deal_leg_terms where party_id=$1
        union all select 1 from trade_deals where customer_party_id=$1
        union all select 1 from legal_contracts where party_id=$1
        union all select 1 from legal_contract_revisions where party_id=$1
        union all select 1 from freight_orders where carrier_party_id=$1
        union all select 1 from settlement_periods where party_id=$1
        union all select 1 from customer_titles where customer_party_id=$1
        union all select 1 from document_links where linked_type='party' and linked_id=$1
        limit 1
      `, [id])
      if (referenced.rowCount) throw new HttpError(409, '往来单位已有业务、合同、对账或文件引用，不能删除')
      await client.query('delete from party_contacts where party_id=$1', [id])
      await client.query('delete from party_roles where party_id=$1', [id])
      await client.query('delete from parties where id=$1', [id])
      await audit(client, actor, 'party.deleted', 'party', id)
    })
  }
  async listCustomerTitles(_actor: RicherActor, customerPartyId?: string) {
    const rows = (await this.pool.query<QueryResultRow & { id: string; customer_party_id: string; name: string; tax_id: string | null; status: CustomerTitle['status']; created_at: Date; updated_at: Date }>(`select * from customer_titles${customerPartyId ? ' where customer_party_id=$1' : ''} order by name`, customerPartyId ? [customerPartyId] : [])).rows
    return rows.map((row): CustomerTitle => ({ id: row.id, customerPartyId: row.customer_party_id, name: row.name, taxId: row.tax_id, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }))
  }
  async createCustomerTitle(input: CustomerTitleInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      await this.requirePartyRole(client, required(input.customerPartyId, '客户'), 'customer')
      const id = randomUUID()
      try {
        await client.query('insert into customer_titles(id,customer_party_id,name,tax_id) values($1,$2,$3,$4)', [id, input.customerPartyId, required(input.name, '客户抬头'), input.taxId?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户抬头或税号已存在')
        throw error
      }
      await audit(client, actor, 'customer_title.created', 'customer_title', id)
      const now = new Date().toISOString()
      return { id, customerPartyId: input.customerPartyId, name: required(input.name, '客户抬头'), taxId: input.taxId?.trim() || null, status: 'active' as const, createdAt: now, updatedAt: now }
    })
  }
  async updateCustomerTitle(id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ customer_party_id: string }>('select customer_party_id from customer_titles where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '客户抬头不存在')
      if (input.customerPartyId !== current.customer_party_id) throw new HttpError(409, '客户抬头创建后不能改归属客户')
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户抬头状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from legal_contracts where customer_title_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '客户抬头仍被生效合同使用，不能停用')
      const currentValues = (await client.query<{ name: string; tax_id: string | null }>('select name,tax_id from customer_titles where id=$1', [id])).rows[0]!
      const nextName = required(input.name, '客户抬头')
      const nextTaxId = input.taxId?.trim() || null
      if ((nextName !== currentValues.name || nextTaxId !== currentValues.tax_id) && (await client.query('select 1 from legal_contracts where customer_title_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户抬头已有合同引用，不能修改名称或税号；请新增抬头')
      try {
        await client.query('update customer_titles set name=$2,tax_id=$3,status=$4,updated_at=now() where id=$1', [id, nextName, nextTaxId, input.status])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该客户抬头或税号已存在')
        throw error
      }
      await audit(client, actor, 'customer_title.updated', 'customer_title', id)
      const row = (await client.query<{ id: string; customer_party_id: string; name: string; tax_id: string | null; status: CustomerTitle['status']; created_at: Date; updated_at: Date }>('select * from customer_titles where id=$1', [id])).rows[0]!
      return { id: row.id, customerPartyId: row.customer_party_id, name: row.name, taxId: row.tax_id, status: row.status, createdAt: nowIso(row.created_at), updatedAt: nowIso(row.updated_at) }
    })
  }
  async deleteCustomerTitle(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from customer_titles where id=$1 for update', [id])).rowCount) throw new HttpError(404, '客户抬头不存在')
      if ((await client.query('select 1 from legal_contracts where customer_title_id=$1 union all select 1 from legal_contract_revisions where customer_title_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '客户抬头已有合同引用，不能删除')
      await client.query('delete from customer_titles where id=$1', [id])
      await audit(client, actor, 'customer_title.deleted', 'customer_title', id)
    })
  }
  async listOwnEntities() {
    const rows = (await this.pool.query<MasterDataRow>('select * from own_entities order by name')).rows
    return rows.map(ownEntityFrom)
  }
  async createOwnEntity(input: OwnEntityInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const id = randomUUID()
      try {
        await client.query('insert into own_entities(id,name,short_name,tax_id) values($1,$2,$3,$4)', [id, required(input.name, '主体名称'), input.shortName?.trim() || null, input.taxId?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '自有主体名称或税号已存在')
        throw error
      }
      await audit(client, actor, 'own_entity.created', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }
  async updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '自有主体状态无效')
      if (input.status === 'inactive' && (await client.query("select 1 from legal_contracts where own_entity_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
      try {
        const result = await client.query('update own_entities set name=$2,short_name=$3,tax_id=$4,status=$5,updated_at=now() where id=$1 returning id', [id, required(input.name, '主体名称'), input.shortName?.trim() || null, input.taxId?.trim() || null, input.status])
        if (!result.rowCount) throw new HttpError(404, '自有主体不存在')
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '自有主体名称或税号已存在')
        throw error
      }
      await audit(client, actor, 'own_entity.updated', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }
  async updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ status: OwnEntity['status'] }>('select status from own_entities where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '自有主体不存在')
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
      if (status === 'inactive' && (await client.query("select 1 from legal_contracts where own_entity_id=$1 and status='effective' limit 1", [id])).rowCount) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
      await client.query('update own_entities set status=$2,updated_at=now() where id=$1', [id, status])
      await audit(client, actor, 'own_entity.updated', 'own_entity', id)
      return ownEntityFrom((await client.query<MasterDataRow>('select * from own_entities where id=$1', [id])).rows[0]!)
    })
  }
  async deleteOwnEntity(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from own_entities where id=$1 for update', [id])).rowCount) throw new HttpError(404, '自有主体不存在')
      if ((await client.query('select 1 from legal_contracts where own_entity_id=$1 union all select 1 from legal_contract_revisions where own_entity_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '自有主体已有合同引用，不能删除')
      await client.query('delete from own_entities where id=$1', [id])
      await audit(client, actor, 'own_entity.deleted', 'own_entity', id)
    })
  }
  async listProducts() {
    const rows = (await this.pool.query<MasterDataRow>('select * from products order by code')).rows
    return rows.map(productFrom)
  }
  async createProduct(input: CreateProductInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      await requireActiveCategory(client, input.categoryId)
      await client.query("select pg_advisory_xact_lock(hashtext('richer.product-code'))")
      const code = nextProductCode((await client.query<{ code: string }>("select code from products where code ~ '^PRD-[0-9]+$'")).rows.map((row) => row.code))
      const id = randomUUID()
      try {
        await client.query('insert into products(id,code,name,category_id,specification) values($1,$2,$3,$4,$5)', [id, code, required(input.name, '品名'), input.categoryId, input.specification?.trim() || null])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '产品编码已存在')
        throw error
      }
      await audit(client, actor, 'product.created', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }
  async updateProduct(id: string, input: UpdateProductInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '产品状态无效')
      await requireActiveCategory(client, input.categoryId)
      try {
        const result = await client.query('update products set name=$2,category_id=$3,specification=$4,status=$5,updated_at=now() where id=$1 returning id', [id, required(input.name, '品名'), input.categoryId, input.specification?.trim() || null, input.status])
        if (!result.rowCount) throw new HttpError(404, '产品不存在')
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '产品编码已存在')
        throw error
      }
      await audit(client, actor, 'product.updated', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }
  async updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const current = (await client.query<{ category_id: string; status: Product['status'] }>('select category_id,status from products where id=$1 for update', [id])).rows[0]
      if (!current) throw new HttpError(404, '产品不存在')
      const categoryId = input.categoryId ?? current.category_id
      const status = input.status ?? current.status
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
      await requireActiveCategory(client, categoryId)
      await client.query('update products set category_id=$2,status=$3,updated_at=now() where id=$1', [id, categoryId, status])
      await audit(client, actor, 'product.updated', 'product', id)
      return productFrom((await client.query<MasterDataRow>('select * from products where id=$1', [id])).rows[0]!)
    })
  }
  async deleteProduct(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from products where id=$1 for update', [id])).rowCount) throw new HttpError(404, '产品不存在')
      if ((await client.query('select 1 from trade_deals where product_id=$1 union all select 1 from legal_contract_products where product_id=$1 union all select 1 from legal_contract_revision_products where product_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '产品已有业务或合同引用，不能删除')
      await client.query('delete from products where id=$1', [id])
      await audit(client, actor, 'product.deleted', 'product', id)
    })
  }
  async listDeals(actor: RicherActor) {
    return loadDeals(this.pool, actor)
  }
  async getDeal(id: string, actor: RicherActor) {
    return (await loadDeals(this.pool, actor, id))[0] ?? null
  }

  private async requirePartyRole(client: Queryable, partyId: string, role: string) {
    const party = (await client.query<{ id: string; name: string }>("select p.id,p.name from parties p join party_roles pr on pr.party_id=p.id where p.id=$1 and p.status='active' and pr.role=$2 for update of p", [partyId, role])).rows[0]
    if (!party) throw new HttpError(400, `所选往来单位不具备 ${role} 角色`)
    await this.assertFolioSourceAvailable(client, 'parties', partyId)
    return party
  }
  private async contractCommercial(client: Queryable, input: Partial<CreateLegalContractInput>, direction: 'purchase' | 'sale', current?: LegalContract) {
    if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
    const ownEntityId = input.ownEntityId ?? current?.ownEntityId ?? null
    if ((!ownEntityId && !current) || (ownEntityId && !(await client.query("select 1 from own_entities where id=$1 and (status='active' or id=$2) for update", [ownEntityId, current?.ownEntityId ?? ''])).rowCount)) throw new HttpError(400, '请选择启用的合同抬头')
    if (ownEntityId) await this.assertFolioSourceAvailable(client, 'own_entities', ownEntityId)
    const partyId = input.partyId ?? current?.partyId ?? ''
    await this.requirePartyRole(client, partyId, direction === 'purchase' ? 'supplier' : 'customer')
    // customer_title_id is retained only as historical compatibility data.
    const customerTitleId = current?.customerTitleId ?? null
    const currency = input.currency ?? current?.currency ?? null
    if (currency && !['CNY', 'USD', 'HKD', 'EUR'].includes(currency)) throw new HttpError(400, '合同币种无效')
    const quantitySource = input.quantity ?? current?.quantity
    const quantity = quantitySource ? dec(quantitySource, '合同数量', true, 3).toString(3) : null
    const quantityUnit = (input.quantityUnit ?? current?.quantityUnit ?? '').trim() || null
    if (quantityUnit && quantityUnit.length > 40) throw new HttpError(400, '合同数量单位过长')
    const pricingMode = input.pricingMode ?? current?.pricingMode ?? 'unit_price'
    if (pricingMode !== 'unit_price' && pricingMode !== 'total_amount') throw new HttpError(400, '合同计价方式无效')
    const unitPriceSource = pricingMode === 'unit_price' ? input.unitPrice ?? (current?.pricingMode === 'unit_price' ? current.unitPrice : null) : null
    const totalAmountSource = pricingMode === 'total_amount' ? input.totalAmount ?? (current?.pricingMode === 'total_amount' ? current.totalAmount : null) : null
    const unitPrice = unitPriceSource ? dec(unitPriceSource, '合同单价').toString(6) : null
    const totalAmount = totalAmountSource ? dec(totalAmountSource, '合同总价', false, 2).toString(2) : null
    const taxBasis = input.taxBasis ?? current?.taxBasis ?? null
    if (taxBasis && !['tax_inclusive', 'tax_exclusive'].includes(taxBasis)) throw new HttpError(400, '合同计价税基无效')
    const taxRateSource = input.taxRate ?? current?.taxRate
    const taxRateValue = taxRateSource ? dec(taxRateSource, '合同税点', false, 2) : null
    if (taxRateValue?.isGreaterThan(DecimalValue.parse('100'))) throw new HttpError(400, '合同税点不能超过 100%')
    const priceBasis = input.priceBasis ?? current?.priceBasis ?? null
    if (priceBasis && !['delivered', 'ex_works'].includes(priceBasis)) throw new HttpError(400, '合同价格基准无效')
    const paymentDays = input.paymentDays ?? current?.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '合同账期天数无效')
    const executionStartSource = input.executionStartDate ?? current?.executionStartDate
    const executionEndSource = input.executionEndDate ?? current?.executionEndDate
    const executionStartDate = executionStartSource ? validDate(executionStartSource, '合同履行开始日期') : null
    const executionEndDate = executionEndSource ? validDate(executionEndSource, '合同履行结束日期') : null
    if (executionStartDate && executionEndDate && executionEndDate < executionStartDate) throw new HttpError(400, '合同履行结束日期不能早于开始日期')
    const directCosts = (current?.directCosts ?? []).map(cost => ({ label: cost.label, amount: cost.amount }))
    return {
      ownEntityId,
      partyId,
      customerTitleId,
      currency,
      quantity,
      quantityUnit,
      pricingMode,
      unitPrice,
      totalAmount,
      taxBasis,
      taxRate: taxRateValue?.toString(2) ?? null,
      priceBasis,
      paymentDays,
      executionStartDate,
      executionEndDate,
      directCosts
    }
  }
  private async contractProductIds(client: Queryable, inputProductIds: string[] | undefined, deal: TradeDeal, current?: LegalContract) {
    const productIds = (inputProductIds ?? current?.productIds ?? (deal.productId ? [deal.productId] : [])).map(id => id.trim())
    if (!productIds.length) throw new HttpError(400, '请至少选择一个合同产品')
    if (productIds.some(id => !id)) throw new HttpError(400, '合同产品不能为空')
    if (new Set(productIds).size !== productIds.length) throw new HttpError(400, '同一个合同产品不能重复关联')
    if (productIds.length > 50) throw new HttpError(400, '一份合同最多关联 50 个产品')
    const active = (await client.query<{ id: string }>("select id from products where id=any($1::text[]) and (status='active' or id=any($2::text[])) for update", [productIds, current?.productIds ?? []])).rows.map(row => row.id)
    if (active.length !== productIds.length) throw new HttpError(400, '请选择启用的合同产品')
    for (const productId of productIds) await this.assertFolioSourceAvailable(client, 'products', productId)
    return productIds
  }
  async createDeal(input: CreateTradeDealInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const owner = actor.role === 'sales' ? actor.authUserId : required(input.ownerAuthUserId ?? actor.authUserId, '负责人')
      const portfolio = (await client.query<{ id: string; name: string; customer_group_id: string; customer_group_name: string }>("select bp.id,bp.name,bp.customer_group_id,cg.name customer_group_name from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id where bp.id=$1 and bp.status='active' and cg.status='active' for update of bp,cg", [required(input.businessPortfolioId ?? '', '业务组', 120)])).rows[0]
      if (!portfolio) throw new HttpError(400, '请选择启用的业务组')
      await this.assertFolioSourceAvailable(client, 'customer_groups', portfolio.customer_group_id)
      if (input.customerGroupId && input.customerGroupId !== portfolio.customer_group_id) throw new HttpError(400, '客户集团必须与业务组归属一致')
      if (input.customerPartyId) {
        const legacyCustomer = (await client.query<{ customer_group_id: string | null }>("select p.customer_group_id from parties p join party_roles pr on pr.party_id=p.id and pr.role='customer' where p.id=$1 and p.status='active'", [input.customerPartyId])).rows[0]
        if (!legacyCustomer || legacyCustomer.customer_group_id !== portfolio.customer_group_id) throw new HttpError(400, '客户往来单位必须属于业务组的客户集团')
        await this.assertFolioSourceAvailable(client, 'parties', input.customerPartyId)
      }
      const customerGroup = { id: portfolio.customer_group_id, name: portfolio.customer_group_name }
      const prefix = dealCodePrefix(new Date(), customerGroup.name)
      await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [`richer:deal-code:${prefix}`])
      const code = nextDealCode(
        prefix,
        (await client.query<{ code: string }>('select code from trade_deals where code like $1', [`${prefix}-%`])).rows.map(row => row.code)
      )
      const product = (await client.query<{ id: string; category_id: string }>("select p.id,p.category_id from products p join categories c on c.id=p.category_id where p.id=$1 and p.status='active' and c.status='active' for update of p,c", [input.productId])).rows[0]
      if (!product) throw new HttpError(400, '请选择归入启用品类的启用品名')
      await this.assertFolioSourceAvailable(client, 'products', product.id)
      const id = randomUUID()
      try {
        await client.query('insert into trade_deals(id,code,category_id,product_id,customer_group_id,business_portfolio_id,customer_party_id,owner_auth_user_id,committed_quantity,execution_start_date,execution_end_date,currency,current_terms_version) values($1,$2,$3,$4,$5,$6,$7,$8,null,null,null,null,0)', [id, code, product.category_id, product.id, customerGroup.id, portfolio.id, input.customerPartyId ?? null, owner])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '业务编号已存在')
        throw error
      }
      assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'products', sourceRecordId: product.id }, { sourceTable: 'customer_groups', sourceRecordId: customerGroup.id }, { sourceTable: 'parties', sourceRecordId: input.customerPartyId ?? null }])
      await replaceFolioReferences(client, 'trade_deal', id, input.folioReferences)
      await audit(client, actor, 'trade_deal.created', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }
  async updateDeal(id: string, input: UpdateTradeDealInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const deal = (await client.query<DealRow>(`select td.*,c.name category,p.name product_name,cg.name customer_group_name,bp.name business_portfolio_name,customer.name customer_name from trade_deals td join categories c on c.id=td.category_id left join products p on p.id=td.product_id left join customer_groups cg on cg.id=td.customer_group_id left join business_portfolios bp on bp.id=td.business_portfolio_id left join parties customer on customer.id=td.customer_party_id where td.id=$1${visibleSql(actor)} for update of td`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以编辑')
      let customerGroupId = deal.customer_group_id
      let customerPartyId = deal.customer_party_id
      let businessPortfolioId = deal.business_portfolio_id
      if (input.businessPortfolioId !== undefined) {
        const portfolio = (await client.query<{ id: string; customer_group_id: string; status: BusinessPortfolio['status'] }>('select id,customer_group_id,status from business_portfolios where id=$1 for update', [required(input.businessPortfolioId, '业务组', 120)])).rows[0]
        if (!portfolio) throw new HttpError(400, '业务组不存在')
        const moving = portfolio.id !== deal.business_portfolio_id
        if (moving && portfolio.status !== 'active') throw new HttpError(409, '归档业务组不能接收业务')
        if (customerGroupId && portfolio.customer_group_id !== customerGroupId) throw new HttpError(409, '业务只能移动到同一客户集团的业务组')
        if (!customerGroupId) {
          if (actor.role !== 'admin' && actor.role !== 'finance') throw new HttpError(403, '只有管理员或财务可以为历史业务补绑客户集团')
          if (!(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [portfolio.customer_group_id])).rowCount) throw new HttpError(400, '请选择启用的客户集团')
          const conflict = await client.query(
            `select td.customer_party_id from trade_deals td left join parties p on p.id=td.customer_party_id where td.id=$1 and td.customer_party_id is not null and p.customer_group_id is distinct from $2
             union all
             select lc.party_id from legal_contracts lc left join parties p on p.id=lc.party_id where lc.deal_id=$1 and lc.direction='sale' and p.customer_group_id is distinct from $2
             union all
             select lcr.party_id from legal_contract_revisions lcr join legal_contracts lc on lc.id=lcr.contract_id left join parties p on p.id=lcr.party_id where lc.deal_id=$1 and lc.direction='sale' and p.customer_group_id is distinct from $2
             union all
             select dlt.party_id from deal_terms_versions dtv join deal_leg_terms dlt on dlt.terms_version_id=dtv.id left join parties p on p.id=dlt.party_id where dtv.deal_id=$1 and dlt.direction='sale' and p.customer_group_id is distinct from $2
             limit 1`,
            [id, portfolio.customer_group_id]
          )
          if (conflict.rowCount) throw new HttpError(409, '所选客户集团与历史销售往来单位不一致，不能补绑')
          customerGroupId = portfolio.customer_group_id
        }
        businessPortfolioId = portfolio.id
      }
      if (input.customerGroupId !== undefined && input.customerGroupId !== customerGroupId) throw new HttpError(400, '客户集团必须与业务组归属一致')
      if (input.customerPartyId !== undefined) {
        customerPartyId = input.customerPartyId
        const legacyCustomer = (await client.query<{ customer_group_id: string | null }>("select p.customer_group_id from parties p join party_roles pr on pr.party_id=p.id and pr.role='customer' where p.id=$1 and p.status='active'", [input.customerPartyId])).rows[0]
        if (!legacyCustomer || legacyCustomer.customer_group_id !== customerGroupId) throw new HttpError(400, '客户往来单位必须属于业务组的客户集团')
        await this.assertFolioSourceAvailable(client, 'parties', input.customerPartyId)
      }
      if (input.ownerAuthUserId !== undefined && actor.role === 'sales') throw new HttpError(403, '业务员不能更换业务负责人')
      let productId = deal.product_id
      let categoryId = deal.category_id
      if (input.productId !== undefined && input.productId !== deal.product_id) {
        if ((await client.query('select 1 from legal_contracts where deal_id=$1 union all select 1 from executions where deal_id=$1 union all select 1 from settlement_periods where deal_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '已有合同、执行或结算证据的业务不能更换品名')
        const product = (await client.query<{ id: string; category_id: string }>("select p.id,p.category_id from products p join categories c on c.id=p.category_id where p.id=$1 and p.status='active' and c.status='active' for update of p,c", [required(input.productId, '品名', 120)])).rows[0]
        if (!product) throw new HttpError(400, '请选择归入启用品类的启用品名')
        await this.assertFolioSourceAvailable(client, 'products', product.id)
        productId = product.id
        categoryId = product.category_id
      }
      await client.query('update trade_deals set customer_group_id=$2,business_portfolio_id=$3,customer_party_id=$4,product_id=$5,category_id=$6,owner_auth_user_id=$7,updated_at=now() where id=$1', [id, customerGroupId, businessPortfolioId, customerPartyId, productId, categoryId, input.ownerAuthUserId === undefined ? deal.owner_auth_user_id : required(input.ownerAuthUserId, '负责人')])
      assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'products', sourceRecordId: productId }, { sourceTable: 'customer_groups', sourceRecordId: customerGroupId }, { sourceTable: 'parties', sourceRecordId: customerPartyId }])
      const folioTransition = await replaceFolioReferences(client, 'trade_deal', id, input.folioReferences)
      if (folioTransition.changed && folioTransition.previous.length) await audit(client, actor, 'folio_reference.reselected', 'trade_deal', id)
      await audit(client, actor, 'trade_deal.updated', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }
  async deleteDeal(id: string, actor: RicherActor) {
    await withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const deal = (await client.query<{ status: TradeDeal['status'] }>(`select status from trade_deals td where id=$1${visibleSql(actor)} for update`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的空业务可以删除')
      const evidence = await client.query(
        `select 1 from deal_terms_versions where deal_id=$1
         union all select 1 from legal_contracts where deal_id=$1
         union all select 1 from executions where deal_id=$1
         union all select 1 from settlement_periods where deal_id=$1
         union all select 1 from document_links where linked_type='trade_deal' and linked_id=$1
         limit 1`,
        [id]
      )
      if (evidence.rowCount) throw new HttpError(409, '业务已有合同、订单、对账或文件，不能删除')
      await audit(client, actor, 'trade_deal.deleted', 'trade_deal', id)
      await client.query('delete from trade_deals where id=$1', [id])
    })
  }
  async archiveDeal(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const deal = (await client.query<{ status: TradeDeal['status'] }>(`select status from trade_deals td where id=$1${visibleSql(actor)} for update`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以归档')
      await client.query("update trade_deals set status='closed',updated_at=now() where id=$1", [id])
      await audit(client, actor, 'trade_deal.archived', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }
  async listExecutions(actor: RicherActor, dealId?: string) {
    return loadExecutions(this.pool, actor, dealId)
  }
  async createExecution(input: CreateExecutionInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
      const fingerprint = requestFingerprint({
        dealId: input.dealId,
        purchaseContractId: input.purchaseContractId ?? null,
        saleContractId: input.saleContractId ?? null,
        purchaseExecutionBasisId: input.purchaseExecutionBasisId ?? null,
        saleExecutionBasisId: input.saleExecutionBasisId ?? null,
        executionDate: input.executionDate,
        quantity: input.quantity,
        reference: input.reference?.trim() || ''
      })
      const params = actor.role === 'sales' ? [input.dealId, actor.authUserId] : [input.dealId]
      const deal = (
        await client.query<
          QueryResultRow & {
            id: string
            committed_quantity: string | null
            execution_start_date: string | null
            execution_end_date: string | null
            current_terms_version: number
            customer_group_id: string | null
            customer_party_id: string | null
            status: string
          }
        >(`select td.* from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)
      ).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      const replayId = await idempotencyReplay(client, 'execution', key, actor, fingerprint)
      if (replayId)
        return (
          (await loadExecutions(client, actor)).find(row => row.id === replayId) ??
          (() => {
            throw new HttpError(409, '幂等请求资源已不可见')
          })()
        )
      if (deal.status !== 'active') throw new HttpError(409, '仅进行中的业务可以录入执行')
      if (!deal.customer_group_id) throw new HttpError(409, '历史业务必须先补绑客户集团，才能登记订单')
      if (input.purchaseExecutionBasisId || input.saleExecutionBasisId) {
        if (!input.purchaseExecutionBasisId || !input.saleExecutionBasisId) throw new HttpError(400, '必须同时选择采购执行依据和销售执行依据')
        await client.query('select id from execution_bases where id=any($1::text[]) order by id for update', [[input.purchaseExecutionBasisId, input.saleExecutionBasisId]])
        const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, deal.id)
        const purchase = contracts.find(contract => contract.executionBases?.some(basis => basis.id === input.purchaseExecutionBasisId))
        const sale = contracts.find(contract => contract.executionBases?.some(basis => basis.id === input.saleExecutionBasisId))
        const purchaseBasis = purchase?.executionBases?.find(basis => basis.id === input.purchaseExecutionBasisId)
        const saleBasis = sale?.executionBases?.find(basis => basis.id === input.saleExecutionBasisId)
        if (!purchase || !sale || !purchaseBasis || !saleBasis || purchase.direction !== 'purchase' || sale.direction !== 'sale' || purchaseBasis.entryStatus !== 'completed' || saleBasis.entryStatus !== 'completed') throw new HttpError(400, '所选采购或销售执行依据与业务不匹配')
        if (!(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [sale.partyId, deal.customer_group_id])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
        if (!(await client.query('select 1 from contract_links where purchase_contract_id=$1 and sale_contract_id=$2 for key share', [purchase.id, sale.id])).rowCount) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
        const date = validDate(input.executionDate, '执行日期')
        assertContractExecutableOn(purchase, purchase.legalEvents ?? [], date)
        assertContractExecutableOn(sale, sale.legalEvents ?? [], date)
        if ((purchaseBasis.validFrom && date < purchaseBasis.validFrom) || (purchaseBasis.validTo && date > purchaseBasis.validTo) || (saleBasis.validFrom && date < saleBasis.validFrom) || (saleBasis.validTo && date > saleBasis.validTo)) throw new HttpError(400, '订单履行日期不在所选执行依据期间')
        const purchaseInterval = priceIntervalAppliesOn(purchaseBasis, date)
        const saleInterval = priceIntervalAppliesOn(saleBasis, date)
        if (!purchaseInterval || !saleInterval) throw new HttpError(409, '订单履行日期没有唯一有效的采购或销售价格区间')
        if (!purchaseBasis.quantity || !saleBasis.quantity || !purchaseBasis.quantityUnit || purchaseBasis.quantityUnit !== saleBasis.quantityUnit || !purchaseInterval.currency || purchaseInterval.currency !== saleInterval.currency || !purchaseInterval.taxBasis || !saleInterval.taxBasis || !purchaseInterval.priceBasis || !saleInterval.priceBasis) throw new HttpError(409, '所选执行依据的币种、数量单位或价格条款不完整/不一致')
        if ((await client.query('select 1 from settlement_periods where legal_contract_id=any($1::text[]) and current_revision>0 and $2 between period_start and period_end limit 1', [[purchase.id, sale.id], date])).rowCount) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增订单')
        const quantity = dec(input.quantity, '执行数量', true, 3)
        const purchaseConsumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where purchase_execution_basis_id=$1', [purchaseBasis.id])).rows[0]!.total)
        const saleConsumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where sale_execution_basis_id=$1', [saleBasis.id])).rows[0]!.total)
        if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchaseBasis.quantity))) throw new HttpError(409, '订单数量超过采购执行依据的剩余数量')
        if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(saleBasis.quantity))) throw new HttpError(409, '订单数量超过销售执行依据的剩余数量')
        const purchaseUnitPrice = effectiveContractUnitPrice({ ...purchaseInterval, quantity: purchaseBasis.quantity })
        const saleUnitPrice = effectiveContractUnitPrice({ ...saleInterval, quantity: saleBasis.quantity })
        if (!purchaseUnitPrice || !saleUnitPrice) throw new HttpError(409, '所选价格区间无法形成订单计价依据')
        const id = randomUUID()
        const candidate = { id, quantity: quantity.toString(3) }
        const dealExecutions = await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)
        const purchaseExecutions = dealExecutions.filter(row => row.purchasePriceIntervalId === purchaseInterval.id).map(row => ({ id: row.id, quantity: row.quantity }))
        const saleExecutions = dealExecutions.filter(row => row.salePriceIntervalId === saleInterval.id).map(row => ({ id: row.id, quantity: row.quantity }))
        const affectedExecutionIds = [...new Set([...purchaseExecutions, ...saleExecutions].map(row => row.id))]
        const reallocates = purchaseInterval.pricingMode === 'total_amount' || saleInterval.pricingMode === 'total_amount' || purchaseInterval.directCosts.length > 0 || saleInterval.directCosts.length > 0
        if (reallocates && affectedExecutionIds.length && (await client.query('select 1 from settlement_lines where execution_id=any($1::text[]) limit 1', [affectedExecutionIds])).rowCount) throw new HttpError(409, '所选价格区间已有已确认结算的订单，不能新增会重分摊历史金额的订单')
        const nextPurchaseExecutions = [...purchaseExecutions, candidate]
        const nextSaleExecutions = [...saleExecutions, candidate]
        const purchaseAmounts = totalPriceAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
        const saleAmounts = totalPriceAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
        const purchaseDirect = directCostAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
        const saleDirect = directCostAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
        const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
        try {
          await client.query('insert into executions(id,deal_id,purchase_contract_id,sale_contract_id,purchase_contract_revision_id,sale_contract_revision_id,purchase_execution_basis_id,sale_execution_basis_id,purchase_price_interval_id,sale_price_interval_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [id, deal.id, purchase.id, sale.id, purchaseInterval.contractRevisionId, saleInterval.contractRevisionId, purchaseBasis.id, saleBasis.id, purchaseInterval.id, saleInterval.id, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
        } catch (error) {
          if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
          throw error
        }
        await insertSnapshot(client, businessProfitSnapshot({ executionId: id, dealId: deal.id, termsVersion: null, taxBasis: saleInterval.taxBasis, quantity: quantity.toString(3), committedQuantity: saleBasis.quantity, purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchaseAmounts?.get(id), revenueAmount: saleAmounts?.get(id), purchasePriceBasis: purchaseInterval.priceBasis, salePriceBasis: saleInterval.priceBasis, directCosts: [...purchaseInterval.directCosts, ...saleInterval.directCosts], allocatedDirectCostAmount }))
        const directAllocationFor = (execution: Execution, direction: 'purchase' | 'sale') => {
          const intervalId = direction === 'purchase' ? execution.purchasePriceIntervalId : execution.salePriceIntervalId
          if (!intervalId) return '0'
          if (direction === 'purchase' && intervalId === purchaseInterval.id) return purchaseDirect.get(execution.id) ?? '0'
          if (direction === 'sale' && intervalId === saleInterval.id) return saleDirect.get(execution.id) ?? '0'
          const basisId = direction === 'purchase' ? execution.purchaseExecutionBasisId : execution.saleExecutionBasisId
          const basis = contracts.flatMap(contract => contract.executionBases ?? []).find(row => row.id === basisId)
          const interval = basis?.priceIntervals.find(row => row.id === intervalId)
          if (!basis?.quantity || !interval) throw new HttpError(409, '历史订单冻结的执行依据或价格区间证据不完整')
          const sameInterval = dealExecutions.filter(row => (direction === 'purchase' ? row.purchasePriceIntervalId : row.salePriceIntervalId) === intervalId)
          return directCostAllocations({ ...interval, quantity: basis.quantity }, sameInterval).get(execution.id) ?? '0'
        }
        for (const previousId of affectedExecutionIds) {
          const previous = dealExecutions.find(row => row.id === previousId)!
          const nextPurchaseCost = previous.purchasePriceIntervalId === purchaseInterval.id ? purchaseAmounts?.get(previous.id) : undefined
          const nextRevenue = previous.salePriceIntervalId === saleInterval.id ? saleAmounts?.get(previous.id) : undefined
          const nextDirect = DecimalValue.parse(directAllocationFor(previous, 'purchase')).add(DecimalValue.parse(directAllocationFor(previous, 'sale'))).toString(2)
          await this.refreshSnapshot(client, previous.id, actor, { purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue, allocatedDirectCostAmount: nextDirect })
        }
        await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
        await audit(client, actor, 'execution.posted', 'execution', id)
        return (await loadExecutions(client, actor)).find(row => row.id === id)!
      }
      if (input.purchaseContractId || input.saleContractId) {
        if (!input.purchaseContractId || !input.saleContractId) throw new HttpError(400, '必须同时选择采购合同和销售合同')
        await client.query('select id from legal_contracts where id=any($1::text[]) order by id for update', [[input.purchaseContractId, input.saleContractId]])
        const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, deal.id)
        const purchase = contracts.find(contract => contract.id === input.purchaseContractId)
        const sale = contracts.find(contract => contract.id === input.saleContractId)
        if (!purchase || !sale || purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '所选采购合同或销售合同与业务不匹配')
        if (deal.customer_group_id ? !(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [sale.partyId, deal.customer_group_id])).rowCount : sale.partyId !== deal.customer_party_id) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
        const documentRows = await client.query<{ contract_id: string }>('select contract_id from contract_document_heads where contract_id=any($1::text[])', [[purchase.id, sale.id]])
        if (purchase.status !== 'effective' || sale.status !== 'effective' || documentRows.rowCount !== 2) throw new HttpError(409, '执行只能关联已生效且主件齐备的采购合同和销售合同')
        const purchaseUnitPrice = effectiveContractUnitPrice(purchase)
        const saleUnitPrice = effectiveContractUnitPrice(sale)
        if (!purchase.quantity || !sale.quantity || purchase.quantity !== sale.quantity || !purchase.quantityUnit || purchase.quantityUnit !== sale.quantityUnit || !purchase.currency || purchase.currency !== sale.currency || !purchaseUnitPrice || !saleUnitPrice || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis || !purchase.executionStartDate || !purchase.executionEndDate || !sale.executionStartDate || !sale.executionEndDate) throw new HttpError(409, '所选合同条款不完整，或采购与销售合同的币种、数量单位、数量不一致')
        const date = validDate(input.executionDate, '执行日期')
        if (date < purchase.executionStartDate || date > purchase.executionEndDate || date < sale.executionStartDate || date > sale.executionEndDate || (purchase.effectiveDate && date < purchase.effectiveDate) || (purchase.expiryDate && date > purchase.expiryDate) || (sale.effectiveDate && date < sale.effectiveDate) || (sale.expiryDate && date > sale.expiryDate)) throw new HttpError(400, '执行日期不在所选合同共同有效及履行区间')
        if ((await client.query('select 1 from settlement_periods where legal_contract_id=any($1::text[]) and current_revision>0 and $2 between period_start and period_end limit 1', [[purchase.id, sale.id], date])).rowCount) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增执行')
        const purchaseRevision = purchase.revisions.at(-1)!
        const saleRevision = sale.revisions.at(-1)!
        const quantity = dec(input.quantity, '执行数量', true, 3)
        if (!(await client.query('select 1 from contract_links where purchase_contract_id=$1 and sale_contract_id=$2 for key share', [purchase.id, sale.id])).rowCount) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
        const dealExecutions = await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)
        const purchaseConsumed = sumDecimals(dealExecutions.filter(row => row.purchaseContractId === purchase.id).map(row => DecimalValue.parse(row.quantity)))
        const saleConsumed = sumDecimals(dealExecutions.filter(row => row.saleContractId === sale.id).map(row => DecimalValue.parse(row.quantity)))
        if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchase.quantity))) throw new HttpError(409, '执行数量超过采购合同的剩余数量')
        if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(sale.quantity))) throw new HttpError(409, '执行数量超过销售合同的剩余数量')
        const directCosts = [...purchaseRevision.directCosts, ...saleRevision.directCosts]
        const id = randomUUID()
        const candidate = { id, quantity: quantity.toString(3), purchaseContractRevisionId: purchaseRevision.id, saleContractRevisionId: saleRevision.id }
        const purchaseReallocates = purchaseRevision.pricingMode === 'total_amount' || purchaseRevision.directCosts.some(cost => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
        const saleReallocates = saleRevision.pricingMode === 'total_amount' || saleRevision.directCosts.some(cost => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
        const affectedExecutionIds = dealExecutions.filter(row => (purchaseReallocates && row.purchaseContractRevisionId === purchaseRevision.id) || (saleReallocates && row.saleContractRevisionId === saleRevision.id)).map(row => row.id)
        if (affectedExecutionIds.length && (await client.query('select 1 from settlement_lines where execution_id=any($1::text[]) limit 1', [affectedExecutionIds])).rowCount) throw new HttpError(409, '所选合同已有已确认结算的订单，不能新增会重分摊历史金额的订单')
        const revision = (revisionId: string) => contracts.flatMap(contract => contract.revisions).find(row => row.id === revisionId)!
        const revisionExecutions = (direction: 'purchase' | 'sale', revisionId: string) => [
          ...dealExecutions.filter(row => direction === 'purchase' ? row.purchaseContractRevisionId === revisionId : row.saleContractRevisionId === revisionId),
          ...((direction === 'purchase' ? candidate.purchaseContractRevisionId : candidate.saleContractRevisionId) === revisionId ? [candidate] : []),
        ]
        const purchaseExecutions = revisionExecutions('purchase', purchaseRevision.id)
        const saleExecutions = revisionExecutions('sale', saleRevision.id)
        const purchaseAmounts = totalPriceAllocations(purchaseRevision, purchaseExecutions)
        const saleAmounts = totalPriceAllocations(saleRevision, saleExecutions)
        const purchaseDirect = directCostAllocations(purchaseRevision, purchaseExecutions)
        const saleDirect = directCostAllocations(saleRevision, saleExecutions)
        const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
        try {
          await client.query('insert into executions(id,deal_id,purchase_contract_id,sale_contract_id,purchase_contract_revision_id,sale_contract_revision_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, deal.id, purchase.id, sale.id, purchaseRevision.id, saleRevision.id, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
        } catch (error) {
          if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
          throw error
        }
        await insertSnapshot(
          client,
          businessProfitSnapshot({
            executionId: id,
            dealId: deal.id,
            termsVersion: null,
            taxBasis: sale.taxBasis,
            quantity: quantity.toString(3),
            committedQuantity: sale.quantity,
            purchaseUnitPrice,
            saleUnitPrice,
            purchaseCostAmount: purchaseAmounts?.get(id),
            revenueAmount: saleAmounts?.get(id),
            purchasePriceBasis: purchase.priceBasis,
            salePriceBasis: sale.priceBasis,
            directCosts,
            allocatedDirectCostAmount
          })
        )
        const affected = dealExecutions.filter(row => row.purchaseContractRevisionId === purchaseRevision.id || row.saleContractRevisionId === saleRevision.id)
        for (const row of affected) {
          const previousPurchase = revision(row.purchaseContractRevisionId!)
          const previousSale = revision(row.saleContractRevisionId!)
          const previousPurchaseExecutions = revisionExecutions('purchase', previousPurchase.id)
          const previousSaleExecutions = revisionExecutions('sale', previousSale.id)
          const nextPurchaseCost = totalPriceAllocations(previousPurchase, previousPurchaseExecutions)?.get(row.id)
          const nextRevenue = totalPriceAllocations(previousSale, previousSaleExecutions)?.get(row.id)
          const nextDirectCost = DecimalValue.parse(directCostAllocations(previousPurchase, previousPurchaseExecutions).get(row.id) ?? '0').add(DecimalValue.parse(directCostAllocations(previousSale, previousSaleExecutions).get(row.id) ?? '0')).toString(2)
          if (row.profitSnapshot.allocatedDirectCostAmount !== nextDirectCost || (nextPurchaseCost !== undefined && row.profitSnapshot.purchaseCostAmount !== nextPurchaseCost) || (nextRevenue !== undefined && row.profitSnapshot.revenueAmount !== nextRevenue)) {
            await this.refreshSnapshot(client, row.id, actor, { allocatedDirectCostAmount: nextDirectCost, purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue })
          }
        }
        await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
        await audit(client, actor, 'execution.posted', 'execution', id)
        return (await loadExecutions(client, actor)).find(row => row.id === id)!
      }
      if (!deal.committed_quantity || !deal.execution_start_date || !deal.execution_end_date || deal.current_terms_version === 0) throw new HttpError(409, '请先在业务下完整建立采购合同和销售合同')
      const date = validDate(input.executionDate, '执行日期')
      if (date < deal.execution_start_date || date > deal.execution_end_date) throw new HttpError(400, '执行日期不在业务执行区间')
      if ((await client.query('select 1 from settlement_periods where deal_id=$1 and current_revision>0 limit 1', [deal.id])).rowCount) throw new HttpError(409, '已确认过结算的业务不能新增执行')
      const quantity = dec(input.quantity, '执行数量', true, 3)
      const consumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where deal_id=$1', [deal.id])).rows[0]!.total)
      if (consumed.add(quantity).isGreaterThan(DecimalValue.parse(deal.committed_quantity))) throw new HttpError(409, '执行数量超过业务剩余数量')
      const terms = (await loadDeals(client, { ...actor, role: 'admin' }, deal.id))[0]!.terms.find(term => term.version === deal.current_terms_version)!
      const termsId = (await client.query<{ id: string }>('select id from deal_terms_versions where deal_id=$1 and version=$2', [deal.id, deal.current_terms_version])).rows[0]!.id
      const previous = (await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)).filter(row => row.termsVersion === terms.version)
      const directCostTotal = sumDecimals(terms.directCosts.map(cost => DecimalValue.parse(cost.amount)))
      const sameTermsConsumed = sumDecimals(previous.map(row => DecimalValue.parse(row.quantity)))
      const accrued = directCostTotal.multiply(sameTermsConsumed.add(quantity)).divide(DecimalValue.parse(deal.committed_quantity))
      const id = randomUUID()
      const allocations = allocateMoneyByWeights(accrued, [
        ...previous.map(row => ({
          key: row.id,
          weight: DecimalValue.parse(row.quantity)
        })),
        { key: id, weight: quantity }
      ])
      try {
        await client.query('insert into executions(id,deal_id,terms_version_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8)', [id, deal.id, termsId, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
        throw error
      }
      await insertSnapshot(
        client,
        businessProfitSnapshot({
          executionId: id,
          dealId: deal.id,
          termsVersion: terms.version,
          taxBasis: terms.taxBasis,
          quantity: quantity.toString(3),
          committedQuantity: deal.committed_quantity,
          purchaseUnitPrice: terms.purchaseUnitPrice,
          saleUnitPrice: terms.saleUnitPrice,
          purchasePriceBasis: terms.purchasePriceBasis,
          salePriceBasis: terms.salePriceBasis,
          directCosts: terms.directCosts,
          allocatedDirectCostAmount: allocations.get(id)
        })
      )
      for (const row of previous) if (row.profitSnapshot.allocatedDirectCostAmount !== allocations.get(row.id)) await this.refreshSnapshot(client, row.id, actor, { allocatedDirectCostAmount: allocations.get(row.id) })
      await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
      await audit(client, actor, 'execution.posted', 'execution', id)
      return (await loadExecutions(client, actor)).find(row => row.id === id)!
    })
  }
  async listFreight(actor: RicherActor) {
    const params = actor.role === 'sales' ? [actor.authUserId] : []
    const rows = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          carrier_party_id: string
          reference: string
          amount: string
          borne_by: FreightOrder['borneBy']
          status: 'allocated'
          created_at: Date
        }
      >(`select distinct fo.* from freight_orders fo join freight_allocations fa on fa.freight_order_id=fo.id join executions e on e.id=fa.execution_id join trade_deals td on td.id=e.deal_id where true${actor.role === 'sales' ? ' and td.owner_auth_user_id=$1' : ''} order by fo.created_at desc`, params)
    ).rows
    if (!rows.length) return []
    const folioReferences = await folioReferencesByOwner(this.pool, 'freight_order', rows.map(row => row.id))
    const allocationParams: unknown[] = [rows.map(row => row.id)]
    const allocationScope = actor.role === 'sales' ? (allocationParams.push(actor.authUserId), ' and td.owner_auth_user_id=$2') : ''
    const allocations = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          freight_order_id: string
          execution_id: string
          amount: string
        }
      >(`select fa.* from freight_allocations fa join executions e on e.id=fa.execution_id join trade_deals td on td.id=e.deal_id where fa.freight_order_id=any($1::text[])${allocationScope} order by fa.execution_id`, allocationParams)
    ).rows
    return rows.map((row): FreightOrder => {
      const visibleAllocations = allocations.filter(allocation => allocation.freight_order_id === row.id)
      return {
        id: row.id,
        carrierPartyId: row.carrier_party_id,
        reference: row.reference,
        amount: actor.role === 'sales' ? sumDecimals(visibleAllocations.map(allocation => DecimalValue.parse(allocation.amount))).toString(2) : row.amount,
        borneBy: row.borne_by,
        status: row.status,
        createdAt: nowIso(row.created_at),
        ...(folioReferences.get(row.id)?.length ? { folioReferences: folioReferences.get(row.id) } : {}),
        allocations: visibleAllocations.map(allocation => ({
          id: allocation.id,
          executionId: allocation.execution_id,
          amount: allocation.amount,
          basis: 'quantity'
        }))
      }
    })
  }
  async createFreight(input: CreateFreightInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!Array.isArray(input.executionIds)) throw new HttpError(400, 'executionIds 必须是数组')
      const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
      const ids = [...new Set(input.executionIds)].sort()
      if (!ids.length) throw new HttpError(400, '至少选择一条执行记录')
      const borneBy = input.borneBy ?? 'company'
      if (!['company', 'supplier', 'customer'].includes(borneBy)) throw new HttpError(400, 'borneBy 无效')
      const fingerprint = requestFingerprint({
        carrierPartyId: input.carrierPartyId,
        reference: input.reference.trim(),
        amount: input.amount,
        borneBy,
        executionIds: ids
      })
      const total = dec(input.amount, '运费金额', true, 2)
      const params: unknown[] = [ids]
      let scope = ''
      if (actor.role === 'sales') {
        params.push(actor.authUserId)
        scope = ' and td.owner_auth_user_id=$2'
      }
      const candidates = (
        await client.query<
          QueryResultRow & {
            id: string
            deal_id: string
            quantity: string
            owner_auth_user_id: string
            currency: Currency
          }
        >(`select e.id,e.deal_id,e.quantity,td.owner_auth_user_id,coalesce(sc.currency,td.currency) currency from executions e join trade_deals td on td.id=e.deal_id left join legal_contracts sc on sc.id=e.sale_contract_id where e.id=any($1::text[])${scope} order by e.id`, params)
      ).rows
      if (candidates.length !== ids.length) throw new HttpError(404, '执行记录不存在')
      if (new Set(candidates.map(row => row.owner_auth_user_id)).size !== 1) throw new HttpError(400, '一张运费单不能跨业务负责人分摊')
      if (new Set(candidates.map(row => row.currency)).size !== 1) throw new HttpError(400, '一张运费单不能跨币种分摊')
      const dealIds = [...new Set(candidates.map(row => row.deal_id))].sort()
      await client.query('select id from trade_deals where id=any($1::text[]) order by id for update', [dealIds])
      const replayId = await idempotencyReplay(client, 'freight', key, actor, fingerprint)
      if (replayId)
        return (
          (await this.loadFreight(client, actor, replayId))[0] ??
          (() => {
            throw new HttpError(409, '幂等请求资源已不可见')
          })()
        )
      await this.requirePartyRole(client, input.carrierPartyId, 'carrier')
      const executionRows = (await client.query<QueryResultRow & { id: string; deal_id: string; quantity: string }>(`select e.id,e.deal_id,e.quantity from executions e join trade_deals td on td.id=e.deal_id where e.id=any($1::text[])${scope} order by e.id for update of e`, params)).rows
      if (executionRows.length !== ids.length) throw new HttpError(404, '执行记录不存在')
      if ((await client.query('select 1 from settlement_periods sp join executions e on e.deal_id=sp.deal_id and e.execution_date between sp.period_start and sp.period_end where e.id=any($1::text[]) and sp.current_revision>0 limit 1', [ids])).rowCount) throw new HttpError(409, '已确认过的结算期间禁止新增运费分摊')
      const shares = allocateMoneyByWeights(
        total,
        executionRows.map(row => ({
          key: row.id,
          weight: DecimalValue.parse(row.quantity)
        }))
      )
      const orderId = randomUUID()
      try {
        await client.query('insert into freight_orders(id,carrier_party_id,reference,amount,borne_by,idempotency_key) values($1,$2,$3,$4,$5,$6)', [orderId, input.carrierPartyId, required(input.reference, '运费单号', 120), total.toString(2), borneBy, key])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
        throw error
      }
      await replaceFolioReferences(client, 'freight_order', orderId, input.folioReferences)
      for (const row of executionRows) await client.query('insert into freight_allocations(id,freight_order_id,execution_id,amount) values($1,$2,$3,$4)', [randomUUID(), orderId, row.id, shares.get(row.id)])
      if (borneBy === 'company') for (const row of executionRows) await this.refreshSnapshot(client, row.id, actor)
      await recordIdempotency(client, 'freight', key, actor, fingerprint, orderId)
      await audit(client, actor, 'freight.allocated', 'freight_order', orderId)
      const allocations = (await client.query<QueryResultRow & { id: string; execution_id: string; amount: string }>('select * from freight_allocations where freight_order_id=$1 order by execution_id', [orderId])).rows
      return {
        id: orderId,
        carrierPartyId: input.carrierPartyId,
        reference: input.reference.trim(),
        amount: total.toString(2),
        borneBy,
        status: 'allocated' as const,
        createdAt: new Date().toISOString(),
        allocations: allocations.map(row => ({
          id: row.id,
          executionId: row.execution_id,
          amount: row.amount,
          basis: 'quantity' as const
        }))
      }
    })
  }
  private async loadFreight(queryable: Queryable, actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let where = 'where true'
    if (id) {
      params.push(id)
      where += ` and fo.id=$${params.length}`
    }
    if (actor.role === 'sales') {
      params.push(actor.authUserId)
      where += ` and td.owner_auth_user_id=$${params.length}`
    }
    const rows = (
      await queryable.query<
        QueryResultRow & {
          id: string
          carrier_party_id: string
          reference: string
          amount: string
          borne_by: FreightOrder['borneBy']
          status: 'allocated'
          created_at: Date
        }
      >(`select distinct fo.* from freight_orders fo join freight_allocations fa on fa.freight_order_id=fo.id join executions e on e.id=fa.execution_id join trade_deals td on td.id=e.deal_id ${where} order by fo.created_at desc`, params)
    ).rows
    if (!rows.length) return []
    const folioReferences = await folioReferencesByOwner(queryable, 'freight_order', rows.map(row => row.id))
    const allocationParams: unknown[] = [rows.map(row => row.id)]
    const scope = actor.role === 'sales' ? (allocationParams.push(actor.authUserId), ' and td.owner_auth_user_id=$2') : ''
    const allocations = (
      await queryable.query<
        QueryResultRow & {
          id: string
          freight_order_id: string
          execution_id: string
          amount: string
        }
      >(`select fa.* from freight_allocations fa join executions e on e.id=fa.execution_id join trade_deals td on td.id=e.deal_id where fa.freight_order_id=any($1::text[])${scope} order by fa.execution_id`, allocationParams)
    ).rows
    return rows.map((row): FreightOrder => {
      const visibleAllocations = allocations.filter(allocation => allocation.freight_order_id === row.id)
      return {
        id: row.id,
        carrierPartyId: row.carrier_party_id,
        reference: row.reference,
        amount: actor.role === 'sales' ? sumDecimals(visibleAllocations.map(allocation => DecimalValue.parse(allocation.amount))).toString(2) : row.amount,
        borneBy: row.borne_by,
        status: row.status,
        createdAt: nowIso(row.created_at),
        ...(folioReferences.get(row.id)?.length ? { folioReferences: folioReferences.get(row.id) } : {}),
        allocations: visibleAllocations.map(allocation => ({
          id: allocation.id,
          executionId: allocation.execution_id,
          amount: allocation.amount,
          basis: 'quantity'
        }))
      }
    })
  }
  private async refreshSnapshot(client: PoolClient, executionId: string, actor: RicherActor, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) {
    const execution = (await loadExecutions(client, { ...actor, role: 'admin' })).find(row => row.id === executionId)!
    const deal = (await loadDeals(client, { ...actor, role: 'admin' }, execution.dealId))[0]!
    const freight = (await client.query<{ amount: string }>("select fa.amount from freight_allocations fa join freight_orders fo on fo.id=fa.freight_order_id where fa.execution_id=$1 and fo.borne_by='company'", [executionId])).rows.map(row => row.amount)
    if (execution.purchaseExecutionBasisId && execution.saleExecutionBasisId && execution.purchasePriceIntervalId && execution.salePriceIntervalId) {
      const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, execution.dealId)
      const bases = contracts.flatMap(contract => contract.executionBases ?? [])
      const purchaseBasis = bases.find(basis => basis.id === execution.purchaseExecutionBasisId)
      const saleBasis = bases.find(basis => basis.id === execution.saleExecutionBasisId)
      const purchase = purchaseBasis?.priceIntervals.find(interval => interval.id === execution.purchasePriceIntervalId)
      const sale = saleBasis?.priceIntervals.find(interval => interval.id === execution.salePriceIntervalId)
      if (!purchaseBasis?.quantity || !saleBasis?.quantity || !purchase || !sale || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis) throw new HttpError(409, '订单冻结的执行依据或价格区间证据不完整')
      const purchaseUnitPrice = effectiveContractUnitPrice({ ...purchase, quantity: purchaseBasis.quantity })
      const saleUnitPrice = effectiveContractUnitPrice({ ...sale, quantity: saleBasis.quantity })
      if (!purchaseUnitPrice || !saleUnitPrice) throw new HttpError(409, '订单冻结的价格区间无法计价')
      await insertSnapshot(
        client,
        businessProfitSnapshot({
          executionId,
          dealId: deal.id,
          termsVersion: null,
          taxBasis: sale.taxBasis,
          quantity: execution.quantity,
          committedQuantity: saleBasis.quantity,
          purchaseUnitPrice,
          saleUnitPrice,
          purchaseCostAmount: purchase.pricingMode === 'total_amount' ? overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount : undefined,
          revenueAmount: sale.pricingMode === 'total_amount' ? overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount : undefined,
          purchasePriceBasis: purchase.priceBasis,
          salePriceBasis: sale.priceBasis,
          directCosts: [...purchase.directCosts, ...sale.directCosts],
          allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount,
          companyFreightAmounts: freight,
          revision: execution.profitSnapshot.revision + 1
        })
      )
      return
    }
    if (execution.purchaseContractId && execution.saleContractId && execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
      const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, execution.dealId)
      const purchase = contracts.find(contract => contract.id === execution.purchaseContractId)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
      const sale = contracts.find(contract => contract.id === execution.saleContractId)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
      const purchaseUnitPrice = purchase ? effectiveContractUnitPrice(purchase) : null
      const saleUnitPrice = sale ? effectiveContractUnitPrice(sale) : null
      if (!purchase?.quantity || !purchaseUnitPrice || !purchase.priceBasis || !sale?.quantity || !saleUnitPrice || !sale.priceBasis || !sale.taxBasis) throw new HttpError(409, '执行关联的合同修订证据不完整')
      await insertSnapshot(
        client,
        businessProfitSnapshot({
          executionId,
          dealId: deal.id,
          termsVersion: null,
          taxBasis: sale.taxBasis,
          quantity: execution.quantity,
          committedQuantity: sale.quantity,
          purchaseUnitPrice,
          saleUnitPrice,
          purchaseCostAmount: purchase.pricingMode === 'total_amount' ? overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount : undefined,
          revenueAmount: sale.pricingMode === 'total_amount' ? overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount : undefined,
          purchasePriceBasis: purchase.priceBasis,
          salePriceBasis: sale.priceBasis,
          directCosts: [...purchase.directCosts, ...sale.directCosts],
          allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount,
          companyFreightAmounts: freight,
          revision: execution.profitSnapshot.revision + 1
        })
      )
      return
    }
    const terms = deal.terms.find(term => term.version === execution.termsVersion)!
    await insertSnapshot(
      client,
      businessProfitSnapshot({
        executionId,
        dealId: deal.id,
        termsVersion: terms.version,
        taxBasis: terms.taxBasis,
        quantity: execution.quantity,
        committedQuantity: deal.committedQuantity!,
        purchaseUnitPrice: terms.purchaseUnitPrice,
        saleUnitPrice: terms.saleUnitPrice,
        purchasePriceBasis: terms.purchasePriceBasis,
        salePriceBasis: terms.salePriceBasis,
        directCosts: terms.directCosts,
        allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? execution.profitSnapshot.allocatedDirectCostAmount,
        companyFreightAmounts: freight,
        revision: execution.profitSnapshot.revision + 1
      })
    )
  }

  async listLegalContracts(actor: RicherActor, dealId?: string) {
    return loadContracts(this.pool, actor, undefined, dealId)
  }

  async listContractLinks(actor: RicherActor, dealId?: string) {
    return loadContractLinks(this.pool, actor, dealId)
  }

  async createContractLink(input: CreateContractLinkInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const contracts = await loadContracts(client, actor)
      const purchase = contracts.find((row) => row.id === input.purchaseContractId)
      const sale = contracts.find((row) => row.id === input.saleContractId)
      if (!purchase || !sale) throw new HttpError(404, '合同不存在或无权访问')
      if (purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '背靠背关系必须连接采购合同和销售合同')
      if (purchase.dealId !== sale.dealId) throw new HttpError(400, '背靠背合同必须属于同一业务')
      const dealParams = actor.role === 'sales' ? [purchase.dealId, actor.authUserId] : [purchase.dealId]
      const deal = (await client.query<{ status: string }>(`select td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '合同不存在或无权访问')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
      await client.query('select id from legal_contracts where id=any($1::text[]) order by id for update', [[purchase.id, sale.id]])
      const id = randomUUID()
      try {
        await client.query('insert into contract_links(id,deal_id,purchase_contract_id,sale_contract_id,created_by_auth_user_id) values($1,$2,$3,$4,$5)', [id, purchase.dealId, purchase.id, sale.id, actor.authUserId])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该背靠背关系已经存在')
        throw error
      }
      await audit(client, actor, 'contract_link.created', 'contract_link', id)
      return (await loadContractLinks(client, actor, purchase.dealId)).find((row) => row.id === id)!
    })
  }

  async deleteContractLink(id: string, actor: RicherActor) {
    await withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const visibleLink = (await client.query<{ deal_id: string; purchase_contract_id: string; sale_contract_id: string }>(`select cl.deal_id,cl.purchase_contract_id,cl.sale_contract_id from contract_links cl join trade_deals td on td.id=cl.deal_id where cl.id=$1${visibleSql(actor)}`, params)).rows[0]
      if (!visibleLink) throw new HttpError(404, '背靠背关系不存在')
      const dealParams = actor.role === 'sales' ? [visibleLink.deal_id, actor.authUserId] : [visibleLink.deal_id]
      const deal = (await client.query<{ status: string }>(`select td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '背靠背关系不存在')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
      await client.query('select id from legal_contracts where id=any($1::text[]) order by id for update', [[visibleLink.purchase_contract_id, visibleLink.sale_contract_id]])
      const link = (await client.query<{ purchase_contract_id: string; sale_contract_id: string }>(`select cl.purchase_contract_id,cl.sale_contract_id from contract_links cl join trade_deals td on td.id=cl.deal_id where cl.id=$1${visibleSql(actor)} for update of cl`, params)).rows[0]
      if (!link) throw new HttpError(404, '背靠背关系不存在')
      if ((await client.query('select 1 from executions where purchase_contract_id=$1 and sale_contract_id=$2 limit 1', [link.purchase_contract_id, link.sale_contract_id])).rowCount) throw new HttpError(409, '该背靠背关系已有订单执行记录，不能解除')
      if ((await client.query('select 1 from other_cost_items where contract_link_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '该背靠背关系已有其他成本记录，不能解除')
      await audit(client, actor, 'contract_link.deleted', 'contract_link', id)
      await client.query('delete from contract_links where id=$1', [id])
    })
  }

  async listOtherCosts(actor: RicherActor, filters: { dealId?: string; contractLinkId?: string } = {}) {
    return loadOtherCosts(this.pool, actor, filters)
  }

  private async lockOtherCostLink(client: PoolClient, contractLinkId: string, actor: RicherActor) {
    const params = actor.role === 'sales' ? [contractLinkId, actor.authUserId] : [contractLinkId]
    const link = (await client.query<QueryResultRow & { id: string; deal_id: string; purchase_contract_id: string; sale_contract_id: string; status: TradeDeal['status']; sale_revision_id: string }>(`
      select cl.id,cl.deal_id,cl.purchase_contract_id,cl.sale_contract_id,td.status,
        (select id from legal_contract_revisions where contract_id=cl.sale_contract_id and revision_number=lc.current_revision) sale_revision_id
      from contract_links cl
      join trade_deals td on td.id=cl.deal_id
      join legal_contracts lc on lc.id=cl.sale_contract_id
      where cl.id=$1${visibleSql(actor)} for update of cl,td`, params)).rows[0]
    if (!link) throw new HttpError(404, '背靠背关系不存在')
    if (link.status !== 'active') throw new HttpError(409, '已归档业务不能维护其他成本')
    if ((await client.query("select 1 from settlement_periods where status='confirmed' and legal_contract_id=any($1::text[]) limit 1", [[link.purchase_contract_id, link.sale_contract_id]])).rowCount) throw new HttpError(409, '该背靠背关系存在已确认结算，请先重开相关期间')
    return link
  }

  async createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const link = await this.lockOtherCostLink(client, contractLinkId, actor)
      if (!['freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'other'].includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
      if (!['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) throw new HttpError(400, '其他成本币种无效')
      if (input.entryType !== 'estimate' && input.entryType !== 'actual') throw new HttpError(400, '其他成本金额类型无效')
      if (input.entryType === 'actual' && !document) throw new HttpError(400, '登记实际成本必须上传对账单或费用凭证')
      const label = required(input.label, '其他成本名称', 120)
      const amount = dec(input.amount, '其他成本金额', false, 2).toString(2)
      const occurredOn = validDate(input.occurredOn, '成本发生日期')
      const periodStart = input.periodStart ? validDate(input.periodStart, '成本周期开始日期') : null
      const periodEnd = input.periodEnd ? validDate(input.periodEnd, '成本周期结束日期') : null
      if (periodStart && periodEnd && periodEnd < periodStart) throw new HttpError(400, '成本周期结束日期不能早于开始日期')
      const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计付款日期') : null
      const notes = input.notes?.trim() || ''
      const key = required(input.idempotencyKey, 'Idempotency-Key', 200)
      const fingerprint = requestFingerprint({ contractLinkId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
      const replayId = await idempotencyReplay(client, `other-cost:${contractLinkId}`, key, actor, fingerprint)
      if (replayId) return { otherCost: (await loadOtherCosts(client, actor, { id: replayId }))[0]!, replayed: true }
      const itemId = randomUUID()
      let evidenceDocumentId: string | null = null
      if (document) evidenceDocumentId = await this.insertContractEvidence(client, link.sale_contract_id, link.sale_revision_id, document, actor)
      await client.query('insert into other_cost_items(id,contract_link_id,cost_type,label,currency,period_start,period_end,expected_payment_date,notes,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [itemId, contractLinkId, input.costType, label, input.currency, periodStart, periodEnd, expectedPaymentDate, notes, actor.authUserId])
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)', [randomUUID(), itemId, input.entryType, amount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key])
      await recordIdempotency(client, `other-cost:${contractLinkId}`, key, actor, fingerprint, itemId)
      await audit(client, actor, 'other_cost.created', 'other_cost', itemId)
      return { otherCost: (await loadOtherCosts(client, actor, { id: itemId }))[0]!, replayed: false }
    })
  }

  async reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const visible = (await loadOtherCosts(client, actor, { id }))[0]
      if (!visible) throw new HttpError(404, '其他成本不存在')
      const link = await this.lockOtherCostLink(client, visible.contractLinkId, actor)
      await client.query('select id from other_cost_items where id=$1 for update', [id])
      const actualAmount = dec(input.actualAmount, '实际成本金额', false, 2).toString(2)
      const occurredOn = validDate(input.occurredOn, '实际成本发生日期')
      const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计付款日期') : visible.expectedPaymentDate
      const notes = input.notes?.trim() || ''
      const key = required(input.idempotencyKey, 'Idempotency-Key', 200)
      const fingerprint = requestFingerprint({ id, ...input, document: { sha256: document.sha256, fileName: document.fileName } })
      const replayId = await idempotencyReplay(client, `other-cost-reconcile:${id}`, key, actor, fingerprint)
      if (replayId) return { otherCost: (await loadOtherCosts(client, actor, { id: replayId }))[0]!, replayed: true }
      const locked = (await loadOtherCosts(client, actor, { id }))[0]!
      if (locked.entries.some(entry => entry.entryType === 'actual')) throw new HttpError(409, '该其他成本已登记实际金额')
      const evidenceDocumentId = await this.insertContractEvidence(client, link.sale_contract_id, link.sale_revision_id, document, actor)
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,\'actual\',$3,$4,$5,$6,$7,$8),($9,$2,\'offset\',$10,$4,$5,$11,$7,$8)', [randomUUID(), id, actualAmount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key, randomUUID(), locked.estimatedAmount, '实际成本入账后冲抵预估'])
      await client.query('update other_cost_items set expected_payment_date=$2,notes=case when $3=\'\' then notes else $3 end,updated_at=now() where id=$1', [id, expectedPaymentDate, notes])
      await recordIdempotency(client, `other-cost-reconcile:${id}`, key, actor, fingerprint, id)
      await audit(client, actor, 'other_cost.reconciled', 'other_cost', id)
      return { otherCost: (await loadOtherCosts(client, actor, { id }))[0]!, replayed: false }
    })
  }

  async createLegalContract(input: CreateLegalContractInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (input.direction !== 'purchase' && input.direction !== 'sale') throw new HttpError(400, '合同方向无效')
      const params = actor.role === 'sales' ? [input.dealId, actor.authUserId] : [input.dealId]
      if (!(await client.query(`select td.id from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)).rowCount) throw new HttpError(404, '业务不存在')
      const deal = (await loadDeals(client, actor, input.dealId))[0]!
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能新增合同')
      const legacyTerms = deal.terms.find(row => row.version === deal.currentTermsVersion)
      const legacyQuantityUnit = deal.productId ? (await client.query<{ unit: string }>('select unit from products where id=$1', [deal.productId])).rows[0]?.unit?.trim() || '件' : '件'
      const commercial = input.ownEntityId
        ? await this.contractCommercial(client, input, input.direction)
        : (() => {
            if (!legacyTerms || !deal.currency || !deal.committedQuantity || !deal.executionStartDate || !deal.executionEndDate) throw new HttpError(400, '请选择合同抬头并完整填写合同条款')
            return {
              ownEntityId: null,
              partyId: input.direction === 'purchase' ? legacyTerms.purchasePartyId : legacyTerms.salePartyId,
              customerTitleId: null,
              currency: deal.currency,
              quantity: deal.committedQuantity,
              quantityUnit: legacyQuantityUnit,
              pricingMode: 'unit_price' as const,
              unitPrice: input.direction === 'purchase' ? legacyTerms.purchaseUnitPrice : legacyTerms.saleUnitPrice,
              totalAmount: null,
              taxBasis: legacyTerms.taxBasis,
              taxRate: (input.direction === 'purchase' ? legacyTerms.purchaseTaxRate : legacyTerms.saleTaxRate) ?? '0.00',
              priceBasis: input.direction === 'purchase' ? legacyTerms.purchasePriceBasis : legacyTerms.salePriceBasis,
              paymentDays: input.direction === 'purchase' ? legacyTerms.purchasePaymentDays : legacyTerms.salePaymentDays,
              executionStartDate: deal.executionStartDate,
              executionEndDate: deal.executionEndDate,
              directCosts: []
            }
          })()
      if (input.direction === 'sale' && deal.customerGroupId) {
        if (!(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [commercial.partyId, deal.customerGroupId])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      } else if (input.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能新增销售合同')
      const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
      const contractStructure = input.contractStructure
      if (contractStructure !== 'complete' && contractStructure !== 'framework') throw new HttpError(400, '合同结构无效')
      if (contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
      const id = randomUUID()
      const revisionId = randomUUID()
      const contractNumber = required(input.contractNumber, '合同编号', 120)
      const signedDate = input.signedDate ? validDate(input.signedDate, '签署日期') : null
      const effectiveDate = input.effectiveDate ? validDate(input.effectiveDate, '生效日期') : null
      const expiryDate = input.expiryDate ? validDate(input.expiryDate, '到期日期') : null
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const productIds = await this.contractProductIds(client, input.productIds, deal)
      const values = [commercial.ownEntityId, commercial.partyId, commercial.customerTitleId, commercial.currency, commercial.quantity, commercial.quantityUnit, commercial.pricingMode, commercial.unitPrice, commercial.totalAmount, commercial.taxBasis, commercial.taxRate, commercial.priceBasis, commercial.paymentDays, commercial.executionStartDate, commercial.executionEndDate]
      try {
        await client.query('insert into legal_contracts(id,deal_id,direction,contract_structure,contract_number,own_entity_id,party_id,customer_title_id,currency,quantity,quantity_unit,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,execution_start_date,execution_end_date,signed_date,effective_date,expiry_date,owner_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)', [id, deal.id, input.direction, contractStructure, contractNumber, ...values, signedDate, effectiveDate, expiryDate, actor.authUserId])
        await client.query("insert into legal_contract_revisions(id,contract_id,revision_number,amendment_type,change_reason,contract_number,own_entity_id,party_id,customer_title_id,currency,quantity,quantity_unit,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,execution_start_date,execution_end_date,signed_date,effective_date,expiry_date,status,created_by_auth_user_id) values($1,$2,1,'initial','初始版本',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'draft',$22)", [revisionId, id, contractNumber, ...values, signedDate, effectiveDate, expiryDate, actor.authUserId])
        for (const [sortOrder, productId] of productIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id,product_id,sort_order) values($1,$2,$3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id,product_id,sort_order) values($1,$2,$3)', [revisionId, productId, sortOrder])
        }
        for (const cost of commercial.directCosts) await client.query('insert into direct_costs(id,contract_revision_id,label,amount) values($1,$2,$3,$4)', [randomUUID(), revisionId, cost.label, cost.amount])
        assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'own_entities', sourceRecordId: commercial.ownEntityId }, { sourceTable: 'parties', sourceRecordId: commercial.partyId }, ...productIds.map(sourceRecordId => ({ sourceTable: 'products' as const, sourceRecordId }))])
        await replaceFolioReferences(client, 'legal_contract_revision', revisionId, input.folioReferences)
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '法律合同已存在')
        throw error
      }
      await audit(client, actor, 'legal_contract.created', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

  async updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const currentContract = (await loadContracts(client, actor, id))[0]
      if (!currentContract) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status !== 'draft') throw new HttpError(409, '只有录入草稿可以直接编辑')
      const deal = (await loadDeals(client, actor, currentContract.dealId))[0]!
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能编辑合同草稿')
      const contractNumber = required(input.contractNumber, '合同编号', 120)
      const signedDate = input.signedDate ? validDate(input.signedDate, '签署日期') : null
      const effectiveDate = input.effectiveDate ? validDate(input.effectiveDate, '生效日期') : null
      const expiryDate = input.expiryDate ? validDate(input.expiryDate, '到期日期') : null
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const commercial = await this.contractCommercial(client, input, row.direction, currentContract)
      const productIds = await this.contractProductIds(client, input.productIds, deal, currentContract)
      if (row.direction === 'sale' && deal.customerGroupId) {
        if (!(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [commercial.partyId, deal.customerGroupId])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      } else if (row.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能编辑销售合同草稿')
      const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
      if (row.contract_structure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
      const values = [commercial.ownEntityId, commercial.partyId, commercial.customerTitleId, commercial.currency, commercial.quantity, commercial.quantityUnit, commercial.pricingMode, commercial.unitPrice, commercial.totalAmount, commercial.taxBasis, commercial.taxRate, commercial.priceBasis, commercial.paymentDays, commercial.executionStartDate, commercial.executionEndDate]
      try {
        await client.query('update legal_contracts set contract_number=$2,own_entity_id=$3,party_id=$4,customer_title_id=$5,currency=$6,quantity=$7,quantity_unit=$8,pricing_mode=$9,unit_price=$10,total_amount=$11,tax_basis=$12,tax_rate=$13,price_basis=$14,payment_days=$15,execution_start_date=$16,execution_end_date=$17,signed_date=$18,effective_date=$19,expiry_date=$20,updated_at=now() where id=$1', [id, contractNumber, ...values, signedDate, effectiveDate, expiryDate])
        await client.query("update legal_contract_revisions set contract_number=$3,own_entity_id=$4,party_id=$5,customer_title_id=$6,currency=$7,quantity=$8,quantity_unit=$9,pricing_mode=$10,unit_price=$11,total_amount=$12,tax_basis=$13,tax_rate=$14,price_basis=$15,payment_days=$16,execution_start_date=$17,execution_end_date=$18,signed_date=$19,effective_date=$20,expiry_date=$21,status='draft' where contract_id=$1 and revision_number=$2", [id, row.current_revision, contractNumber, ...values, signedDate, effectiveDate, expiryDate])
        const revisionId = currentContract.revisions.find(revision => revision.revisionNumber === row.current_revision)?.id
        if (!revisionId) throw new HttpError(409, '合同当前修订不存在')
        assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'own_entities', sourceRecordId: commercial.ownEntityId }, { sourceTable: 'parties', sourceRecordId: commercial.partyId }, ...productIds.map(sourceRecordId => ({ sourceTable: 'products' as const, sourceRecordId }))])
        const folioTransition = await replaceFolioReferences(client, 'legal_contract_revision', revisionId, input.folioReferences)
        if (folioTransition.changed && folioTransition.previous.length) await audit(client, actor, 'folio_reference.reselected', 'legal_contract_revision', revisionId)
        await client.query('delete from legal_contract_products where contract_id=$1', [id])
        await client.query('delete from legal_contract_revision_products where contract_revision_id=$1', [revisionId])
        for (const [sortOrder, productId] of productIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id,product_id,sort_order) values($1,$2,$3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id,product_id,sort_order) values($1,$2,$3)', [revisionId, productId, sortOrder])
        }
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '法律合同已存在')
        throw error
      }
      await audit(client, actor, 'legal_contract.draft_updated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

  async reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) {
    return withTransaction(this.pool, async client => {
      const visible = await loadContracts(client, actor, id)
      if (!visible[0]) throw new HttpError(404, '法律合同不存在')
      const currentContract = visible[0]
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status === 'archived' || row.status === 'terminated') throw new HttpError(409, '已终止或归档合同不能继续修订')
      if (!['administrative', 'content_update', 'renewal', 'termination'].includes(input.amendmentType)) throw new HttpError(400, '修订类型无效')
      if ((input.amendmentType === 'content_update' || input.amendmentType === 'renewal') && !documentInput) throw new HttpError(400, '内容变更或续签必须上传报价单、补充协议或新版合同主件')
      const reason = required(input.changeReason, '修订原因', 500)
      const contractNumber = required(input.contractNumber, '合同编号', 120)
      const signedDate = input.signedDate === undefined ? currentContract.signedDate : validDate(input.signedDate, '签署日期')
      const effectiveDate = input.effectiveDate === undefined ? currentContract.effectiveDate : validDate(input.effectiveDate, '生效日期')
      const expiryDate = input.expiryDate === undefined ? currentContract.expiryDate : validDate(input.expiryDate, '到期日期')
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const commercial = await this.contractCommercial(client, input, row.direction, currentContract)
      const deal = (await loadDeals(client, actor, currentContract.dealId))[0]!
      const productIds = await this.contractProductIds(client, input.productIds, deal, currentContract)
      if (row.direction === 'sale' && deal.customerGroupId) {
        if (!(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [commercial.partyId, deal.customerGroupId])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      } else if (row.direction === 'sale') throw new HttpError(409, '历史业务必须先补绑客户集团，才能修订销售合同')
      const comparable = (value: typeof commercial | LegalContract) =>
        JSON.stringify({
          ownEntityId: value.ownEntityId,
          partyId: value.partyId,
          customerTitleId: value.customerTitleId,
          currency: value.currency,
          quantity: value.quantity,
          quantityUnit: value.quantityUnit,
          pricingMode: value.pricingMode,
          unitPrice: value.unitPrice,
          totalAmount: value.totalAmount,
          taxBasis: value.taxBasis,
          taxRate: value.taxRate,
          priceBasis: value.priceBasis,
          paymentDays: value.paymentDays,
          executionStartDate: value.executionStartDate,
          executionEndDate: value.executionEndDate,
          directCosts: value.directCosts.map(({ label, amount }) => ({
            label,
            amount
          }))
        })
      const contentChanged = comparable(commercial) !== comparable(currentContract) || JSON.stringify(productIds) !== JSON.stringify(currentContract.productIds) || contractNumber !== currentContract.contractNumber || signedDate !== currentContract.signedDate || effectiveDate !== currentContract.effectiveDate || expiryDate !== currentContract.expiryDate
      if (contentChanged && input.amendmentType !== 'content_update' && input.amendmentType !== 'renewal') throw new HttpError(400, '商业内容变更必须选择内容变更或续签，并上传新版合同主件')
      const revision = row.current_revision + 1
      const revisionId = randomUUID()
      const status = input.amendmentType === 'termination' ? 'terminated' : row.status
      const priorFolioReferences = currentContract.revisions.find(item => item.revisionNumber === currentContract.currentRevision)?.folioReferences ?? []
      const folioReselected = input.folioReferences !== undefined && JSON.stringify(priorFolioReferences) !== JSON.stringify(input.folioReferences)
      const values = [commercial.ownEntityId, commercial.partyId, commercial.customerTitleId, commercial.currency, commercial.quantity, commercial.quantityUnit, commercial.pricingMode, commercial.unitPrice, commercial.totalAmount, commercial.taxBasis, commercial.taxRate, commercial.priceBasis, commercial.paymentDays, commercial.executionStartDate, commercial.executionEndDate]
      try {
        await client.query('update legal_contracts set contract_number=$2,own_entity_id=$3,party_id=$4,customer_title_id=$5,currency=$6,quantity=$7,quantity_unit=$8,pricing_mode=$9,unit_price=$10,total_amount=$11,tax_basis=$12,tax_rate=$13,price_basis=$14,payment_days=$15,execution_start_date=$16,execution_end_date=$17,signed_date=$18,effective_date=$19,expiry_date=$20,status=$21,current_revision=$22,updated_at=now() where id=$1', [id, contractNumber, ...values, signedDate, effectiveDate, expiryDate, status, revision])
        await client.query('insert into legal_contract_revisions(id,contract_id,revision_number,amendment_type,change_reason,contract_number,own_entity_id,party_id,customer_title_id,currency,quantity,quantity_unit,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,execution_start_date,execution_end_date,signed_date,effective_date,expiry_date,status,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)', [revisionId, id, revision, input.amendmentType, reason, contractNumber, ...values, signedDate, effectiveDate, expiryDate, status, actor.authUserId])
        await client.query('delete from legal_contract_products where contract_id=$1', [id])
        for (const [sortOrder, productId] of productIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id,product_id,sort_order) values($1,$2,$3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id,product_id,sort_order) values($1,$2,$3)', [revisionId, productId, sortOrder])
        }
        for (const cost of commercial.directCosts) await client.query('insert into direct_costs(id,contract_revision_id,label,amount) values($1,$2,$3,$4)', [randomUUID(), revisionId, cost.label, cost.amount])
        assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'own_entities', sourceRecordId: commercial.ownEntityId }, { sourceTable: 'parties', sourceRecordId: commercial.partyId }, ...productIds.map(sourceRecordId => ({ sourceTable: 'products' as const, sourceRecordId }))])
        await replaceFolioReferences(client, 'legal_contract_revision', revisionId, input.folioReferences)
        if (folioReselected && priorFolioReferences.length) await audit(client, actor, 'folio_reference.reselected', 'legal_contract_revision', revisionId)
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '合同编号或修订版本冲突')
        throw error
      }
      if (documentInput) {
        const documentKind = documentInput.documentKind ?? 'main_contract'
        const current = documentKind === 'main_contract' ? (
          await client.query<
            QueryResultRow & {
              id: string
              root_document_id: string | null
              version: number
            }
          >('select d.id,d.root_document_id,d.version from contract_document_heads h join documents d on d.id=h.document_id where h.contract_id=$1 for update', [id])
        ).rows[0] : undefined
        if (current) await client.query('update documents set is_current=0 where id=$1', [current.id])
        const documentId = randomUUID()
        const rootDocumentId = current?.root_document_id ?? documentId
        const version = current ? current.version + 1 : 1
        await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason,contract_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12)', [documentId, required(documentInput.fileName, '文件名', 255), documentInput.mimeType, documentInput.byteSize, documentInput.sha256, documentInput.storageKey, actor.authUserId, rootDocumentId, version, documentKind, reason, revisionId])
        await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'legal_contract',$3)", [randomUUID(), documentId, id])
        if (documentKind === 'main_contract') await client.query('insert into contract_document_heads(contract_id,document_id,updated_at) values($1,$2,now()) on conflict(contract_id) do update set document_id=excluded.document_id,updated_at=excluded.updated_at', [id, documentId])
        await audit(client, actor, current ? 'document.versioned' : 'document.created', 'document', documentId)
      }
      await audit(client, actor, input.amendmentType === 'termination' ? 'legal_contract.terminated' : 'legal_contract.revised', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

  async activateLegalContract(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const visibleContract = (await loadContracts(client, actor, id))[0]
      if (!visibleContract) throw new HttpError(404, '法律合同不存在')
      const dealParams = actor.role === 'sales' ? [visibleContract.dealId, actor.authUserId] : [visibleContract.dealId]
      const deal = (await client.query<{ customer_group_id: string | null; customer_party_id: string | null; status: TradeDeal['status'] }>(`select td.customer_group_id,td.customer_party_id,td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status !== 'draft' && row.status !== 'archived') throw new HttpError(409, '只有草稿或已停用合同可以启用')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能启用合同')
      if (row.direction === 'sale' && !deal.customer_group_id) throw new HttpError(409, '历史业务必须先补绑客户集团，才能启用销售合同')
      if (row.direction === 'sale' && deal.customer_group_id && !(await client.query("select 1 from parties p join party_roles pr on pr.party_id=p.id where p.id=$1 and p.customer_group_id=$2 and p.status='active' and pr.role='customer'", [row.party_id, deal.customer_group_id])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      const commercialTermsComplete = Boolean(row.currency && row.quantity && row.quantity_unit && (row.pricing_mode === 'unit_price' ? row.unit_price !== null : row.total_amount !== null) && row.tax_basis && row.tax_rate !== null && row.price_basis && row.payment_days !== null && row.execution_start_date && row.execution_end_date)
      if (row.contract_structure === 'complete' && !commercialTermsComplete) throw new HttpError(409, '完整合同商业条款尚未完整，不能完成录入')
      if (!(await client.query('select 1 from contract_document_heads where contract_id=$1', [id])).rowCount) throw new HttpError(409, '启用前必须上传合同主件')
      await client.query("update legal_contracts set status='effective',updated_at=now() where id=$1", [id])
      if (commercialTermsComplete && !(await client.query("select 1 from execution_bases where contract_id=$1 and entry_status='completed' limit 1", [id])).rowCount) {
        const revision = visibleContract.revisions.find(item => item.revisionNumber === row.current_revision) ?? visibleContract.revisions.at(-1)!
        const evidence = (await client.query<{ id: string; document_kind: RicherDocument['documentKind'] }>("select d.id,d.document_kind from documents d join document_links dl on dl.document_id=d.id and dl.linked_type='legal_contract' and dl.linked_id=$1 where d.contract_revision_id=$2 or d.id=(select document_id from contract_document_heads where contract_id=$1) order by (d.contract_revision_id=$2) desc,d.created_at desc limit 1", [id, revision.id])).rows[0]!
        const sourceType = evidence.document_kind === 'quotation' ? 'quotation' : evidence.document_kind === 'addendum' ? 'addendum' : evidence.document_kind === 'order' ? 'confirmed_order' : 'contract'
        const basisId = randomUUID()
        const intervalId = randomUUID()
        await client.query("insert into execution_bases(id,contract_id,basis_number,source_type,source_document_id,contract_revision_id,purpose,entry_status,quantity,quantity_unit,valid_from,valid_to,created_by_auth_user_id,completed_at) values($1,$2,$3,$4,$5,$6,'independent','completed',$7,$8,$9,$10,$11,now())", [basisId, id, row.contract_number, sourceType, evidence.id, revision.id, row.quantity, row.quantity_unit, row.execution_start_date, row.execution_end_date, actor.authUserId])
        await client.query("insert into price_intervals(id,basis_id,contract_revision_id,source_document_id,start_date,end_date,currency,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,direct_costs,entry_status,change_reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,'completed','完成合同录入时生成初始执行价格',$16)", [intervalId, basisId, revision.id, evidence.id, row.execution_start_date, row.execution_end_date, row.currency, row.pricing_mode, row.unit_price, row.total_amount, row.tax_basis, row.tax_rate, row.price_basis, row.payment_days, JSON.stringify(revision.directCosts), actor.authUserId])
        await audit(client, actor, 'execution_basis.completed', 'execution_basis', basisId)
      }
      await audit(client, actor, row.status === 'archived' ? 'legal_contract.reactivated' : 'legal_contract.activated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

  async deactivateLegalContract(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const contract = (await client.query<{ status: LegalContract['status']; deal_status: TradeDeal['status'] }>(`select lc.status,td.status deal_status from legal_contracts lc join trade_deals td on td.id=lc.deal_id where lc.id=$1${visibleSql(actor)} for update of lc,td`, params)).rows[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以停用')
      if (contract.deal_status !== 'active') throw new HttpError(409, '已归档业务不能停用合同')
      await client.query("update legal_contracts set status='archived',updated_at=now() where id=$1", [id])
      await audit(client, actor, 'legal_contract.deactivated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

  async createExecutionBasis(contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const contract = (await loadContracts(client, actor, contractId))[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      await client.query('select id from legal_contracts where id=$1 for update', [contractId])
      return this.saveExecutionBasis(client, contract, input, actor, document)
    })
  }

  async updateExecutionBasis(id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const basis = (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1', [id])).rows[0]
      if (!basis) throw new HttpError(404, '执行依据草稿不存在')
      const contract = (await loadContracts(client, actor, basis.contract_id))[0]
      if (!contract) throw new HttpError(404, '执行依据草稿不存在')
      await client.query('select id from legal_contracts where id=$1 for update', [contract.id])
      return this.saveExecutionBasis(client, contract, input, actor, document, id)
    })
  }

  async createContractLegalEvent(contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const contract = (await loadContracts(client, actor, contractId))[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [contractId])).rows[0]!
      if (row.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记终止或解约')
      if (!(await client.query("select 1 from trade_deals where id=$1 and status='active' for update", [row.deal_id])).rowCount) throw new HttpError(409, '已归档业务不能登记合同法律事件')
      if (input.eventType !== 'termination' && input.eventType !== 'rescission') throw new HttpError(400, '法律事件类型无效')
      const lastExecutableDate = validDate(input.lastExecutableDate, '最后可执行日期')
      if (row.effective_date && lastExecutableDate < row.effective_date) throw new HttpError(400, '最后可执行日期不能早于合同生效日期')
      if ((await client.query('select 1 from contract_legal_events where contract_id=$1 limit 1', [contractId])).rowCount) throw new HttpError(409, '合同已经登记终止或解约；如需纠正请走法务更正流程')
      const revision = contract.revisions.find(item => item.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
      const evidenceDocumentId = await this.insertContractEvidence(client, contractId, revision.id, document, actor)
      const id = randomUUID()
      const reason = required(input.reason, '原因', 500)
      await client.query('insert into contract_legal_events(id,contract_id,event_type,last_executable_date,reason,evidence_document_id,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7)', [id, contractId, input.eventType, lastExecutableDate, reason, evidenceDocumentId, actor.authUserId])
      await audit(client, actor, input.eventType === 'termination' ? 'legal_contract.termination_scheduled' : 'legal_contract.rescission_scheduled', 'legal_contract', contractId)
      return { id, contractId, eventType: input.eventType, lastExecutableDate, reason, evidenceDocumentId, createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }
    })
  }

  async createContractAmountItem(contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const contract = (await loadContracts(client, actor, contractId))[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [contractId])).rows[0]!
      if (row.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记附加金额')
      const receivable = input.financialEffect === 'increase_receivable' || input.financialEffect === 'decrease_receivable'
      if (row.direction === 'sale' ? !receivable : receivable) throw new HttpError(400, `${row.direction === 'sale' ? '销售' : '采购'}合同的财务影响方向不正确`)
      if (!['compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other'].includes(input.amountType)) throw new HttpError(400, '附加金额类型无效')
      if (!['expected', 'confirmed', 'received', 'paid'].includes(input.status)) throw new HttpError(400, '附加金额状态无效')
      if ((input.status === 'received' && row.direction !== 'sale') || (input.status === 'paid' && row.direction !== 'purchase')) throw new HttpError(400, '收款/付款状态与合同方向不一致')
      if (input.legalEventId && !(await client.query('select 1 from contract_legal_events where id=$1 and contract_id=$2', [input.legalEventId, contractId])).rowCount) throw new HttpError(400, '关联法律事件不属于当前合同')
      if (input.executionId && !(await client.query('select 1 from executions where id=$1 and (purchase_contract_id=$2 or sale_contract_id=$2)', [input.executionId, contractId])).rowCount) throw new HttpError(400, '关联订单不属于当前合同')
      if (input.settlementPeriodId && !(await client.query('select 1 from settlement_periods where id=$1 and legal_contract_id=$2', [input.settlementPeriodId, contractId])).rowCount) throw new HttpError(400, '关联对账期间不属于当前合同')
      const revision = contract.revisions.find(item => item.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
      const evidenceDocumentId = document ? await this.insertContractEvidence(client, contractId, revision.id, document, actor) : null
      const id = randomUUID()
      const amount = dec(input.amount, '附加金额', true, 2).toString(2)
      const occurredOn = validDate(input.occurredOn, '发生日期')
      const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计收付日期') : null
      const reason = required(input.reason, '原因', 500)
      const notes = input.notes?.trim().slice(0, 2000) ?? ''
      await client.query('insert into contract_amount_items(id,contract_id,legal_event_id,execution_id,settlement_period_id,amount_type,financial_effect,amount,currency,occurred_on,expected_payment_date,status,reason,notes,evidence_document_id,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)', [id, contractId, input.legalEventId ?? null, input.executionId ?? null, input.settlementPeriodId ?? null, input.amountType, input.financialEffect, amount, input.currency, occurredOn, expectedPaymentDate, input.status, reason, notes, evidenceDocumentId, actor.authUserId])
      await audit(client, actor, 'contract_amount_item.created', 'contract_amount_item', id)
      return { id, contractId, legalEventId: input.legalEventId ?? null, executionId: input.executionId ?? null, settlementPeriodId: input.settlementPeriodId ?? null, amountType: input.amountType, financialEffect: input.financialEffect, amount, currency: input.currency, occurredOn, expectedPaymentDate, status: input.status, reason, notes, evidenceDocumentId, createdByAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }
    })
  }

  async deleteLegalContract(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [id, actor.authUserId] : [id]
      const contract = (await client.query<{ status: LegalContract['status']; deal_status: TradeDeal['status'] }>(`select lc.status,td.status deal_status from legal_contracts lc join trade_deals td on td.id=lc.deal_id where lc.id=$1${visibleSql(actor)} for update of lc,td`, params)).rows[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      if (contract.deal_status !== 'active') throw new HttpError(409, '已归档业务中的合同不能删除；请先恢复业务')
      if (!['draft', 'effective', 'archived'].includes(contract.status)) throw new HttpError(409, '终止或解约合同属于法律历史，不能删除')
      const links = (await client.query<{ id: string }>('select id from contract_links where purchase_contract_id=$1 or sale_contract_id=$1 order by id for update', [id])).rows
      const linkIds = links.map((link) => link.id)
      const evidence = await client.query(`
        select 1 from executions where purchase_contract_id=$1 or sale_contract_id=$1
        union all select 1 from settlement_periods where legal_contract_id=$1
        union all select 1 from contract_legal_events where contract_id=$1
        union all select 1 from contract_amount_items where contract_id=$1
        union all select 1 from other_cost_items where contract_link_id=any($2::text[])
        limit 1
      `, [id, linkIds])
      if (evidence.rowCount) throw new HttpError(409, '合同已有订单、对账、其他成本或其他财务证据，不能删除；请改用归档')

      for (const link of links) await audit(client, actor, 'contract_link.deleted', 'contract_link', link.id)
      if (linkIds.length) await client.query('delete from contract_links where id=any($1::text[])', [linkIds])

      const linkedDocuments = (await client.query<{ id: string }>("select document_id id from document_links where linked_type='legal_contract' and linked_id=$1", [id])).rows.map((row) => row.id)
      await client.query('delete from contract_document_heads where contract_id=$1', [id])
      await client.query("delete from document_links where linked_type='legal_contract' and linked_id=$1", [id])
      let deletedStorageKeys: string[] = []
      if (linkedDocuments.length) {
        deletedStorageKeys = (await client.query<{ storage_key: string }>('delete from documents d where d.id=any($1::text[]) and not exists(select 1 from document_links dl where dl.document_id=d.id) returning d.storage_key', [linkedDocuments])).rows.map((row) => row.storage_key)
        await client.query('update documents set contract_revision_id=null where id=any($1::text[])', [linkedDocuments])
      }
      await client.query('delete from direct_costs where contract_revision_id in (select id from legal_contract_revisions where contract_id=$1)', [id])
      await client.query('delete from price_intervals where basis_id in (select id from execution_bases where contract_id=$1)', [id])
      await client.query('delete from execution_bases where contract_id=$1', [id])
      await client.query('delete from legal_contract_revision_products where contract_revision_id in (select id from legal_contract_revisions where contract_id=$1)', [id])
      await client.query('delete from legal_contract_products where contract_id=$1', [id])
      await client.query('delete from legal_contract_revisions where contract_id=$1', [id])
      await audit(client, actor, 'legal_contract.deleted', 'legal_contract', id)
      await client.query('delete from legal_contracts where id=$1', [id])
      for (const storageKey of deletedStorageKeys) await client.query('insert into document_cleanup_jobs(id,storage_key) values($1,$2) on conflict(storage_key) do nothing', [randomUUID(), storageKey])
      return deletedStorageKeys
    })
  }

  async listPendingDocumentCleanup() { return (await this.pool.query<{ storage_key: string }>('select storage_key from document_cleanup_jobs order by created_at')).rows.map((row) => row.storage_key) }
  async completeDocumentCleanup(storageKey: string) { await this.pool.query('delete from document_cleanup_jobs where storage_key=$1', [storageKey]) }
  async failDocumentCleanup(storageKey: string, message: string) { await this.pool.query('update document_cleanup_jobs set attempts=attempts+1,last_error=$2,updated_at=now() where storage_key=$1', [storageKey, message.slice(0, 500)]) }

  async listSettlementPeriods(actor: RicherActor) {
    return this.loadSettlementPeriods(this.pool, actor)
  }
  private async loadSettlementPeriods(queryable: Queryable, actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let where = 'where true'
    if (id) {
      params.push(id)
      where += ` and sp.id=$${params.length}`
    }
    if (actor.role === 'sales') {
      params.push(actor.authUserId)
      where += ` and td.owner_auth_user_id=$${params.length}`
    }
    const periods = (
      await queryable.query<
        QueryResultRow & {
          id: string
          deal_id: string
          legal_contract_id: string | null
          party_id: string
          direction: 'receivable' | 'payable'
          period_start: string
          period_end: string
          status: SettlementPeriod['status']
          current_revision: number
          created_at: Date
          updated_at: Date
        }
      >(`select sp.* from settlement_periods sp join trade_deals td on td.id=sp.deal_id ${where} order by sp.period_start desc`, params)
    ).rows
    if (!periods.length) return []
    const ids = periods.map(row => row.id)
    const revisions = (
      await queryable.query<
        QueryResultRow & {
          id: string
          period_id: string
          revision_number: number
          total_confirmed_amount: string
          confirmed_by_auth_user_id: string
          confirmed_at: Date
        }
      >('select * from settlement_revisions where period_id=any($1::text[]) order by revision_number', [ids])
    ).rows
    const revisionIds = revisions.map(row => row.id)
    const lines = revisionIds.length
      ? (
          await queryable.query<
            QueryResultRow & {
              id: string
              revision_id: string
              execution_id: string
              estimated_amount: string
              confirmed_amount: string
              adjustment_amount: string
            }
          >('select * from settlement_lines where revision_id=any($1::text[]) order by execution_id', [revisionIds])
        ).rows
      : []
    const adjustments = (
      await queryable.query<
        QueryResultRow & {
          id: string
          period_id: string
          execution_id: string
          amount: string
          reason: string
          created_at: Date
        }
      >('select * from adjustments where period_id=any($1::text[]) order by created_at', [ids])
    ).rows
    return periods.map(
      (period): SettlementPeriod => ({
        id: period.id,
        dealId: period.deal_id,
        contractId: period.legal_contract_id,
        partyId: period.party_id,
        direction: period.direction,
        periodStart: period.period_start,
        periodEnd: period.period_end,
        status: period.status,
        currentRevision: period.current_revision,
        createdAt: nowIso(period.created_at),
        updatedAt: nowIso(period.updated_at),
        revisions: revisions
          .filter(revision => revision.period_id === period.id)
          .map(revision => ({
            id: revision.id,
            periodId: period.id,
            revisionNumber: revision.revision_number,
            status: 'confirmed',
            totalConfirmedAmount: revision.total_confirmed_amount,
            confirmedByAuthUserId: revision.confirmed_by_auth_user_id,
            confirmedAt: nowIso(revision.confirmed_at),
            lines: lines
              .filter(line => line.revision_id === revision.id)
              .map(line => ({
                id: line.id,
                revisionId: revision.id,
                executionId: line.execution_id,
                estimatedAmount: line.estimated_amount,
                confirmedAmount: line.confirmed_amount,
                adjustmentAmount: line.adjustment_amount
              }))
          })),
        adjustments: adjustments
          .filter(adjustment => adjustment.period_id === period.id)
          .map(adjustment => ({
            id: adjustment.id,
            executionId: adjustment.execution_id,
            amount: adjustment.amount,
            reason: adjustment.reason,
            createdAt: nowIso(adjustment.created_at)
          }))
      })
    )
  }
  async createSettlementPeriod(input: CreateSettlementPeriodInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['receivable', 'payable'].includes(input.direction)) throw new HttpError(400, '结算方向无效')
      const lockParams = actor.role === 'sales' ? [input.dealId, actor.authUserId] : [input.dealId]
      if (!(await client.query(`select td.id from trade_deals td where td.id=$1${visibleSql(actor)} for update`, lockParams)).rowCount) throw new HttpError(404, '业务不存在')
      const deal = (await loadDeals(client, actor, input.dealId))[0]!
      const start = validDate(input.periodStart, '期间开始日期')
      const end = validDate(input.periodEnd, '期间结束日期')
      if (start > end) throw new HttpError(400, '期间结束日期不能早于开始日期')
      const contract = (
        await client.query<{
          id: string
          party_id: string
          direction: 'purchase' | 'sale'
          status: LegalContract['status']
          effective_date: string | null
          expiry_date: string | null
          current_document_id: string | null
        }>('select lc.id,lc.party_id,lc.direction,lc.status,lc.effective_date,lc.expiry_date,cdh.document_id current_document_id from legal_contracts lc left join contract_document_heads cdh on cdh.contract_id=lc.id where lc.id=$1 and lc.deal_id=$2 for update of lc', [input.contractId, deal.id])
      ).rows[0]
      if (!contract || (input.direction === 'receivable' ? contract.direction !== 'sale' : contract.direction !== 'purchase')) throw new HttpError(400, '所选合同与业务或对账方向不匹配')
      if (input.direction === 'receivable' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能创建应收结算')
      if (input.direction === 'receivable' && deal.customerGroupId && !(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [contract.party_id, deal.customerGroupId])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      if (contract.status !== 'effective' || !contract.current_document_id) throw new HttpError(409, '只能为已生效且主件齐备的合同创建对账周期')
      if ((contract?.effective_date && start < contract.effective_date) || (contract?.expiry_date && end > contract.expiry_date)) throw new HttpError(400, '对账期间必须位于所选合同有效期内')
      const hasLegacyExecutions = deal.currentTermsVersion > 0 && (await client.query('select 1 from executions where deal_id=$1 and purchase_contract_id is null and sale_contract_id is null and execution_date between $2 and $3 limit 1', [deal.id, start, end])).rowCount
      if (hasLegacyExecutions && (await client.query('select 1 from settlement_periods where deal_id=$1 and direction=$2 and legal_contract_id is distinct from $3 and period_start<=$4 and period_end>=$5 limit 1', [deal.id, input.direction, contract.id, end, start])).rowCount) throw new HttpError(409, '历史执行未标注合同，同方向重叠期间不能分配给多份合同')
      if ((await client.query('select 1 from settlement_periods where legal_contract_id=$1 and direction=$2 and period_start<=$3 and period_end>=$4 limit 1', [contract.id, input.direction, end, start])).rowCount) throw new HttpError(409, '同一合同同方向的对账期间不能重叠')
      const id = randomUUID()
      try {
        await client.query('insert into settlement_periods(id,deal_id,legal_contract_id,party_id,direction,period_start,period_end) values($1,$2,$3,$4,$5,$6,$7)', [id, deal.id, contract.id, contract.party_id, input.direction, start, end])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '同一合同同方向的对账期间不能重叠')
        throw error
      }
      await audit(client, actor, 'settlement_period.created', 'settlement_period', id)
      return (await this.loadSettlementPeriods(client, actor, id))[0]!
    })
  }
  async markSettlementUnderReview(periodId: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [periodId, actor.authUserId] : [periodId]
      const candidate = (await client.query<{ deal_id: string }>(`select sp.deal_id from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=$1${visibleSql(actor)}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const result = await client.query("update settlement_periods set status='under_review',updated_at=now() where id=$1 and status in ('open','reopened') returning id", [periodId])
      if (!result.rowCount) throw new HttpError(409, '仅待核对或已重开的结算期间可以提交核对')
      await audit(client, actor, 'settlement_period.review_started', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }
  async confirmSettlement(periodId: string, input: ConfirmSettlementInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (input.lines !== undefined && !Array.isArray(input.lines)) throw new HttpError(400, 'lines 必须是数组')
      if (input.lines && new Set(input.lines.map(line => line.executionId)).size !== input.lines.length) throw new HttpError(400, '确认明细不能重复')
      const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
      const fingerprint = requestFingerprint({
        periodId,
        lines: [...(input.lines ?? [])].sort((left, right) => left.executionId.localeCompare(right.executionId))
      })
      const visibilityParams = actor.role === 'sales' ? [periodId, actor.authUserId] : [periodId]
      const candidate = (await client.query<{ deal_id: string }>(`select sp.deal_id from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=$1${visibleSql(actor)}`, visibilityParams)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const period = (
        await client.query<
          QueryResultRow & {
            id: string
            deal_id: string
            legal_contract_id: string | null
            direction: 'receivable' | 'payable'
            period_start: string
            period_end: string
            status: string
            current_revision: number
          }
        >('select * from settlement_periods where id=$1 for update', [periodId])
      ).rows[0]!
      const replayId = await idempotencyReplay(client, `settlement:${periodId}`, key, actor, fingerprint)
      if (replayId) return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
      if (period.status !== 'under_review') throw new HttpError(409, '结算期间必须先提交核对再确认')
      const legacyDeal = (await loadDeals(client, { ...actor, role: 'admin' }, period.deal_id))[0]!
      const belongs = (row: Execution) => row.executionDate >= period.period_start && row.executionDate <= period.period_end && (!period.legal_contract_id || (!row.purchaseContractId && !row.saleContractId && legacyDeal.currentTermsVersion > 0) || (period.direction === 'receivable' ? row.saleContractId === period.legal_contract_id : row.purchaseContractId === period.legal_contract_id))
      const candidateIds = (await loadExecutions(client, { ...actor, role: 'admin' }, period.deal_id)).filter(belongs).map(row => row.id)
      if (candidateIds.length) await client.query('select id from executions where id=any($1::text[]) order by id for update', [candidateIds])
      const executions = (await loadExecutions(client, { ...actor, role: 'admin' }, period.deal_id)).filter(belongs)
      if (!executions.length) throw new HttpError(409, '结算期间没有可确认的执行记录')
      const legacyIds = executions.filter(row => !row.purchaseContractId && !row.saleContractId).map(row => row.id)
      if (legacyIds.length && (await client.query('select 1 from settlement_lines sl join settlement_revisions sr on sr.id=sl.revision_id where sl.execution_id=any($1::text[]) and sr.period_id<>$2 limit 1', [legacyIds, periodId])).rowCount) throw new HttpError(409, '历史执行已归属其他结算期间，不能重复结算')
      const supplied = new Map((input.lines ?? []).map(line => [line.executionId, dec(line.confirmedAmount, '确认金额', false, 2).toString(2)]))
      if ([...supplied.keys()].some(id => !executions.some(row => row.id === id))) throw new HttpError(400, '确认明细包含期间外执行记录')
      const adjustmentRows = (await client.query<{ execution_id: string; amount: string }>('select execution_id,amount from adjustments where period_id=$1', [periodId])).rows
      const revisionId = randomUUID()
      const lines = executions.map(execution => {
        const estimated = period.direction === 'receivable' ? execution.profitSnapshot.revenueAmount : execution.profitSnapshot.purchaseCostAmount
        const adjustment = sumDecimals(adjustmentRows.filter(row => row.execution_id === execution.id).map(row => DecimalValue.parse(row.amount))).toString(2)
        const confirmed = decimalString(supplied.get(execution.id) ?? DecimalValue.parse(estimated).add(DecimalValue.parse(adjustment)).toString(2), '确认金额', 2, { nonNegative: true })
        return { execution, estimated, adjustment, confirmed }
      })
      const total = decimalString(sumDecimals(lines.map(line => DecimalValue.parse(line.confirmed))).toString(2), '确认合计', 2, { nonNegative: true })
      const revision = period.current_revision + 1
      try {
        await client.query('insert into settlement_revisions(id,period_id,revision_number,total_confirmed_amount,confirmed_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6)', [revisionId, periodId, revision, total, actor.authUserId, key])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '结算修订冲突')
        throw error
      }
      for (const line of lines) await client.query('insert into settlement_lines(id,revision_id,execution_id,estimated_amount,confirmed_amount,adjustment_amount) values($1,$2,$3,$4,$5,$6)', [randomUUID(), revisionId, line.execution.id, line.estimated, line.confirmed, line.adjustment])
      await client.query("update settlement_periods set status='confirmed',current_revision=$2,updated_at=now() where id=$1", [periodId, revision])
      await recordIdempotency(client, `settlement:${periodId}`, key, actor, fingerprint, revisionId)
      await audit(client, actor, 'settlement.confirmed', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }
  async reopenSettlement(periodId: string, reason: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      required(reason, '重开原因', 500)
      const params = actor.role === 'sales' ? [periodId, actor.authUserId] : [periodId]
      const candidate = (await client.query<{ deal_id: string }>(`select sp.deal_id from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=$1${visibleSql(actor)}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const result = await client.query("update settlement_periods set status='reopened',updated_at=now() where id=$1 and status='confirmed' returning id", [periodId])
      if (!result.rowCount) throw new HttpError(409, '只有已确认期间可以重开')
      await audit(client, actor, 'settlement.reopened', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }
  async addAdjustment(periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = actor.role === 'sales' ? [periodId, actor.authUserId] : [periodId]
      const candidate = (await client.query<{ deal_id: string }>(`select sp.deal_id from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=$1${visibleSql(actor)}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const period = (
        await client.query<
          QueryResultRow & {
            deal_id: string
            legal_contract_id: string | null
            direction: 'receivable' | 'payable'
            period_start: string
            period_end: string
            status: string
          }
        >('select * from settlement_periods where id=$1 for update', [periodId])
      ).rows[0]!
      if (period.status !== 'reopened') throw new HttpError(409, '只有重开的期间可以增加调整')
      const contractColumn = period.direction === 'receivable' ? 'sale_contract_id' : 'purchase_contract_id'
      const contractClause = period.legal_contract_id ? ` and (${contractColumn}=$5 or (${contractColumn} is null and exists(select 1 from trade_deals legacy_deal where legacy_deal.id=executions.deal_id and legacy_deal.current_terms_version>0)))` : ''
      const values = period.legal_contract_id ? [input.executionId, period.deal_id, period.period_start, period.period_end, period.legal_contract_id] : [input.executionId, period.deal_id, period.period_start, period.period_end]
      if (!(await client.query(`select 1 from executions where id=$1 and deal_id=$2 and execution_date between $3 and $4${contractClause} for update`, values)).rowCount) throw new HttpError(400, '调整执行记录不属于该期间')
      await client.query('insert into adjustments(id,period_id,execution_id,amount,reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6)', [randomUUID(), periodId, input.executionId, dec(input.amount, '调整金额', false, 2).toString(2), required(input.reason, '调整原因', 500), actor.authUserId])
      await audit(client, actor, 'settlement.adjustment_added', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }

  async insertDocument(input: InsertDocumentInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      await this.assertDocumentTargetWith(client, input.linkedType, input.linkedId, actor)
      const prior = input.replacesDocumentId
        ? (
            await client.query<
              QueryResultRow & {
                id: string
                root_document_id: string | null
                version: number
                is_current: number
                document_kind: RicherDocument['documentKind']
                linked_type: RicherDocument['linkedType']
                linked_id: string
              }
            >('select d.*,dl.linked_type,dl.linked_id from documents d join document_links dl on dl.document_id=d.id where d.id=$1 for update', [input.replacesDocumentId])
          ).rows[0]
        : undefined
      if (input.replacesDocumentId && (!prior || prior.linked_type !== input.linkedType || prior.linked_id !== input.linkedId || prior.is_current !== 1)) throw new HttpError(409, '被替换的文件版本无效')
      const documentKind = input.documentKind ?? 'supporting'
      if (!['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'].includes(documentKind)) throw new HttpError(400, '资料类型无效')
      if (documentKind === 'main_contract' && input.linkedType !== 'legal_contract') throw new HttpError(400, '合同主件必须关联法律合同')
      if ((documentKind === 'quotation' || documentKind === 'addendum') && input.linkedType !== 'legal_contract') throw new HttpError(400, '报价单或补充协议必须关联法律合同')
      if (documentKind === 'order' && input.linkedType !== 'execution') throw new HttpError(400, '订单文件必须关联订单执行记录')
      if (documentKind === 'reconciliation_statement' && input.linkedType !== 'settlement_period') throw new HttpError(400, '对账单备份必须关联对账周期')
      if (input.linkedType === 'legal_contract' && documentKind === 'main_contract') {
        await client.query('select id from legal_contracts where id=$1 for update', [input.linkedId])
        if (prior) throw new HttpError(409, '合同主件更新必须通过合同修订完成')
        if ((await client.query('select 1 from contract_document_heads where contract_id=$1', [input.linkedId])).rowCount) throw new HttpError(409, '合同已存在当前主件，请通过合同修订更新')
      }
      if (prior && prior.document_kind !== documentKind) throw new HttpError(400, '新版本必须保持相同资料类型')
      const changeReason = input.changeReason?.trim() || ''
      if (prior && !changeReason) throw new HttpError(400, '上传新版本必须填写变更原因')
      if (prior) await client.query('update documents set is_current=0 where id=$1', [prior.id])
      const id = randomUUID()
      const rootDocumentId = prior?.root_document_id ?? id
      const version = prior ? prior.version + 1 : 1
      const contractRevisionId = input.linkedType === 'legal_contract' ? (await client.query<{ id: string }>('select lcr.id from legal_contracts lc join legal_contract_revisions lcr on lcr.contract_id=lc.id and lcr.revision_number=lc.current_revision where lc.id=$1', [input.linkedId])).rows[0]?.id ?? null : null
      await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason,contract_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12)', [id, required(input.fileName, '文件名', 255), input.mimeType, input.byteSize, input.sha256, input.storageKey, actor.authUserId, rootDocumentId, version, documentKind, changeReason, contractRevisionId])
      await client.query('insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,$3,$4)', [randomUUID(), id, input.linkedType, input.linkedId])
      if (input.linkedType === 'legal_contract' && documentKind === 'main_contract') await client.query('insert into contract_document_heads(contract_id,document_id,updated_at) values($1,$2,now())', [input.linkedId, id])
      await audit(client, actor, prior ? 'document.versioned' : 'document.created', 'document', id)
      return {
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        linkedType: input.linkedType,
        linkedId: input.linkedId,
        ownerAuthUserId: actor.authUserId,
        contractRevisionId,
        id,
        rootDocumentId,
        version,
        isCurrent: true,
        documentKind,
        changeReason,
        createdAt: new Date().toISOString()
      }
    })
  }
  private async assertDocumentTargetWith(queryable: Queryable, linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    if (linkedType === 'party') {
      if (!(await queryable.query('select 1 from parties where id=$1 for update', [linkedId])).rowCount) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    if (linkedType === 'trade_deal') {
      const params = actor.role === 'sales' ? [linkedId, actor.authUserId] : [linkedId]
      if (!(await queryable.query(`select 1 from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)).rowCount) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    const visible = linkedType === 'execution' ? (await loadExecutions(queryable, actor)).filter(row => row.id === linkedId) : linkedType === 'settlement_period' ? await this.loadSettlementPeriods(queryable, actor, linkedId) : (await queryable.query(`select lc.id from legal_contracts lc join trade_deals td on td.id=lc.deal_id where lc.id=$1${actor.role === 'sales' ? ' and td.owner_auth_user_id=$2' : ''} for update of lc`, actor.role === 'sales' ? [linkedId, actor.authUserId] : [linkedId])).rows
    if (!visible.length) throw new HttpError(404, '文件关联对象不存在')
  }
  async assertDocumentTarget(linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    await this.assertDocumentTargetWith(this.pool, linkedType, linkedId, actor)
  }
  private async loadDocuments(actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let filter = ''
    if (id) {
      params.push(id)
      filter = ` and d.id=$${params.length}`
    }
    if (actor.role === 'sales') {
      params.push(actor.authUserId)
      filter += ` and (d.owner_auth_user_id=$${params.length} or (dl.linked_type='trade_deal' and exists(select 1 from trade_deals td where td.id=dl.linked_id and td.owner_auth_user_id=$${params.length})) or (dl.linked_type='execution' and exists(select 1 from executions e join trade_deals td on td.id=e.deal_id where e.id=dl.linked_id and td.owner_auth_user_id=$${params.length})) or (dl.linked_type='settlement_period' and exists(select 1 from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=dl.linked_id and td.owner_auth_user_id=$${params.length})) or (dl.linked_type='legal_contract' and exists(select 1 from legal_contracts lc join trade_deals td on td.id=lc.deal_id where lc.id=dl.linked_id and td.owner_auth_user_id=$${params.length})))`
    }
    const rows = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          file_name: string
          mime_type: string
          byte_size: number
          sha256: string
          storage_key: string
          owner_auth_user_id: string
          contract_revision_id: string | null
          root_document_id: string | null
          version: number
          is_current: number
          document_kind: RicherDocument['documentKind']
          change_reason: string
          created_at: Date
          linked_type: RicherDocument['linkedType']
          linked_id: string
          current_contract_document_id: string | null
        }
      >(`select d.*,dl.linked_type,dl.linked_id,cdh.document_id current_contract_document_id from documents d join document_links dl on dl.document_id=d.id left join contract_document_heads cdh on dl.linked_type='legal_contract' and cdh.contract_id=dl.linked_id where true${filter} order by d.created_at desc`, params)
    ).rows
    return rows.map(
      (row): RicherDocument => ({
        id: row.id,
        fileName: row.file_name,
        mimeType: row.mime_type,
        byteSize: row.byte_size,
        sha256: row.sha256,
        storageKey: row.storage_key,
        linkedType: row.linked_type,
        linkedId: row.linked_id,
        ownerAuthUserId: row.owner_auth_user_id,
        contractRevisionId: row.contract_revision_id,
        rootDocumentId: row.root_document_id ?? row.id,
        version: row.version,
        isCurrent: row.linked_type === 'legal_contract' && row.document_kind === 'main_contract' ? row.current_contract_document_id === row.id : row.is_current === 1,
        documentKind: row.document_kind,
        changeReason: row.change_reason,
        createdAt: nowIso(row.created_at)
      })
    )
  }
  async listDocuments(actor: RicherActor) {
    return this.loadDocuments(actor)
  }
  async getDocument(id: string, actor: RicherActor) {
    return (await this.loadDocuments(actor, id))[0] ?? null
  }

  private async loadVerifiedProfitDeclarations(queryable: Queryable, actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    const params: unknown[] = []
    let where = 'where true'
    if (filters.dealId) { params.push(filters.dealId); where += ` and vpd.deal_id=$${params.length}` }
    if (filters.month) { params.push(`${filters.month}-01`); where += ` and vpd.month=$${params.length}::date` }
    if (filters.currency) { params.push(filters.currency); where += ` and vpd.currency=$${params.length}` }
    if (actor.role === 'sales') { params.push(actor.authUserId); where += ` and td.owner_auth_user_id=$${params.length}` }
    const rows = (await queryable.query<QueryResultRow & {
      id: string; deal_id: string; month: string; currency: Currency; revision: number; components: VerifiedProfitDeclaration['components']; reason: string; evidence_document_ids: unknown; created_by_auth_user_id: string; idempotency_key: string; input_hash: string; created_at: Date
    }>(`select vpd.* from verified_profit_declarations vpd join trade_deals td on td.id=vpd.deal_id ${where} order by vpd.month desc,vpd.revision desc`, params)).rows
    return rows.map((row): VerifiedProfitDeclaration => ({
      id: row.id,
      dealId: row.deal_id,
      month: row.month.slice(0, 7),
      currency: row.currency,
      revision: row.revision,
      components: row.components,
      reason: row.reason,
      evidenceDocumentIds: Array.isArray(row.evidence_document_ids) ? row.evidence_document_ids.filter((value): value is string => typeof value === 'string') : [],
      createdByAuthUserId: row.created_by_auth_user_id,
      idempotencyKey: row.idempotency_key,
      inputHash: row.input_hash,
      createdAt: nowIso(row.created_at),
    }))
  }

  async listVerifiedProfitDeclarations(actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    if (filters.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    return this.loadVerifiedProfitDeclarations(this.pool, actor, filters)
  }

  private async contributionSourceData(actor: RicherActor): Promise<ContributionSourceData> {
    const deals = await loadDeals(this.pool, actor)
    const dealIds = new Set(deals.map(deal => deal.id))
    const contracts = (await loadContracts(this.pool, actor)).filter(contract => dealIds.has(contract.dealId))
    const executions = (await loadExecutions(this.pool, actor)).map(execution => {
      const deal = deals.find(row => row.id === execution.dealId)!
      const sale = execution.saleContractRevisionId ? contracts.find(contract => contract.id === execution.saleContractId)?.revisions.find(revision => revision.id === execution.saleContractRevisionId) : undefined
      const currency = sale?.currency ?? deal.currency
      if (!currency) throw new HttpError(409, '执行记录缺少冻结的币种证据')
      return { execution, currency }
    })
    return {
      deals,
      executions,
      freightOrders: await this.listFreight(actor),
      settlements: await this.loadSettlementPeriods(this.pool, actor),
      otherCosts: await loadOtherCosts(this.pool, actor),
      contractAmountItems: contracts.flatMap(contract => (contract.amountItems ?? []).map(item => ({ item, dealId: contract.dealId }))),
      declarations: await this.loadVerifiedProfitDeclarations(this.pool, actor),
    }
  }

  async createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) {
    if (actor.role !== 'admin' && actor.role !== 'finance') throw new HttpError(403, '只有 Richer 管理员或财务可以核实业务利润')
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    if (!['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) throw new HttpError(400, '币种无效')
    const reason = required(input.reason, '核实说明', 500)
    const key = required(input.idempotencyKey, 'Idempotency-Key', 200)
    const evidenceDocumentIds = [...new Set(input.evidenceDocumentIds)]
    const componentEvidenceDocumentIds = [...new Set([input.components.freight, input.components.directCost, input.components.otherCost, input.components.adjustments, input.components.specialLoss].flatMap(component => component.evidenceDocumentIds))]
    if (componentEvidenceDocumentIds.some(id => !evidenceDocumentIds.includes(id))) throw new HttpError(400, '组件核实凭证必须同时列入声明总凭证')
    const fingerprint = requestFingerprint({ dealId, ...input, evidenceDocumentIds })
    return withTransaction(this.pool, async client => {
      const scoped = new PostgresRicherBusinessRepository(client)
      const visibleParams = actor.role === 'sales' ? [dealId, actor.authUserId] : [dealId]
      const lockedDeal = (await client.query<{ id: string; status: TradeDeal['status'] }>(`select td.id,td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, visibleParams)).rows[0]
      if (!lockedDeal) throw new HttpError(404, '业务不存在')
      if (lockedDeal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以新增已核实利润声明')
      const replay = (await client.query<QueryResultRow & { id: string; created_by_auth_user_id: string; input_hash: string }>('select id,created_by_auth_user_id,input_hash from verified_profit_declarations where deal_id=$1 and idempotency_key=$2', [dealId, key])).rows[0]
      if (replay) {
        if (replay.created_by_auth_user_id !== actor.authUserId || replay.input_hash !== fingerprint) throw new HttpError(409, 'Idempotency-Key 已用于不同请求')
        return (await scoped.loadVerifiedProfitDeclarations(client, actor, { dealId })).find(row => row.id === replay.id)!
      }
      const current = (await client.query<{ revision: number }>('select revision from verified_profit_declarations where deal_id=$1 and month=$2::date and currency=$3 order by revision desc limit 1 for update', [dealId, `${input.month}-01`, input.currency])).rows[0]
      if ((input.baseRevision ?? 0) !== (current?.revision ?? 0)) throw new HttpError(409, '核实声明版本已变化，请刷新后重试')

      const documents = await scoped.loadDocuments(actor)
      const evidence = evidenceDocumentIds.map(id => documents.find(document => document.id === id))
      if (evidence.some(document => !document)) throw new HttpError(400, '核实凭证不存在或无权访问')
      const data = await scoped.contributionSourceData(actor)
      const deal = data.deals.find(row => row.id === dealId)
      if (!deal) throw new HttpError(404, '业务不存在')
      const executionsById = new Map(data.executions.map(row => [row.execution.id, row.execution]))
      const settlementsById = new Map(data.settlements.map(row => [row.id, row]))
      const contracts = await loadContracts(client, actor)
      const contractsById = new Map(contracts.map(row => [row.id, row]))
      const documentDealId = (document: RicherDocument) => document.linkedType === 'trade_deal' ? document.linkedId : document.linkedType === 'execution' ? executionsById.get(document.linkedId)?.dealId : document.linkedType === 'settlement_period' ? settlementsById.get(document.linkedId)?.dealId : document.linkedType === 'legal_contract' ? contractsById.get(document.linkedId)?.dealId : undefined
      if (evidence.some(document => document && documentDealId(document) !== dealId)) throw new HttpError(400, '核实凭证必须属于当前业务')

      const scopedExecutions = data.executions.filter(row => row.execution.dealId === dealId && row.execution.executionDate.startsWith(`${input.month}-`) && row.currency === input.currency).map(row => row.execution)
      let components: VerifiedProfitDeclaration['components']
      try {
        components = prepareVerifiedProfitComponents({ deal, currency: input.currency, executions: scopedExecutions }, data, { ...input, reason, evidenceDocumentIds, idempotencyKey: key })
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : '当前业务证据不足以完成利润核实')
      }
      const id = randomUUID()
      const revision = (current?.revision ?? 0) + 1
      await client.query('insert into verified_profit_declarations(id,deal_id,month,currency,revision,components,reason,evidence_document_ids,created_by_auth_user_id,idempotency_key,input_hash) values($1,$2,$3::date,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10,$11)', [id, dealId, `${input.month}-01`, input.currency, revision, JSON.stringify(components), reason, JSON.stringify(evidenceDocumentIds), actor.authUserId, key, fingerprint])
      await audit(client, actor, 'verified_profit.declared', 'trade_deal', dealId)
      return (await scoped.loadVerifiedProfitDeclarations(client, actor, { dealId, month: input.month, currency: input.currency })).find(row => row.id === id)!
    })
  }

  async verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    const data = await this.contributionSourceData(actor)
    const deal = data.deals.find(row => row.id === dealId)
    if (!deal) throw new HttpError(404, '业务不存在')
    const executions = data.executions.filter(row => row.execution.dealId === dealId && row.execution.executionDate.startsWith(`${filters.month}-`) && row.currency === filters.currency).map(row => row.execution)
    return buildVerifiedProfitReview({ deal, currency: filters.currency, executions }, data, filters.month)
  }

  async contributionReport(actor: RicherActor, filters: ContributionFilters): Promise<ContributionReport> {
    try {
      return buildContributionReport(await this.contributionSourceData(actor), filters, actor.role === 'sales' ? 'owner' : 'global')
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, error instanceof Error ? error.message : '经营贡献查询条件无效')
    }
  }

  async reportingSummary(actor: RicherActor, filters: ReportingFilters = {}): Promise<ReportingSummary> {
    const { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, month } = normalizedReportingFilters(filters)
    const deals = (await loadDeals(this.pool, actor)).filter(deal => (!customerGroupId || deal.customerGroupId === customerGroupId) && (!businessPortfolioId || deal.businessPortfolioId === businessPortfolioId) && (!dealId || deal.id === dealId) && (!customerPartyId || deal.customerPartyId === customerPartyId) && (!productId || deal.productId === productId))
    const dealIds = new Set(deals.map(deal => deal.id))
    const executions = (await loadExecutions(this.pool, actor)).filter(execution => dealIds.has(execution.dealId) && (!month || execution.executionDate.startsWith(`${month}-`)))
    const contracts = await loadContracts(this.pool, actor)
    const visibleContracts = contracts.filter(contract => dealIds.has(contract.dealId))
    const amountContexts = visibleContracts.flatMap(contract => (contract.amountItems ?? []).filter(item => !month || item.occurredOn.startsWith(`${month}-`)).map(item => ({ item, deal: deals.find(deal => deal.id === contract.dealId)! })))
    const otherCostContexts = (await loadOtherCosts(this.pool, actor)).flatMap(item => {
      if (!dealIds.has(item.dealId)) return []
      const reportingItem = otherCostForReportingMonth(item, month)
      return reportingItem ? [{ item: reportingItem, deal: deals.find(deal => deal.id === item.dealId)!, quantityUnit: contracts.find(contract => contract.id === item.saleContractId)?.quantityUnit ?? contracts.find(contract => contract.id === item.purchaseContractId)?.quantityUnit ?? '件' }] : []
    })
    const settlements = (await this.loadSettlementPeriods(this.pool, actor)).filter(period => dealIds.has(period.dealId))
    const contexts = executions.map(execution => {
      const deal = deals.find(row => row.id === execution.dealId)!
      const cashBaseDates = deriveCashBaseDates(execution, settlements)
      if (execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
        const purchase = contracts.find(contract => contract.id === execution.purchaseContractId)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
        const sale = contracts.find(contract => contract.id === execution.saleContractId)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        const currency = sale?.currency ?? deal.currency
        const quantityUnit = sale?.quantityUnit ?? purchase?.quantityUnit
        if (!currency || !quantityUnit) throw new HttpError(409, '执行记录缺少冻结的币种或数量单位证据')
        return { execution, deal, currency, quantityUnit, purchasePaymentDays: purchase?.paymentDays ?? null, salePaymentDays: sale?.paymentDays ?? null, ...cashBaseDates }
      }
      const terms = deal.terms.find(row => row.version === execution.termsVersion)
      if (!deal.currency || !terms) throw new HttpError(409, '历史执行记录缺少冻结的条款证据')
      return { execution, deal, currency: deal.currency, quantityUnit: '件', purchasePaymentDays: terms.purchasePaymentDays, salePaymentDays: terms.salePaymentDays, ...cashBaseDates }
    })
    const executionIds = new Set(executions.map(execution => execution.id))
    const currencySet = new Set([...contexts.map(context => context.currency), ...amountContexts.map(context => context.item.currency), ...otherCostContexts.map(context => context.item.currency)])
    const currency = currencySet.size > 1 ? 'MIXED' : currencySet.values().next().value ?? 'CNY'
    const mixed = currency === 'MIXED'
    const sum = (selector: (execution: Execution) => string) => sumDecimals(executions.map(execution => DecimalValue.parse(selector(execution)))).toString(2)
    const confirmedAmounts = (direction: SettlementDirection) => settlements.filter(period => period.status === 'confirmed' && period.direction === direction).flatMap(period => (period.revisions.find(revision => revision.revisionNumber === period.currentRevision)?.lines ?? []).filter(line => executionIds.has(line.executionId)).map(line => line.confirmedAmount))
    const estimatedRevenueAmount = mixed ? null : sum(execution => execution.profitSnapshot.revenueAmount)
    const contractAmountSummary = buildContractAmountSummary(amountContexts, currency)
    const baseContributionMarginAmount = mixed ? null : sum(execution => execution.profitSnapshot.contributionMarginAmount)
    const otherCostAmount = mixed ? null : sumDecimals(otherCostContexts.map(context => DecimalValue.parse(context.item.effectiveAmount))).toString(2)
    const estimatedContributionMarginAmount = mixed ? null : DecimalValue.parse(baseContributionMarginAmount!).add(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).subtract(DecimalValue.parse(otherCostAmount!)).toString(2)
    const estimatedContributionMarginRate = calculateContributionMarginRate(estimatedRevenueAmount, estimatedContributionMarginAmount)
    return {
      scope: actor.role === 'sales' ? 'owner' : 'global',
      currency,
      estimatedRevenueAmount,
      estimatedPurchaseCostAmount: mixed ? null : sum(execution => execution.profitSnapshot.purchaseCostAmount),
      estimatedFreightCostAmount: mixed ? null : sum(execution => execution.profitSnapshot.freightCostAmount),
      estimatedDirectCostAmount: mixed ? null : DecimalValue.parse(sum(execution => execution.profitSnapshot.allocatedDirectCostAmount)).add(DecimalValue.parse(otherCostAmount!)).toString(2),
      estimatedContributionMarginAmount,
      estimatedContributionMarginRate,
      estimatedNetReceivablePosition: mixed ? null : sumDecimals(confirmedAmounts('receivable').map(value => DecimalValue.parse(value)).concat(confirmedAmounts('payable').map(value => DecimalValue.parse(value).multiply(DecimalValue.parse('-1')))).concat(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).concat(DecimalValue.parse(otherCostAmount!).multiply(DecimalValue.parse('-1')))).toString(2),
      contractAmountSummary,
      executionCount: executions.length,
      fullCyclePortfolio: buildFullCyclePortfolio(deals, visibleContracts, otherCostContexts),
      ...buildReportingAnalytics(contexts, amountContexts, otherCostContexts),
      generatedAt: new Date().toISOString()
    }
  }
  async rebuildReporting(actor: RicherActor) {
    const summary = await this.reportingSummary(actor)
    await withTransaction(this.pool, async client => {
      const owner = actor.role === 'sales' ? actor.authUserId : '__global__'
      await client.query("insert into reporting_projections(id,owner_auth_user_id,projection_type,payload) values($1,$2,'summary',$3::jsonb) on conflict(owner_auth_user_id,projection_type) do update set payload=excluded.payload,rebuilt_at=now()", [randomUUID(), owner, JSON.stringify(summary)])
      await audit(client, actor, 'reporting.rebuilt', 'reporting_projection', owner)
    })
    return summary
  }
  async listCategories() {
    return (await this.pool.query<Category>('select id,name,status from categories order by name')).rows
  }
  async createCategory(value: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const name = required(value, '品类名称', 120)
      const id = randomUUID()
      try {
        await client.query('insert into categories(id,name) values($1,$2)', [id, name])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '品类已存在')
        throw error
      }
      await audit(client, actor, 'category.created', 'category', id)
      return { id, name, status: 'active' as const }
    })
  }
  async updateCategory(id: string, value: string, status: Category['status'], actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '品类状态无效')
      if (!(await client.query('select 1 from categories where id=$1 for update', [id])).rowCount) throw new HttpError(404, '品类不存在')
      if (status === 'inactive' && (await client.query("select 1 from trade_deals where category_id=$1 and status='active' union all select 1 from products where category_id=$1 and status='active' limit 1", [id])).rowCount) throw new HttpError(409, '品类仍被进行中业务或启用产品使用，不能停用')
      try {
        const result = await client.query<Category>('update categories set name=$2,status=$3,updated_at=now() where id=$1 returning id,name,status', [id, required(value, '品类名称', 120), status])
        if (!result.rows[0]) throw new HttpError(404, '品类不存在')
        await audit(client, actor, 'category.updated', 'category', id)
        return result.rows[0]
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '品类已存在')
        throw error
      }
    })
  }
  async deleteCategory(id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from categories where id=$1 for update', [id])).rowCount) throw new HttpError(404, '品类不存在')
      if ((await client.query('select 1 from products where category_id=$1 union all select 1 from trade_deals where category_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '品类已有产品或业务引用，不能删除')
      await client.query('delete from categories where id=$1', [id])
      await audit(client, actor, 'category.deleted', 'category', id)
    })
  }
  async recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor) {
    await audit(this.pool, actor, action, targetType, targetId)
  }

  async listAudit() {
    const rows = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          action: string
          actor_auth_user_id: string
          target_type: string
          target_id: string
          reason: string
          created_at: Date
        }
      >('select * from audit_events order by created_at desc limit 500')
    ).rows
    return rows.map(
      (row): AuditEvent => ({
        id: row.id,
        action: row.action,
        actorAuthUserId: row.actor_auth_user_id,
        targetType: row.target_type,
        targetId: row.target_id,
        reason: row.reason,
        createdAt: nowIso(row.created_at)
      })
    )
  }
}
