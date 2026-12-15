import { hasRicherPermission } from './permissions.js'
import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import { type QueryResultRow } from 'pg'
import type { AuditEvent,Category,ContributionFilters,ContributionReport,CreateVerifiedProfitDeclarationInput,Currency,RicherActor,RicherDocument,TradeDeal,VerifiedProfitDeclaration,VerifiedProfitReview } from './domain.js'
import { HttpError } from './httpError.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { nowIso } from './postgresDealRows.js'
import { audit,loadContracts,loadDeals,loadExecutions,loadOtherCosts,loadStandaloneAmountItems,Queryable,requestFingerprint,required,visibleOwnerAuthUserIds,visibleSql,withTransaction } from './postgresRepositoryHelpers.js'
import { buildContributionReport,buildVerifiedProfitReview,prepareVerifiedProfitComponents,type ContributionSourceData } from './verifiedProfit.js'

export async function repo_loadVerifiedProfitDeclarations(this: PostgresRicherBusinessRepository, queryable: Queryable, actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    const params: unknown[] = []
    let where = 'where true'
    if (filters.dealId) { params.push(filters.dealId); where += ` and vpd.deal_id=$${params.length}` }
    if (filters.month) { params.push(`${filters.month}-01`); where += ` and vpd.month=$${params.length}::date` }
    if (filters.currency) { params.push(filters.currency); where += ` and vpd.currency=$${params.length}` }
    if (!isGlobalReader(actor)) { params.push(visibleOwnerAuthUserIds(actor)); where += ` and td.owner_auth_user_id=any($${params.length}::text[])` }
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

export async function repo_listVerifiedProfitDeclarations(this: PostgresRicherBusinessRepository, actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) {
    if (filters.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    return this.loadVerifiedProfitDeclarations(this.pool, actor, filters)
  }

export async function repo_contributionSourceData(this: PostgresRicherBusinessRepository, actor: RicherActor): Promise<ContributionSourceData> {
    const [
      deals,
      allContracts,
      allExecutions,
      freightOrders,
      settlements,
      otherCosts,
      standaloneAmountItems,
      declarations,
    ] = await Promise.all([
      loadDeals(this.pool, actor),
      loadContracts(this.pool, actor),
      loadExecutions(this.pool, actor),
      this.listFreight(actor),
      this.loadSettlementPeriods(this.pool, actor),
      loadOtherCosts(this.pool, actor),
      loadStandaloneAmountItems(this.pool, actor),
      this.loadVerifiedProfitDeclarations(this.pool, actor),
    ])
    const dealsById = new Map(deals.map(deal => [deal.id, deal]))
    const allContractsById = new Map(allContracts.map(contract => [contract.id, contract]))
    const contracts = allContracts.filter(contract => Boolean(contract.dealId) && dealsById.has(contract.dealId!))
    const DIRECT_UNGROUPED_DEAL_ID = '__direct_m2m_executions__'
    let hasDirectUngrouped = false
    const executions = allExecutions.flatMap(execution => {
      const saleContract = execution.saleContractId ? allContractsById.get(execution.saleContractId) : undefined
      const purchaseContract = execution.purchaseContractId ? allContractsById.get(execution.purchaseContractId) : undefined
      // M2M zero-drop rule (TRADA-15 Rule 7.2): prefer execution.dealId -> saleContract.dealId -> purchaseContract.dealId -> synthetic ungrouped bucket
      const effectiveDealId =
        (execution.dealId && dealsById.has(execution.dealId) ? execution.dealId : null) ??
        (saleContract?.dealId && dealsById.has(saleContract.dealId) ? saleContract.dealId : null) ??
        (purchaseContract?.dealId && dealsById.has(purchaseContract.dealId) ? purchaseContract.dealId : null) ??
        DIRECT_UNGROUPED_DEAL_ID
      const deal = dealsById.get(effectiveDealId)
      const sale = execution.saleContractRevisionId ? saleContract?.revisions.find(revision => revision.id === execution.saleContractRevisionId) : undefined
      const purchase = execution.purchaseContractRevisionId ? purchaseContract?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId) : undefined
      const currency = sale?.currency ?? saleContract?.currency ?? purchase?.currency ?? purchaseContract?.currency ?? deal?.currency
      if (!currency) return []
      if (effectiveDealId === DIRECT_UNGROUPED_DEAL_ID) {
        hasDirectUngrouped = true
      }
      return [{ execution: effectiveDealId === execution.dealId ? execution : { ...execution, dealId: effectiveDealId }, currency }]
    })
    // Normalize ungrouped contract costs (dealId IS NULL) onto synthetic DIRECT-M2M deal so they are never silently dropped
    const normalizedOtherCosts = otherCosts.map((item) => {
      if (item.dealId && dealsById.has(item.dealId)) return item
      const hasLinkedContract = Boolean(
        (item.contractId && allContractsById.has(item.contractId)) ||
          (item.contractIds ?? []).some((cid) => allContractsById.has(cid)),
      )
      if (!item.dealId && (hasLinkedContract || item.allocationScope === 'order_allocated')) {
        hasDirectUngrouped = true
        return { ...item, dealId: DIRECT_UNGROUPED_DEAL_ID }
      }
      return item
    })

    const executionDealIdMap = new Map(
      executions
        .filter((row) => Boolean(row.execution.dealId))
        .map((row) => [row.execution.id, row.execution.dealId!]),
    )
    const standaloneContractAmounts = standaloneAmountItems.map((item) => {
      const resolvedDealId =
        (item.dealId && dealsById.has(item.dealId) ? item.dealId : null) ??
        (item.executionId ? executionDealIdMap.get(item.executionId) ?? null : null) ??
        DIRECT_UNGROUPED_DEAL_ID
      if (resolvedDealId === DIRECT_UNGROUPED_DEAL_ID) hasDirectUngrouped = true
      return { item, dealId: resolvedDealId }
    })

    const effectiveDeals = hasDirectUngrouped
      ? [
          ...deals,
          {
            id: DIRECT_UNGROUPED_DEAL_ID,
            code: 'DIRECT-M2M',
            name: '独立采销直连单',
            productId: null,
            productName: null,
            category: '独立采销',
            customerGroupId: null,
            customerGroupName: null,
            businessPortfolioId: null,
            businessPortfolioName: null,
            customerPartyId: null,
            customerName: null,
            ownerAuthUserId: actor.authUserId,
            committedQuantity: null,
            executionStartDate: null,
            executionEndDate: null,
            currency: null,
            status: 'active' as const,
            currentTermsVersion: 0,
            terms: [],
            createdAt: new Date(0).toISOString(),
            updatedAt: new Date(0).toISOString(),
          },
        ]
      : deals
    return {
      deals: effectiveDeals,
      executions,
      freightOrders,
      settlements,
      otherCosts: normalizedOtherCosts,
      contractAmountItems: [
        ...contracts.flatMap(contract => contract.dealId ? (contract.amountItems ?? []).map(item => ({ item, dealId: contract.dealId! })) : []),
        ...standaloneContractAmounts,
      ],
      declarations,
    }
  }

export async function repo_createVerifiedProfitDeclaration(this: PostgresRicherBusinessRepository, dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) {
    if (!hasRicherPermission(actor, 'settlements.manage')) throw new HttpError(403, '只有 Richer 管理员或财务可以核实业务利润')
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
      const visibleParams = !isGlobalReader(actor) ? [dealId, visibleOwnerAuthUserIds(actor)] : [dealId]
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

export async function repo_verifiedProfitReview(this: PostgresRicherBusinessRepository, dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) throw new HttpError(400, 'month 必须是 YYYY-MM')
    const data = await this.contributionSourceData(actor)
    const deal = data.deals.find(row => row.id === dealId)
    if (!deal) throw new HttpError(404, '业务不存在')
    const executions = data.executions.filter(row => row.execution.dealId === dealId && row.execution.executionDate.startsWith(`${filters.month}-`) && row.currency === filters.currency).map(row => row.execution)
    return buildVerifiedProfitReview({ deal, currency: filters.currency, executions }, data, filters.month)
  }

export async function repo_contributionReport(this: PostgresRicherBusinessRepository, actor: RicherActor, filters: ContributionFilters): Promise<ContributionReport> {
    try {
      return buildContributionReport(await this.contributionSourceData(actor), filters, !isGlobalReader(actor) ? 'owner' : 'global')
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, error instanceof Error ? error.message : '经营贡献查询条件无效')
    }
  }



