import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import { type PoolClient,type QueryResultRow } from 'pg'
import { acquireCanonicalSourceAndBatchLocks, inspectBusinessCostFinanceLock } from '@trada/core-db/pacta-fulfillment'
import {
  findFolioContractByFileSha256,
  softDeleteFolioContract,
  getFolioContract,
  upsertFolioContractProductQuotas,
  upsertFolioFile,
  type FolioContractProductQuotaInput,
} from '@trada/core-db/folio-master'
import { resolveFolioRecordId } from '@trada/core-db/folio-read'
import { upsertFolioContractFromRicher } from '@trada/core-db/richer-finance'
import type { ContractEvidenceDocumentInput,ContractLineInput,ContractMainDocumentInput,CreateContractAmountItemInput,CreateContractLegalEventInput,CreateContractLinkInput,CreateLegalContractInput,CreateOtherCostInput,DuplicateContractLookupResult,ExecutionBasisInput,ReconcileOtherCostInput,ReviseLegalContractInput,UpdateDraftLegalContractInput } from './businessRepository.js'
import { OTHER_COST_TYPES, TRADE_TERMS, tradeTermToPriceBasis, type LegalContract, type RicherActor, type RicherDocument, type TradeDeal } from './domain.js'
import { HttpError } from './httpError.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { syncFolioContractsToRicher } from './folioContractSync.js'
import { attachContractFulfillmentProgress, hasPactaTables, syncPactaFulfillmentsWithClient } from './pactaFulfillment.js'
import { assertFolioReferenceSources,audit,ContractRow,dec,ExecutionBasisRow,idempotencyReplay,loadContractLinks,loadContractLinkValidationRows,loadContracts,loadDeals,loadOtherCosts,previousDate,recordIdempotency,replaceFolioReferences,requestFingerprint,required,validDate,visibleOwnerAuthUserIds,visibleSql,withTransaction } from './postgresRepositoryHelpers.js'
import { nowIso } from './postgresDealRows.js'