export async function repo_rebuildReporting(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    const summary = await this.reportingSummary(actor)
    await withTransaction(this.pool, async client => {
      const owner = !isGlobalReader(actor) ? actor.authUserId : '__global__'
      await client.query("insert into reporting_projections(id,owner_auth_user_id,projection_type,payload) values($1,$2,'summary',$3::jsonb) on conflict(owner_auth_user_id,projection_type) do update set payload=excluded.payload,rebuilt_at=now()", [randomUUID(), owner, JSON.stringify(summary)])
      await audit(client, actor, 'reporting.rebuilt', 'reporting_projection', owner)
    })
    return summary
  }

export async function repo_listCategories(this: PostgresRicherBusinessRepository) {
    return (await this.pool.query<Category>('select id,name,status from categories order by name')).rows
  }

export async function repo_createCategory(this: PostgresRicherBusinessRepository, value: string, actor: RicherActor) {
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

export async function repo_updateCategory(this: PostgresRicherBusinessRepository, id: string, value: string, status: Category['status'], actor: RicherActor) {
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

export async function repo_deleteCategory(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!(await client.query('select 1 from categories where id=$1 for update', [id])).rowCount) throw new HttpError(404, '品类不存在')
      if ((await client.query('select 1 from products where category_id=$1 union all select 1 from trade_deals where category_id=$1 limit 1', [id])).rowCount) throw new HttpError(409, '品类已有产品或业务引用，不能删除')
      await client.query('delete from categories where id=$1', [id])
      await audit(client, actor, 'category.deleted', 'category', id)
    })
  }

export async function repo_recordAudit(this: PostgresRicherBusinessRepository, action: string, targetType: string, targetId: string, actor: RicherActor) {
    await audit(this.pool, actor, action, targetType, targetId)
  }

export async function repo_listAudit(this: PostgresRicherBusinessRepository) {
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