function parsePositiveQuantity(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

/**
 * Derives non-sensitive physical product quotas (`agreedQuantity`, `agreedUnit`, `unitWeightKg`)
 * from Richer contract lines / header quantity for `folio.contract_products` without ever
 * leaking unit prices, tax rates, or profit figures, and without double-summing price-interval rows.
 */
async function buildFolioProductQuotasFromRicher(
  client: PoolClient,
  localProductIds: string[],
  lines?: ReadonlyArray<{
    productId: string | null
    quantity?: string | null
    quantityUnit?: string | null
    unitWeightKg?: string | null
  }>,
  fallbackCommercial?: { quantity: string | null; quantityUnit: string | null } | null,
): Promise<{ folioProductIds: string[]; productQuotas: FolioContractProductQuotaInput[] }> {
  const folioProductIds: string[] = []
  const quotaByFolioProduct = new Map<string, FolioContractProductQuotaInput>()

  const resolveLocalProduct = async (localPid: string): Promise<string | null> => {
    const resolved = await resolveFolioRecordId(client, 'products', localPid)
    if (resolved && !folioProductIds.includes(resolved)) folioProductIds.push(resolved)
    return resolved
  }

  for (const pid of localProductIds) {
    const resolved = await resolveLocalProduct(pid)
    if (resolved && !quotaByFolioProduct.has(resolved)) {
      quotaByFolioProduct.set(resolved, { productId: resolved })
    }
  }

  // First positive quantity per product wins so multi-interval price revisions never double-count volume.
  for (const line of lines ?? []) {
    if (!line.productId?.trim()) continue
    const resolved = await resolveLocalProduct(line.productId.trim())
    if (!resolved) continue
    const current = quotaByFolioProduct.get(resolved) ?? { productId: resolved }
    const qty = parsePositiveQuantity(line.quantity)
    const weight = parsePositiveQuantity(line.unitWeightKg)
    if (current.agreedQuantity == null && qty !== null) {
      current.agreedQuantity = qty
      current.agreedUnit = line.quantityUnit?.trim() || null
    }
    if (current.unitWeightKg == null && weight !== null) {
      current.unitWeightKg = weight
    }
    quotaByFolioProduct.set(resolved, current)
  }

  // Single-product contracts without explicit line quantities fall back to header quantity/unit.
  if (folioProductIds.length === 1 && fallbackCommercial) {
    const soleId = folioProductIds[0]!
    const current = quotaByFolioProduct.get(soleId) ?? { productId: soleId }
    const headerQty = parsePositiveQuantity(fallbackCommercial.quantity)
    if (current.agreedQuantity == null && headerQty !== null) {
      current.agreedQuantity = headerQty
      current.agreedUnit = fallbackCommercial.quantityUnit?.trim() || null
      quotaByFolioProduct.set(soleId, current)
    }
  }

  return {
    folioProductIds,
    productQuotas: folioProductIds.map((pid) => quotaByFolioProduct.get(pid) ?? { productId: pid }),
  }
}

export async function repo_listLegalContracts(this: PostgresRicherBusinessRepository, actor: RicherActor, dealId?: string) {
    await syncFolioContractsToRicher(this.pool)
    const contracts = await loadContracts(this.pool, actor, undefined, dealId)
    return attachContractFulfillmentProgress(this.pool, contracts)
  }

export async function repo_listContractLinks(this: PostgresRicherBusinessRepository, actor: RicherActor, dealId?: string) {
    return loadContractLinks(this.pool, actor, dealId)
  }

export async function repo_createContractLink(this: PostgresRicherBusinessRepository, input: CreateContractLinkInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const contractsById = await loadContractLinkValidationRows(client, actor, [input.purchaseContractId, input.saleContractId])
      const purchase = contractsById.get(input.purchaseContractId)
      const sale = contractsById.get(input.saleContractId)
      if (!purchase || !sale) throw new HttpError(404, '合同不存在或无权访问')
      if (purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '背靠背关系必须连接采购合同和销售合同')
      if (!purchase.dealId || !sale.dealId || purchase.dealId !== sale.dealId) throw new HttpError(400, '背靠背合同必须属于同一业务')
      let dealSql = 'select td.status from trade_deals td where td.id=$1'
      const dealParams: unknown[] = [purchase.dealId]
      if (!isGlobalReader(actor)) {
        const ownerIds = visibleOwnerAuthUserIds(actor)
        if (ownerIds.length === 0) throw new HttpError(404, '合同不存在或无权访问')
        const ownerPlaceholders = ownerIds.map((_, index) => `$${index + 2}`).join(', ')
        dealSql += ` and td.owner_auth_user_id in (${ownerPlaceholders})`
        dealParams.push(...ownerIds)
      }
      const deal = (await client.query<{ status: string }>(`${dealSql} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '合同不存在或无权访问')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能维护背靠背关系')
      const orderedLockIds = [purchase.id, sale.id].sort()
      await client.query('select id from legal_contracts where id in ($1, $2) order by id for update', orderedLockIds)
      const id = randomUUID()
      let inserted: (QueryResultRow & {
        id: string
        deal_id: string
        purchase_contract_id: string
        sale_contract_id: string
        created_by_auth_user_id: string
        created_at: Date
      }) | undefined
      try {
        inserted = (await client.query<QueryResultRow & {
          id: string
          deal_id: string
          purchase_contract_id: string
          sale_contract_id: string
          created_by_auth_user_id: string
          created_at: Date
        }>(
          'insert into contract_links(id,deal_id,purchase_contract_id,sale_contract_id,created_by_auth_user_id) values($1,$2,$3,$4,$5) returning id,deal_id,purchase_contract_id,sale_contract_id,created_by_auth_user_id,created_at',
          [id, purchase.dealId, purchase.id, sale.id, actor.authUserId],
        )).rows[0]
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '该背靠背关系已经存在')
        throw error
      }
      await audit(client, actor, 'contract_link.created', 'contract_link', id)
      return {
        id: inserted!.id,
        dealId: inserted!.deal_id,
        purchaseContractId: inserted!.purchase_contract_id,
        saleContractId: inserted!.sale_contract_id,
        createdByAuthUserId: inserted!.created_by_auth_user_id,
        createdAt: nowIso(inserted!.created_at),
      }
    })
  }

export async function repo_deleteContractLink(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    await withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const visibleLink = (await client.query<{ deal_id: string; purchase_contract_id: string; sale_contract_id: string }>(`select cl.deal_id,cl.purchase_contract_id,cl.sale_contract_id from contract_links cl join trade_deals td on td.id=cl.deal_id where cl.id=$1${visibleSql(actor)}`, params)).rows[0]
      if (!visibleLink) throw new HttpError(404, '背靠背关系不存在')
      const dealParams = !isGlobalReader(actor) ? [visibleLink.deal_id, visibleOwnerAuthUserIds(actor)] : [visibleLink.deal_id]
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

export async function repo_listOtherCosts(this: PostgresRicherBusinessRepository, actor: RicherActor, filters: { dealId?: string; contractId?: string; contractLinkId?: string } = {}) {
    return loadOtherCosts(this.pool, actor, filters)
  }

export async function repo_lockOtherCostLink(this: PostgresRicherBusinessRepository, client: PoolClient, contractLinkId: string, actor: RicherActor) {
    const params = !isGlobalReader(actor) ? [contractLinkId, visibleOwnerAuthUserIds(actor)] : [contractLinkId]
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

export async function repo_createOtherCost(this: PostgresRicherBusinessRepository, contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const link = await this.lockOtherCostLink(client, contractLinkId, actor)
      if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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
      await client.query('insert into other_cost_items(id,deal_id,contract_link_id,cost_type,label,currency,period_start,period_end,expected_payment_date,notes,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [itemId, link.deal_id, contractLinkId, input.costType, label, input.currency, periodStart, periodEnd, expectedPaymentDate, notes, actor.authUserId])
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)', [randomUUID(), itemId, input.entryType, amount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key])
      await recordIdempotency(client, `other-cost:${contractLinkId}`, key, actor, fingerprint, itemId)
      await audit(client, actor, 'other_cost.created', 'other_cost', itemId)
      return { otherCost: (await loadOtherCosts(client, actor, { id: itemId }))[0]!, replayed: false }
    })
  }

export async function repo_createContractOtherCost(this: PostgresRicherBusinessRepository, contractId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const params = !isGlobalReader(actor) ? [contractId, visibleOwnerAuthUserIds(actor)] : [contractId]
      const contract = (await client.query<{
        id: string; deal_id: string | null; status: LegalContract['status']; deal_status: TradeDeal['status'] | null; current_revision_id: string | null
      }>(
        `select lc.id,lc.deal_id,lc.status,td.status deal_status,
          (select id from legal_contract_revisions where contract_id=lc.id and revision_number=lc.current_revision) current_revision_id
         from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${ownerWhere} for update of lc`,
        params,
      )).rows[0]
      if (!contract) throw new HttpError(404, '法律合同不存在或无权访问')
      if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能追加费用')
      if (contract.deal_status && contract.deal_status !== 'active') throw new HttpError(409, '已归档合同归组不能维护费用')
      if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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
      const fingerprint = requestFingerprint({ contractId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
      const replayId = await idempotencyReplay(client, `contract-other-cost:${contractId}`, key, actor, fingerprint)
      if (replayId) return { otherCost: (await loadOtherCosts(client, actor, { id: replayId }))[0]!, replayed: true }
      const itemId = randomUUID()
      let evidenceDocumentId: string | null = null
      if (document) {
        if (contract.current_revision_id) {
          evidenceDocumentId = await this.insertContractEvidence(client, contract.id, contract.current_revision_id, document, actor)
        } else {
          evidenceDocumentId = randomUUID()
          await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason) values($1,$2,$3,$4,$5,$6,$7,$1,1,1,$8,\'\')', [evidenceDocumentId, required(document.fileName, '文件名', 255), document.mimeType, document.byteSize, document.sha256, document.storageKey, actor.authUserId, document.documentKind])
          await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'legal_contract',$3)", [randomUUID(), evidenceDocumentId, contract.id])
          await audit(client, actor, 'document.created', 'document', evidenceDocumentId)
        }
      }
      await client.query('insert into other_cost_items(id,deal_id,contract_id,contract_link_id,cost_type,label,currency,period_start,period_end,expected_payment_date,notes,created_by_auth_user_id) values($1,$2,$3,null,$4,$5,$6,$7,$8,$9,$10,$11)', [itemId, contract.deal_id, contract.id, input.costType, label, input.currency, periodStart, periodEnd, expectedPaymentDate, notes, actor.authUserId])
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)', [randomUUID(), itemId, input.entryType, amount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key])
      await recordIdempotency(client, `contract-other-cost:${contractId}`, key, actor, fingerprint, itemId)
      await audit(client, actor, 'other_cost.created', 'other_cost', itemId)
      return { otherCost: (await loadOtherCosts(client, actor, { id: itemId }))[0]!, replayed: false }
    })
  }

export async function repo_assignLegalContractDeal(this: PostgresRicherBusinessRepository, id: string, dealId: string | null, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const current = (await client.query<{ id: string; deal_id: string | null; status: LegalContract['status'] }>(
        `select lc.id,lc.deal_id,lc.status from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${ownerWhere} for update of lc`,
        params,
      )).rows[0]
      if (!current) throw new HttpError(404, '法律合同不存在')
      if (current.status === 'archived' || current.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能调整所属归组')
      const nextDealId = dealId?.trim() || null
      if (nextDealId === current.deal_id) return (await loadContracts(client, actor, id))[0]!
      if (current.deal_id) {
        const locked = await client.query(
          `select 1 from contract_links where purchase_contract_id=$1 or sale_contract_id=$1
           union all select 1 from executions where purchase_contract_id=$1 or sale_contract_id=$1
           union all select 1 from settlement_periods where legal_contract_id=$1
           limit 1`,
          [id],
        )
        if (locked.rowCount) throw new HttpError(409, '该合同在原归组中已存在背靠背关系、订单或对账记录，不能变更所属归组')
      }
      if (nextDealId) {
        const dealParams = !isGlobalReader(actor) ? [nextDealId, visibleOwnerAuthUserIds(actor)] : [nextDealId]
        const targetDeal = (await client.query<{ id: string; status: TradeDeal['status'] }>(`select td.id,td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
        if (!targetDeal) throw new HttpError(404, '目标合同归组不存在或无权访问')
        if (targetDeal.status !== 'active') throw new HttpError(409, '已归档合同归组不能接收合同')
      }
      await client.query('update legal_contracts set deal_id=$2,updated_at=now() where id=$1', [id, nextDealId])
      await client.query('update other_cost_items set deal_id=$2,updated_at=now() where contract_id=$1', [id, nextDealId])
      await audit(client, actor, 'legal_contract.deal_assigned', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

export async function repo_createDealOtherCost(this: PostgresRicherBusinessRepository, dealId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const dealParams = !isGlobalReader(actor) ? [dealId, visibleOwnerAuthUserIds(actor)] : [dealId]
      const deal = (await client.query<{ id: string; status: TradeDeal['status'] }>(`select td.id,td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '业务项目不存在或无权访问')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护费用')
      if (!(OTHER_COST_TYPES as readonly string[]).includes(input.costType)) throw new HttpError(400, '其他成本类型无效')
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
      const fingerprint = requestFingerprint({ dealId, ...input, document: document ? { sha256: document.sha256, fileName: document.fileName } : null })
      const replayId = await idempotencyReplay(client, `deal-other-cost:${dealId}`, key, actor, fingerprint)
      if (replayId) return { otherCost: (await loadOtherCosts(client, actor, { id: replayId }))[0]!, replayed: true }
      const itemId = randomUUID()
      let evidenceDocumentId: string | null = null
      if (document) {
        evidenceDocumentId = randomUUID()
        await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason) values($1,$2,$3,$4,$5,$6,$7,$1,1,1,$8,\'\')', [evidenceDocumentId, required(document.fileName, '文件名', 255), document.mimeType, document.byteSize, document.sha256, document.storageKey, actor.authUserId, document.documentKind])
        await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'trade_deal',$3)", [randomUUID(), evidenceDocumentId, dealId])
        await audit(client, actor, 'document.created', 'document', evidenceDocumentId)
      }
      await client.query('insert into other_cost_items(id,deal_id,contract_link_id,cost_type,label,currency,period_start,period_end,expected_payment_date,notes,created_by_auth_user_id) values($1,$2,null,$3,$4,$5,$6,$7,$8,$9,$10)', [itemId, dealId, input.costType, label, input.currency, periodStart, periodEnd, expectedPaymentDate, notes, actor.authUserId])
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)', [randomUUID(), itemId, input.entryType, amount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key])
      await recordIdempotency(client, `deal-other-cost:${dealId}`, key, actor, fingerprint, itemId)
      await audit(client, actor, 'other_cost.created', 'other_cost', itemId)
      return { otherCost: (await loadOtherCosts(client, actor, { id: itemId }))[0]!, replayed: false }
    })
  }

export async function repo_reconcileOtherCost(this: PostgresRicherBusinessRepository, id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const visible = (await loadOtherCosts(client, actor, { id }))[0]
      if (!visible) throw new HttpError(404, '其他成本不存在')
      await acquireCanonicalSourceAndBatchLocks(client, [{ sourceType: 'other_cost_item', sourceId: id }])
      const lockCheck = await inspectBusinessCostFinanceLock(client, id, {
        occurredOn: typeof input.occurredOn === 'string' ? input.occurredOn : null,
      })
      if (lockCheck.locked) {
        throw new HttpError(409, lockCheck.reason ?? '该费用已进入财务对账、开票或付款流程，禁止修改')
      }
      let evidenceDocumentId: string
      if (visible.contractLinkId) {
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
        evidenceDocumentId = await this.insertContractEvidence(client, link.sale_contract_id, link.sale_revision_id, document, actor)
        await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,\'actual\',$3,$4,$5,$6,$7,$8),($9,$2,\'offset\',$10,$4,$5,$11,$7,$8)', [randomUUID(), id, actualAmount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key, randomUUID(), locked.estimatedAmount, '实际成本入账后冲抵预估'])
        await client.query('update other_cost_items set expected_payment_date=$2,notes=case when $3=\'\' then notes else $3 end,updated_at=now() where id=$1', [id, expectedPaymentDate, notes])
        await recordIdempotency(client, `other-cost-reconcile:${id}`, key, actor, fingerprint, id)
        await audit(client, actor, 'other_cost.reconciled', 'other_cost', id)
        return { otherCost: (await loadOtherCosts(client, actor, { id }))[0]!, replayed: false }
      }
      if (visible.contractId) {
        const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
        const contractParams = !isGlobalReader(actor) ? [visible.contractId, visibleOwnerAuthUserIds(actor)] : [visible.contractId]
        const contract = (await client.query<{ id: string; status: LegalContract['status']; deal_status: TradeDeal['status'] | null; current_revision_id: string | null }>(
          `select lc.id,lc.status,td.status deal_status,
            (select id from legal_contract_revisions where contract_id=lc.id and revision_number=lc.current_revision) current_revision_id
           from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${ownerWhere} for update of lc`,
          contractParams,
        )).rows[0]
        if (!contract) throw new HttpError(404, '其他成本不存在')
        if (contract.status === 'archived' || contract.status === 'terminated') throw new HttpError(409, '已归档或终止的合同不能维护其他成本')
        if (contract.deal_status && contract.deal_status !== 'active') throw new HttpError(409, '已归档合同归组不能维护其他成本')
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
        if (contract.current_revision_id) {
          evidenceDocumentId = await this.insertContractEvidence(client, contract.id, contract.current_revision_id, document, actor)
        } else {
          evidenceDocumentId = randomUUID()
          await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason) values($1,$2,$3,$4,$5,$6,$7,$1,1,1,$8,\'\')', [evidenceDocumentId, required(document.fileName, '文件名', 255), document.mimeType, document.byteSize, document.sha256, document.storageKey, actor.authUserId, document.documentKind])
          await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'legal_contract',$3)", [randomUUID(), evidenceDocumentId, contract.id])
          await audit(client, actor, 'document.created', 'document', evidenceDocumentId)
        }
        await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,\'actual\',$3,$4,$5,$6,$7,$8),($9,$2,\'offset\',$10,$4,$5,$11,$7,$8)', [randomUUID(), id, actualAmount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key, randomUUID(), locked.estimatedAmount, '实际成本入账后冲抵预估'])
        await client.query('update other_cost_items set expected_payment_date=$2,notes=case when $3=\'\' then notes else $3 end,updated_at=now() where id=$1', [id, expectedPaymentDate, notes])
        await recordIdempotency(client, `other-cost-reconcile:${id}`, key, actor, fingerprint, id)
        await audit(client, actor, 'other_cost.reconciled', 'other_cost', id)
        return { otherCost: (await loadOtherCosts(client, actor, { id }))[0]!, replayed: false }
      }
      if (!visible.dealId) throw new HttpError(404, '其他成本不存在')
      const dealParams = !isGlobalReader(actor) ? [visible.dealId, visibleOwnerAuthUserIds(actor)] : [visible.dealId]
      const deal = (await client.query<{ status: TradeDeal['status'] }>(`select td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0]
      if (!deal) throw new HttpError(404, '其他成本不存在')
      if (deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护其他成本')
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
      evidenceDocumentId = randomUUID()
      await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason) values($1,$2,$3,$4,$5,$6,$7,$1,1,1,$8,\'\')', [evidenceDocumentId, required(document.fileName, '文件名', 255), document.mimeType, document.byteSize, document.sha256, document.storageKey, actor.authUserId, document.documentKind])
      await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'trade_deal',$3)", [randomUUID(), evidenceDocumentId, visible.dealId])
      await audit(client, actor, 'document.created', 'document', evidenceDocumentId)
      await client.query('insert into other_cost_entries(id,cost_item_id,entry_type,amount,occurred_on,evidence_document_id,notes,created_by_auth_user_id,idempotency_key) values($1,$2,\'actual\',$3,$4,$5,$6,$7,$8),($9,$2,\'offset\',$10,$4,$5,$11,$7,$8)', [randomUUID(), id, actualAmount, occurredOn, evidenceDocumentId, notes, actor.authUserId, key, randomUUID(), locked.estimatedAmount, '实际成本入账后冲抵预估'])
      await client.query('update other_cost_items set expected_payment_date=$2,notes=case when $3=\'\' then notes else $3 end,updated_at=now() where id=$1', [id, expectedPaymentDate, notes])
      await recordIdempotency(client, `other-cost-reconcile:${id}`, key, actor, fingerprint, id)
      await audit(client, actor, 'other_cost.reconciled', 'other_cost', id)
      return { otherCost: (await loadOtherCosts(client, actor, { id }))[0]!, replayed: false }
    })
  }

export async function repo_createLegalContract(this: PostgresRicherBusinessRepository, input: CreateLegalContractInput, actor: RicherActor) {
    const hasFolioContracts = await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
    return withTransaction(this.pool, async client => {
      if (input.direction !== 'purchase' && input.direction !== 'sale') throw new HttpError(400, '合同方向无效')
      const requestedDealId = input.dealId?.trim() || null
      let deal: TradeDeal | null = null
      if (requestedDealId) {
        const params = !isGlobalReader(actor) ? [requestedDealId, visibleOwnerAuthUserIds(actor)] : [requestedDealId]
        if (!(await client.query(`select td.id from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)).rowCount) throw new HttpError(404, '业务不存在')
        deal = (await loadDeals(client, actor, requestedDealId))[0]!
        if (deal.status !== 'active') throw new HttpError(409, '已归档业务不能新增合同')
      }
      const legacyTerms = deal?.terms.find(row => row.version === deal!.currentTermsVersion)
      const legacyQuantityUnit = deal?.productId ? (await client.query<{ unit: string }>('select unit from products where id=$1', [deal.productId])).rows[0]?.unit?.trim() || '件' : '件'
      const commercial = input.ownEntityId
        ? await this.contractCommercial(client, input, input.direction)
        : (() => {
            if (!deal || !legacyTerms || !deal.currency || !deal.committedQuantity || !deal.executionStartDate || !deal.executionEndDate) throw new HttpError(400, '请选择合同抬头并完整填写合同条款')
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
              tradeTerm: null,
              paymentDays: input.direction === 'purchase' ? legacyTerms.purchasePaymentDays : legacyTerms.salePaymentDays,
              executionStartDate: deal.executionStartDate,
              executionEndDate: deal.executionEndDate,
              directCosts: []
            }
          })()
      if (deal && input.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能新增销售合同')
      if (input.direction === 'sale' && !input.ownEntityId) await this.requireActiveParty(client, commercial.partyId)
      const hasLines = Boolean(input.lines?.length)
      const hasPricedLines = Boolean(input.lines?.some((line) => line.pricingMode === 'total_amount' ? Boolean(line.totalAmount) : Boolean(line.unitPrice)))
      const completeCommercialTerms = Boolean(commercial.currency && (hasLines || (commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null))) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
      const contractStructure = input.contractStructure ?? (input.documentNature === 'framework' ? 'framework' : (hasPricedLines || Boolean(commercial.quantity && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null)) ? 'complete' : 'framework'))
      if (contractStructure !== 'complete' && contractStructure !== 'framework') throw new HttpError(400, '合同结构无效')
      const documentNature = input.documentNature ?? (contractStructure === 'framework' ? 'framework' : 'formal')
      if (!hasLines && contractStructure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
      const id = randomUUID()
      const revisionId = randomUUID()
      const rawContractNumber = input.contractNumber?.trim() ?? ''
      if (rawContractNumber.length > 200) throw new HttpError(400, '合同编号长度不能超过 200')
      const customTitle = input.title?.trim() || null
      if (customTitle && customTitle.length > 200) throw new HttpError(400, '合同名称长度不能超过 200')
      const signedDate = input.signedDate ? validDate(input.signedDate, '签署日期') : null
      const effectiveDate = input.effectiveDate ? validDate(input.effectiveDate, '生效日期') : null
      const expiryDate = input.expiryDate ? validDate(input.expiryDate, '到期日期') : null
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const lineProductIds = input.lines?.length ? [...new Set(input.lines.map(l => l.productId.trim()).filter(Boolean))] : []
      const extraLineProductIds = lineProductIds.filter(pid => !(input.productIds ?? []).includes(pid))
      const mergedProductIds = input.productIds !== undefined
        ? [...input.productIds, ...extraLineProductIds]
        : extraLineProductIds.length > 0
          ? extraLineProductIds
          : undefined
      const productIds = await this.contractProductIds(client, mergedProductIds, deal)

      // Strict 1:1 guard + same-DB single-transaction write/bind to folio.contracts
      let folioContractId: string | null = input.folioContractId?.trim() || null
      let folioCode: string | null = null
      let inheritedFolioFile: { fileName: string; mimeType: string; byteSize: number; sha256: string; storageKey: string } | null = null
      if (folioContractId) {
        const existingBound = (await client.query<{ id: string; contract_number: string }>('select id,contract_number from legal_contracts where folio_contract_id=$1 limit 1', [folioContractId])).rows[0]
        if (existingBound) throw new HttpError(409, `该 Folio 合同已在 Richer 登记（${existingBound.contract_number}），一份真合同仅对应一条记录，请直接打开编辑`)
      }
      if (hasFolioContracts && (folioContractId || (commercial.ownEntityId && commercial.partyId))) {
        const resolvedOwnId = await resolveFolioRecordId(client, 'own_entities', commercial.ownEntityId)
        const resolvedPartyId = await resolveFolioRecordId(client, 'parties', commercial.partyId)
        const canAutoCreate = Boolean(folioContractId || (resolvedOwnId && resolvedPartyId))
        if (canAutoCreate) {
          const { folioProductIds: validFolioProducts, productQuotas } = await buildFolioProductQuotasFromRicher(
            client,
            productIds,
            input.lines,
            commercial,
          )
          const partyGroupId = !deal?.customerGroupId && input.direction === 'sale'
            ? (await client.query<{ customer_group_id: string | null }>('select customer_group_id from parties where id=$1', [commercial.partyId])).rows[0]?.customer_group_id ?? null
            : null
          const validFolioGroup = await resolveFolioRecordId(client, 'customer_groups', deal?.customerGroupId ?? partyGroupId)
          const folioTitle = customTitle
            || (input.mainDocument?.fileName ? input.mainDocument.fileName.replace(/\.[^.]+$/, '') : '')
            || (rawContractNumber
              ? `${input.direction === 'purchase' ? '采购' : '销售'}${contractStructure === 'framework' ? '框架' : '正式'}合同 ${rawContractNumber}`
              : `${input.direction === 'purchase' ? '采购' : '销售'}${contractStructure === 'framework' ? '框架' : '正式'}合同`)
          const folioContract = await upsertFolioContractFromRicher(client, {
            folioContractId,
            direction: input.direction,
            contractStructure,
            documentNature,
            title: folioTitle,
            ownEntityId: resolvedOwnId ?? commercial.ownEntityId!,
            counterpartyEntityId: resolvedPartyId ?? commercial.partyId,
            customerGroupId: validFolioGroup,
            productIds: validFolioProducts,
            productQuotas,
            signedDate,
            effectiveDate,
            expiryDate,
            currency: commercial.currency ?? null,
            totalAmount: commercial.totalAmount != null ? Number(commercial.totalAmount) : null,
            mainFile: input.mainDocument
              ? {
                  fileName: input.mainDocument.fileName,
                  mimeType: input.mainDocument.mimeType,
                  byteSize: input.mainDocument.byteSize,
                  sha256: input.mainDocument.sha256,
                  storageKey: input.mainDocument.storageKey,
                  ownerAuthUserId: actor.authUserId,
                }
              : null,
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
          })
          folioContractId = folioContract.id
          folioCode = folioContract.code
          if (!input.mainDocument && folioContract.files.length > 0) {
            const f = folioContract.files[0]!
            inheritedFolioFile = {
              fileName: f.fileName,
              mimeType: f.mimeType,
              byteSize: f.byteSize,
              sha256: f.sha256,
              storageKey: f.storageKey,
            }
          }
        }
      }

      const contractNumber = rawContractNumber || folioCode || `FC-${id.slice(0, 8).toUpperCase()}`
      const values = [commercial.ownEntityId, commercial.partyId, commercial.customerTitleId, commercial.currency, commercial.quantity, commercial.quantityUnit, commercial.pricingMode, commercial.unitPrice, commercial.totalAmount, commercial.taxBasis, commercial.taxRate, commercial.priceBasis, commercial.tradeTerm ?? null, commercial.paymentDays, commercial.executionStartDate, commercial.executionEndDate]
      try {
        await client.query('insert into legal_contracts(id,deal_id,direction,contract_structure,document_nature,title,contract_number,own_entity_id,party_id,customer_title_id,currency,quantity,quantity_unit,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,trade_term,payment_days,execution_start_date,execution_end_date,signed_date,effective_date,expiry_date,owner_auth_user_id,folio_contract_id,folio_code) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)', [id, deal?.id ?? null, input.direction, contractStructure, documentNature, customTitle, contractNumber, ...values, signedDate, effectiveDate, expiryDate, actor.authUserId, folioContractId, folioCode])
        await client.query("insert into legal_contract_revisions(id,contract_id,revision_number,amendment_type,change_reason,contract_number,own_entity_id,party_id,customer_title_id,currency,quantity,quantity_unit,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,trade_term,payment_days,execution_start_date,execution_end_date,signed_date,effective_date,expiry_date,status,created_by_auth_user_id) values($1,$2,1,'initial','初始版本',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'draft',$23)", [revisionId, id, contractNumber, ...values, signedDate, effectiveDate, expiryDate, actor.authUserId])
        if (input.mainDocument) {
          await this.insertContractEvidence(client, id, revisionId, { ...input.mainDocument, documentKind: input.mainDocument.documentKind ?? 'main_contract' }, actor)
        } else if (inheritedFolioFile) {
          await this.insertContractEvidence(client, id, revisionId, { ...inheritedFolioFile, documentKind: 'main_contract' }, actor)
        }
        for (const [sortOrder, productId] of productIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id,product_id,sort_order) values($1,$2,$3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id,product_id,sort_order) values($1,$2,$3)', [revisionId, productId, sortOrder])
        }
        if (input.lines?.length) {
          await insertNormalizedContractLines(client, id, input.lines)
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

export async function repo_updateDraftLegalContract(this: PostgresRicherBusinessRepository, id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) {
    const hasFolioContracts = await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
    const hasContractLines = await this.pool.query('select 1 from contract_lines limit 0').then(() => true, () => false)
    return withTransaction(this.pool, async client => {
      const currentContract = (await loadContracts(client, actor, id))[0]
      if (!currentContract) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status !== 'draft') throw new HttpError(409, '只有录入草稿可以直接编辑')
      const nextDealId = input.dealId !== undefined ? (input.dealId?.trim() || null) : currentContract.dealId
      const deal = nextDealId ? (await loadDeals(client, actor, nextDealId))[0] ?? null : null
      if (nextDealId && !deal) throw new HttpError(404, '业务不存在')
      if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务不能编辑合同草稿')
      const contractNumber = required(input.contractNumber, '合同编号', 200)
      const nextTitle = input.title !== undefined ? (input.title?.trim() || null) : (currentContract.title ?? null)
      const nextDocumentNature = input.documentNature ?? currentContract.documentNature ?? (row.contract_structure === 'framework' ? 'framework' : 'formal')
      const signedDate = input.signedDate ? validDate(input.signedDate, '签署日期') : null
      const effectiveDate = input.effectiveDate ? validDate(input.effectiveDate, '生效日期') : null
      const expiryDate = input.expiryDate ? validDate(input.expiryDate, '到期日期') : null
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const commercial = await this.contractCommercial(client, input, row.direction, currentContract)
      const lineProductIds = input.lines?.length ? [...new Set(input.lines.map(l => l.productId.trim()).filter(Boolean))] : []
      const baseProductIds = input.productIds ?? currentContract.productIds
      const extraLineProductIds = lineProductIds.filter(pid => !baseProductIds.includes(pid))
      const requestedProductIds = input.productIds !== undefined
        ? [...input.productIds, ...extraLineProductIds]
        : extraLineProductIds.length > 0
          ? [...currentContract.productIds, ...extraLineProductIds]
          : undefined
      const productIds = await this.contractProductIds(client, requestedProductIds, deal, currentContract)
      if (deal && row.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能编辑销售合同草稿')
      const hasLines = input.lines !== undefined && input.lines.length > 0
      const nextStructure = hasLines
        ? (input.lines!.some((line) => line.pricingMode === 'total_amount' ? Boolean(line.totalAmount) : Boolean(line.unitPrice)) ? 'complete' : 'framework')
        : row.contract_structure
      const completeCommercialTerms = Boolean(commercial.currency && commercial.quantity && commercial.quantityUnit && (commercial.pricingMode === 'unit_price' ? commercial.unitPrice !== null : commercial.totalAmount !== null) && commercial.taxBasis && commercial.taxRate !== null && commercial.priceBasis && commercial.paymentDays !== null && commercial.executionStartDate && commercial.executionEndDate)
      if (!hasLines && row.contract_structure === 'complete' && !completeCommercialTerms) throw new HttpError(400, '完整合同必须填写完整商业条款；如需后补报价或协议，请选择框架合同')
      const values = [commercial.ownEntityId, commercial.partyId, commercial.customerTitleId, commercial.currency, commercial.quantity, commercial.quantityUnit, commercial.pricingMode, commercial.unitPrice, commercial.totalAmount, commercial.taxBasis, commercial.taxRate, commercial.priceBasis, commercial.tradeTerm ?? null, commercial.paymentDays, commercial.executionStartDate, commercial.executionEndDate]
      try {
        await client.query('update legal_contracts set deal_id=$2,contract_structure=$3,document_nature=$4,title=$5,contract_number=$6,own_entity_id=$7,party_id=$8,customer_title_id=$9,currency=$10,quantity=$11,quantity_unit=$12,pricing_mode=$13,unit_price=$14,total_amount=$15,tax_basis=$16,tax_rate=$17,price_basis=$18,trade_term=$19,payment_days=$20,execution_start_date=$21,execution_end_date=$22,signed_date=$23,effective_date=$24,expiry_date=$25,updated_at=now() where id=$1', [id, nextDealId, nextStructure, nextDocumentNature, nextTitle, contractNumber, ...values, signedDate, effectiveDate, expiryDate])
        await client.query("update legal_contract_revisions set contract_number=$3,own_entity_id=$4,party_id=$5,customer_title_id=$6,currency=$7,quantity=$8,quantity_unit=$9,pricing_mode=$10,unit_price=$11,total_amount=$12,tax_basis=$13,tax_rate=$14,price_basis=$15,trade_term=$16,payment_days=$17,execution_start_date=$18,execution_end_date=$19,signed_date=$20,effective_date=$21,expiry_date=$22,status='draft' where contract_id=$1 and revision_number=$2", [id, row.current_revision, contractNumber, ...values, signedDate, effectiveDate, expiryDate])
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
        if (input.lines !== undefined && hasContractLines) {
          await client.query('delete from contract_lines where contract_id=$1', [id])
          if (input.lines.length > 0) await insertNormalizedContractLines(client, id, input.lines)
        }
        if (currentContract.folioContractId && hasFolioContracts && (row.direction === 'purchase' || row.direction === 'sale')) {
          const allowedProductSet = new Set(productIds)
          const effectiveLines = (input.lines !== undefined ? input.lines : (currentContract.lines ?? []))
            .filter((line) => Boolean(line.productId && allowedProductSet.has(line.productId)))
          const { folioProductIds: validFolioProducts, productQuotas } = await buildFolioProductQuotasFromRicher(
            client,
            productIds,
            effectiveLines,
            commercial,
          )
          const resolvedOwn = await resolveFolioRecordId(client, 'own_entities', commercial.ownEntityId)
          const resolvedParty = await resolveFolioRecordId(client, 'parties', commercial.partyId)
          const resolvedGroup = await resolveFolioRecordId(client, 'customer_groups', deal?.customerGroupId ?? null)
          await upsertFolioContractFromRicher(client, {
            folioContractId: currentContract.folioContractId,
            direction: row.direction,
            contractStructure: nextStructure,
            documentNature: nextDocumentNature,
            title: nextTitle || contractNumber,
            ownEntityId: resolvedOwn ?? '',
            counterpartyEntityId: resolvedParty ?? '',
            customerGroupId: resolvedGroup,
            productIds: validFolioProducts,
            productQuotas: input.lines !== undefined || commercial.quantity !== currentContract.quantity ? productQuotas : undefined,
            signedDate,
            effectiveDate,
            expiryDate,
            currency: commercial.currency ?? null,
            totalAmount: commercial.totalAmount != null ? Number(commercial.totalAmount) : null,
            actorAuthUserId: actor.authUserId,
            actorDisplayName: actor.displayName,
            replaceRelations: true,
          })
        }
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '法律合同已存在')
        throw error
      }
      await audit(client, actor, 'legal_contract.draft_updated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

export async function repo_reviseLegalContract(this: PostgresRicherBusinessRepository, id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) {
    const hasFolioContracts = await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
    return withTransaction(this.pool, async client => {
      const visible = await loadContracts(client, actor, id)
      if (!visible[0]) throw new HttpError(404, '法律合同不存在')
      const currentContract = visible[0]
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status === 'archived' || row.status === 'terminated') throw new HttpError(409, '已终止或归档合同不能继续修订')
      if (!['administrative', 'content_update', 'renewal', 'termination'].includes(input.amendmentType)) throw new HttpError(400, '修订类型无效')
      if ((input.amendmentType === 'content_update' || input.amendmentType === 'renewal') && !documentInput) throw new HttpError(400, '内容变更或续签必须上传报价单、补充协议或新版合同主件')
      const reason = required(input.changeReason, '修订原因', 500)
      const contractNumber = required(input.contractNumber, '合同编号', 200)
      const signedDate = input.signedDate === undefined ? currentContract.signedDate : validDate(input.signedDate, '签署日期')
      const effectiveDate = input.effectiveDate === undefined ? currentContract.effectiveDate : validDate(input.effectiveDate, '生效日期')
      const expiryDate = input.expiryDate === undefined ? currentContract.expiryDate : validDate(input.expiryDate, '到期日期')
      if (effectiveDate && expiryDate && expiryDate < effectiveDate) throw new HttpError(400, '到期日期不能早于生效日期')
      const commercial = await this.contractCommercial(client, input, row.direction, currentContract)
      const deal = currentContract.dealId ? (await loadDeals(client, actor, currentContract.dealId))[0] ?? null : null
      const productIds = await this.contractProductIds(client, input.productIds, deal, currentContract)
      if (deal && row.direction === 'sale' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能修订销售合同')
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
      if (currentContract.folioContractId && hasFolioContracts && (row.direction === 'purchase' || row.direction === 'sale')) {
        const allowedProductSet = new Set(productIds)
        const { folioProductIds: validFolioProducts, productQuotas } = await buildFolioProductQuotasFromRicher(
          client,
          productIds,
          (currentContract.lines ?? []).filter((line) => Boolean(line.productId && allowedProductSet.has(line.productId))),
          commercial,
        )
        const resolvedOwn = await resolveFolioRecordId(client, 'own_entities', commercial.ownEntityId)
        const resolvedParty = await resolveFolioRecordId(client, 'parties', commercial.partyId)
        const resolvedGroup = await resolveFolioRecordId(client, 'customer_groups', deal?.customerGroupId ?? null)
        await upsertFolioContractFromRicher(client, {
          folioContractId: currentContract.folioContractId,
          direction: row.direction,
          contractStructure: row.contract_structure,
          title: currentContract.title || contractNumber,
          ownEntityId: resolvedOwn ?? '',
          counterpartyEntityId: resolvedParty ?? '',
          customerGroupId: resolvedGroup,
          productIds: validFolioProducts,
          productQuotas: commercial.quantity !== currentContract.quantity ? productQuotas : undefined,
          signedDate,
          effectiveDate,
          expiryDate,
          currency: commercial.currency ?? null,
          totalAmount: commercial.totalAmount != null ? Number(commercial.totalAmount) : null,
          mainFile: documentInput
            ? {
                fileName: documentInput.fileName,
                mimeType: documentInput.mimeType,
                byteSize: documentInput.byteSize,
                sha256: documentInput.sha256,
                storageKey: documentInput.storageKey,
                ownerAuthUserId: actor.authUserId,
              }
            : null,
          actorAuthUserId: actor.authUserId,
          actorDisplayName: actor.displayName,
          replaceRelations: true,
        })
      }
      await audit(client, actor, input.amendmentType === 'termination' ? 'legal_contract.terminated' : 'legal_contract.revised', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

export async function repo_activateLegalContract(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const visibleContract = (await loadContracts(client, actor, id))[0]
      if (!visibleContract) throw new HttpError(404, '法律合同不存在')
      let deal: { customer_group_id: string | null; customer_party_id: string | null; status: TradeDeal['status'] } | null = null
      if (visibleContract.dealId) {
        const dealParams = !isGlobalReader(actor) ? [visibleContract.dealId, visibleOwnerAuthUserIds(actor)] : [visibleContract.dealId]
        deal = (await client.query<{ customer_group_id: string | null; customer_party_id: string | null; status: TradeDeal['status'] }>(`select td.customer_group_id,td.customer_party_id,td.status from trade_deals td where td.id=$1${visibleSql(actor)} for update`, dealParams)).rows[0] ?? null
        if (!deal) throw new HttpError(404, '法律合同不存在')
      }
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [id])).rows[0]!
      if (row.status !== 'draft' && row.status !== 'archived') throw new HttpError(409, '只有草稿或已停用合同可以启用')
      if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务不能启用合同')
      if (deal && row.direction === 'sale' && !deal.customer_group_id) throw new HttpError(409, '历史业务必须先补绑客户集团，才能启用销售合同')
      if (!row.party_id) throw new HttpError(409, '启用前请先补全往来主体')
      if (row.direction === 'sale') await this.requireActiveParty(client, row.party_id)
      const effectiveStartDate = row.execution_start_date ?? row.effective_date
      const effectiveEndDate = row.execution_end_date ?? row.expiry_date
      const commercialTermsComplete = Boolean(row.currency && row.quantity && row.quantity_unit && (row.pricing_mode === 'unit_price' ? row.unit_price !== null : row.total_amount !== null) && row.tax_basis && row.tax_rate !== null && row.price_basis && row.payment_days !== null && effectiveStartDate && effectiveEndDate)
      if (row.contract_structure === 'complete' && !commercialTermsComplete) throw new HttpError(409, '完整合同商业条款尚未完整，不能完成录入')
      if (!(await client.query('select 1 from contract_document_heads where contract_id=$1', [id])).rowCount) throw new HttpError(409, '启用前必须上传合同主件')
      await client.query("update legal_contracts set status='effective',updated_at=now() where id=$1", [id])
      if (commercialTermsComplete && !(await client.query("select 1 from execution_bases where contract_id=$1 and entry_status='completed' limit 1", [id])).rowCount) {
        const revision = visibleContract.revisions.find(item => item.revisionNumber === row.current_revision) ?? visibleContract.revisions.at(-1)!
        const evidence = (await client.query<{ id: string; document_kind: RicherDocument['documentKind'] }>("select d.id,d.document_kind from documents d join document_links dl on dl.document_id=d.id and dl.linked_type='legal_contract' and dl.linked_id=$1 where d.contract_revision_id=$2 or d.id=(select document_id from contract_document_heads where contract_id=$1) order by (d.contract_revision_id=$2) desc,d.created_at desc limit 1", [id, revision.id])).rows[0]!
        const sourceType = evidence.document_kind === 'quotation' ? 'quotation' : evidence.document_kind === 'addendum' ? 'addendum' : evidence.document_kind === 'order' ? 'confirmed_order' : 'contract'
        const basisId = randomUUID()
        const intervalId = randomUUID()
        await client.query("insert into execution_bases(id,contract_id,basis_number,source_type,source_document_id,contract_revision_id,purpose,entry_status,quantity,quantity_unit,valid_from,valid_to,created_by_auth_user_id,completed_at) values($1,$2,$3,$4,$5,$6,'independent','completed',$7,$8,$9,$10,$11,now())", [basisId, id, row.contract_number, sourceType, evidence.id, revision.id, row.quantity, row.quantity_unit, effectiveStartDate, effectiveEndDate, actor.authUserId])
        await client.query("insert into price_intervals(id,basis_id,contract_revision_id,source_document_id,start_date,end_date,currency,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,direct_costs,entry_status,change_reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,'completed','完成合同录入时生成初始执行价格',$16)", [intervalId, basisId, revision.id, evidence.id, effectiveStartDate, effectiveEndDate, row.currency, row.pricing_mode, row.unit_price, row.total_amount, row.tax_basis, row.tax_rate, row.price_basis, row.payment_days, JSON.stringify(revision.directCosts), actor.authUserId])
        await audit(client, actor, 'execution_basis.completed', 'execution_basis', basisId)
      }
      await audit(client, actor, row.status === 'archived' ? 'legal_contract.reactivated' : 'legal_contract.activated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

export async function repo_deactivateLegalContract(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const contract = (await client.query<{ status: LegalContract['status']; deal_status: TradeDeal['status'] | null }>(`select lc.status,td.status deal_status from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${ownerWhere} for update of lc`, params)).rows[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以停用')
      if (contract.deal_status && contract.deal_status !== 'active') throw new HttpError(409, '已归档业务不能停用合同')
      await client.query("update legal_contracts set status='archived',updated_at=now() where id=$1", [id])
      await audit(client, actor, 'legal_contract.deactivated', 'legal_contract', id)
      return (await loadContracts(client, actor, id))[0]!
    })
  }

export async function repo_createExecutionBasis(this: PostgresRicherBusinessRepository, contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const contract = (await loadContracts(client, actor, contractId))[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      await client.query('select id from legal_contracts where id=$1 for update', [contractId])
      return this.saveExecutionBasis(client, contract, input, actor, document)
    })
  }

export async function repo_updateExecutionBasis(this: PostgresRicherBusinessRepository, id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const basis = (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1', [id])).rows[0]
      if (!basis) throw new HttpError(404, '执行依据草稿不存在')
      const contract = (await loadContracts(client, actor, basis.contract_id))[0]
      if (!contract) throw new HttpError(404, '执行依据草稿不存在')
      await client.query('select id from legal_contracts where id=$1 for update', [contract.id])
      return this.saveExecutionBasis(client, contract, input, actor, document, id)
    })
  }

export async function repo_createContractLegalEvent(this: PostgresRicherBusinessRepository, contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) {
    return withTransaction(this.pool, async client => {
      const contract = (await loadContracts(client, actor, contractId))[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      const row = (await client.query<ContractRow>('select * from legal_contracts where id=$1 for update', [contractId])).rows[0]!
      if (row.status === 'draft') throw new HttpError(409, '合同录入完成后才能登记终止或解约')
      if (row.deal_id && !(await client.query("select 1 from trade_deals where id=$1 and status='active' for update", [row.deal_id])).rowCount) throw new HttpError(409, '已归档业务不能登记合同法律事件')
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

export async function repo_createContractAmountItem(this: PostgresRicherBusinessRepository, contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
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

export async function repo_deleteLegalContract(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const contract = (await client.query<{ status: LegalContract['status']; deal_status: TradeDeal['status'] | null; folio_contract_id: string | null }>(`select lc.status,td.status deal_status,lc.folio_contract_id from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${ownerWhere} for update of lc`, params)).rows[0]
      if (!contract) throw new HttpError(404, '法律合同不存在')
      if (contract.deal_status && contract.deal_status !== 'active') throw new HttpError(409, '已归档业务中的合同不能删除；请先恢复业务')
      if (!['draft', 'effective', 'archived'].includes(contract.status)) throw new HttpError(409, '终止或解约合同属于法律历史，不能删除')

      // Contracts backed by Folio core DB must go through unified Folio soft-delete
      // so syncFolioContractsToRicher never resurrects a deleted contract.
      if (contract.folio_contract_id) {
        const softDeleteRes = await softDeleteFolioContract(client, {
          id: contract.folio_contract_id,
          actorAuthUserId: actor.authUserId,
          actorDisplayName: actor.displayName,
        })
        if (softDeleteRes.outcome === 'not_found') throw new HttpError(404, '法律合同不存在')
        if (softDeleteRes.outcome === 'expired') throw new HttpError(410, '合同删除已满 30 天，已进入自动清理队列')
        if (softDeleteRes.outcome === 'blocked') {
          throw new HttpError(409, '合同已有归组、配对、订单、对账、其他成本或其他业务关联，不能删除；请改用归档')
        }
        return []
      }
      const links = (await client.query<{ id: string }>('select id from contract_links where purchase_contract_id=$1 or sale_contract_id=$1 order by id for update', [id])).rows
      const linkIds = links.map((link) => link.id)
      const evidence = await client.query(`
        select 1 from executions where purchase_contract_id=$1 or sale_contract_id=$1
        union all select 1 from settlement_periods where legal_contract_id=$1
        union all select 1 from contract_legal_events where contract_id=$1
        union all select 1 from contract_amount_items where contract_id=$1
        union all select 1 from other_cost_items where contract_id=$1 or contract_link_id=any($2::text[])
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

async function insertNormalizedContractLines(client: PoolClient, contractId: string, lines: ContractLineInput[], startSortOrder = 0, sourceFileId?: string | null) {
  for (const [idx, line] of lines.entries()) {
    const productId = required(line.productId, '明细产品', 120)
    const pricingMode = line.pricingMode === 'total_amount' ? 'total_amount' : 'unit_price'
    const quantity = line.quantity ? dec(line.quantity, '明细数量', true, 3).toString(3) : null
    const quantityUnit = line.quantityUnit?.trim() || null
    const unitWeightKg = line.unitWeightKg ? dec(line.unitWeightKg, '包装净重', true, 4).toString(4) : null
    const unitPrice = pricingMode === 'unit_price' && line.unitPrice ? dec(line.unitPrice, '明细单价', false, 6).toString(6) : null
    const totalAmount = pricingMode === 'total_amount' && line.totalAmount ? dec(line.totalAmount, '明细总价', false, 2).toString(2) : null
    const taxRate = line.taxRate !== undefined && line.taxRate !== null && line.taxRate !== '' ? dec(line.taxRate, '明细税率', false, 2).toString(2) : null
    if (taxRate !== null && Number(taxRate) > 100) throw new HttpError(400, '明细税率不能超过 100')
    const taxBasis = line.taxBasis ?? null
    if (taxBasis !== null && taxBasis !== 'tax_inclusive' && taxBasis !== 'tax_exclusive') throw new HttpError(400, '明细含税口径无效')
    const tradeTerm = line.tradeTerm ?? null
    if (tradeTerm !== null && !(TRADE_TERMS as readonly string[]).includes(tradeTerm)) throw new HttpError(400, '明细贸易术语无效')
    const priceBasis = line.priceBasis ?? (tradeTerm ? tradeTermToPriceBasis(tradeTerm) : null)
    if (priceBasis !== null && priceBasis !== 'delivered' && priceBasis !== 'ex_works') throw new HttpError(400, '明细报价交付方式无效')
    const paymentDays = line.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '明细账期天数无效')
    const validFrom = line.validFrom ? validDate(line.validFrom, '价格生效日') : null
    const validTo = line.validTo ? validDate(line.validTo, '价格截止日') : null
    if (validFrom && validTo && validTo < validFrom) throw new HttpError(400, '明细价格截止日不能早于生效日')
    const changeReason = line.changeReason?.trim().slice(0, 500) ?? ''
    await client.query(
      'insert into contract_lines(id,contract_id,product_id,quantity,quantity_unit,unit_weight_kg,pricing_mode,unit_price,total_amount,tax_rate,tax_basis,trade_term,price_basis,payment_days,valid_from,valid_to,source_file_id,change_reason,sort_order) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)',
      [line.id?.trim() || randomUUID(), contractId, productId, quantity, quantityUnit, unitWeightKg, pricingMode, unitPrice, totalAmount, taxRate, taxBasis, tradeTerm, priceBasis, paymentDays, validFrom, validTo, line.sourceFileId ?? sourceFileId ?? null, changeReason, startSortOrder + idx],
    )
  }
}

export async function repo_upsertContractLines(
  this: PostgresRicherBusinessRepository,
  contractId: string,
  lines: ContractLineInput[],
  actor: RicherActor,
  options: { mode?: 'replace' | 'quote_update'; sourceDocument?: ContractEvidenceDocumentInput } = {},
) {
  const hasFolioContracts = await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
  const hasPacta = await hasPactaTables(this.pool)
  return withTransaction(this.pool, async client => {
    const current = (await loadContracts(client, actor, contractId))[0]
    if (!current) throw new HttpError(404, '法律合同不存在')
    const deal = current.dealId ? (await loadDeals(client, actor, current.dealId))[0] ?? null : null
    if (deal && deal.status !== 'active') throw new HttpError(409, '已归档业务项目不能维护合同价格明细')
    if (current.status === 'archived' || current.status === 'terminated') throw new HttpError(409, '已终止或归档合同不能维护价格明细')
    if (!lines.length) throw new HttpError(400, '请至少提供一条产品与价格明细')
    const mode = options.mode ?? 'quote_update'
    if (mode === 'replace' && current.status !== 'draft') throw new HttpError(409, '正式合同请通过追加报价/调价方式更新价格，不直接覆盖历史行')

    const lineProductIds = [...new Set(lines.map(item => item.productId.trim()).filter(Boolean))]
    await this.contractProductIds(client, [...new Set([...current.productIds, ...lineProductIds])], deal, current)

    let sourceFileId: string | null = null
    const revision = current.revisions.find(item => item.revisionNumber === current.currentRevision) ?? current.revisions.at(-1)!
    if (options.sourceDocument) {
      sourceFileId = await this.insertContractEvidence(client, contractId, revision.id, options.sourceDocument, actor)
      if (current.folioContractId && hasFolioContracts) {
        const folioFile = await upsertFolioFile(client, {
          fileName: options.sourceDocument.fileName,
          mimeType: options.sourceDocument.mimeType,
          byteSize: options.sourceDocument.byteSize,
          sha256: options.sourceDocument.sha256,
          storageKey: options.sourceDocument.storageKey,
          ownerAuthUserId: actor.authUserId,
        })
        const existingCount = Number((await client.query<{ cnt: string }>('select count(*) cnt from folio.contract_files where contract_id=$1', [current.folioContractId])).rows[0]?.cnt ?? 0)
        await client.query('insert into folio.contract_files(contract_id,file_id,sort_order) values($1,$2,$3) on conflict(contract_id,file_id) do nothing', [current.folioContractId, folioFile.id, existingCount])
      }
    }

    if (mode === 'replace') {
      await client.query('delete from contract_lines where contract_id=$1', [contractId])
      await insertNormalizedContractLines(client, contractId, lines, 0, sourceFileId)
    } else {
      // Quote update: close overlapping open/active lines of the same product at previousDate(validFrom)
      for (const line of lines) {
        if (!line.validFrom) continue
        const nextStart = validDate(line.validFrom, '价格生效日')
        const cutoff = previousDate(nextStart)
        await client.query(
          'update contract_lines set valid_to=$3,updated_at=now() where contract_id=$1 and product_id=$2 and (valid_from is null or valid_from < $4) and (valid_to is null or valid_to >= $4)',
          [contractId, line.productId.trim(), cutoff, nextStart],
        )
      }
      const nextSort = (current.lines?.length ?? 0)
      await insertNormalizedContractLines(client, contractId, lines, nextSort, sourceFileId)
    }

    // Ensure unioned productIds & physical agreed quantities on legal_contract_products & folio.contract_products
    const unionProducts = [...new Set([...current.productIds, ...lineProductIds])]
    if (unionProducts.length > current.productIds.length) {
      for (let i = current.productIds.length; i < unionProducts.length; i++) {
        await client.query('insert into legal_contract_products(contract_id,product_id,sort_order) values($1,$2,$3) on conflict do nothing', [contractId, unionProducts[i], i])
        await client.query('insert into legal_contract_revision_products(contract_revision_id,product_id,sort_order) values($1,$2,$3) on conflict do nothing', [revision.id, unionProducts[i], i])
      }
    }
    if (current.folioContractId && hasFolioContracts) {
      const { productQuotas } = await buildFolioProductQuotasFromRicher(client, lineProductIds, lines, null)
      if (mode === 'replace') {
        await upsertFolioContractProductQuotas(client, current.folioContractId, productQuotas, { replace: false })
      } else {
        // quote_update: preserve existing agreed_quantity on products that already have one so price revisions never overwrite/double-sum volume
        const existingFolio = await getFolioContract(client, current.folioContractId)
        const existingByProd = new Map((existingFolio?.productQuotas ?? []).map((q) => [q.productId, q]))
        const mergedQuotas = productQuotas.map((q) => {
          const prev = existingByProd.get(q.productId)
          if (prev && prev.agreedQuantity != null) {
            return {
              productId: q.productId,
              agreedQuantity: prev.agreedQuantity,
              agreedUnit: prev.agreedUnit,
              unitWeightKg: prev.unitWeightKg ?? q.unitWeightKg ?? null,
              quotaDeductionBasis: prev.quotaDeductionBasis,
            }
          }
          return q
        })
        if (mergedQuotas.length) {
          await upsertFolioContractProductQuotas(client, current.folioContractId, mergedQuotas, { replace: false })
        }
      }
    }

    await client.query('update legal_contracts set updated_at=now() where id=$1', [contractId])
    if (current.folioContractId && hasPacta) {
      await syncPactaFulfillmentsWithClient(client, actor, { folioContractId: current.folioContractId }, { assumePactaExists: true })
    }
    await audit(client, actor, mode === 'quote_update' ? 'legal_contract.lines_quoted' : 'legal_contract.lines_replaced', 'legal_contract', contractId)
    const refreshed = await loadContracts(client, actor, contractId)
    return (hasPacta ? await attachContractFulfillmentProgress(client, refreshed) : refreshed)[0]!
  })
}

export async function repo_findContractByFileSha256(
  this: PostgresRicherBusinessRepository,
  sha256: string,
  actor: RicherActor,
): Promise<DuplicateContractLookupResult> {
  const normalized = sha256.trim()
  if (!normalized) return { legalContract: null, folioContractId: null, folioCode: null, title: null }

  const visibleContracts = await loadContracts(this.pool, actor)
  const visibleById = new Map(visibleContracts.map(c => [c.id, c]))
  const visibleByFolioId = new Map(visibleContracts.filter(c => c.folioContractId).map(c => [c.folioContractId!, c]))

  // 1. Check Folio files/contracts first
  const hasFolio = await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
  if (hasFolio) {
    const folioMatch = await findFolioContractByFileSha256(this.pool, normalized)
    if (folioMatch) {
      return {
        legalContract: visibleByFolioId.get(folioMatch.id) ?? null,
        folioContractId: folioMatch.id,
        folioCode: folioMatch.code,
        title: folioMatch.title,
      }
    }
  }

  // 2. Fallback to Richer documents table
  const docMatch = (
    await this.pool.query<{ linked_id: string }>(
      `select dl.linked_id from documents d join document_links dl on dl.document_id=d.id
       where d.sha256=$1 and d.is_current=1 and dl.linked_type='legal_contract'
       order by case when d.document_kind='main_contract' then 0 else 1 end, d.created_at asc limit 1`,
      [normalized],
    )
  ).rows[0]
  if (docMatch && visibleById.has(docMatch.linked_id)) {
    const lc = visibleById.get(docMatch.linked_id)!
    return {
      legalContract: lc,
      folioContractId: lc.folioContractId ?? null,
      folioCode: lc.folioCode ?? null,
      title: lc.contractNumber,
    }
  }

  return { legalContract: null, folioContractId: null, folioCode: null, title: null }
}

