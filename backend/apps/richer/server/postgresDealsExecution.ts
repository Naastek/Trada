import { hasRicherPermission } from './permissions.js'
import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import { resolveLocalSourceId } from '@trada/core-db'
import type { CreateLegalContractInput,CreateTradeDealInput,UpdateTradeDealInput } from './businessRepository.js'
import { dealCodePrefix,nextDealCode } from './dealCode.js'
import { DecimalValue } from './decimal.js'
import { TRADE_TERMS, tradeTermToPriceBasis, type BusinessPortfolio, type LegalContract, type RicherActor, type TradeDeal } from './domain.js'
import { HttpError } from './httpError.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { type DealRow } from './postgresDealRows.js'
import { assertFolioReferenceSources,audit,dec,loadDeals,loadExecutions,Queryable,replaceFolioReferences,required,validDate,visibleOwnerAuthUserIds,visibleSql,withTransaction } from './postgresRepositoryHelpers.js'

export async function repo_listDeals(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    return loadDeals(this.pool, actor)
  }

export async function repo_getDeal(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return (await loadDeals(this.pool, actor, id))[0] ?? null
  }

export async function repo_requireActiveParty(this: PostgresRicherBusinessRepository, client: Queryable, partyId: string) {
    const existing = (await client.query<{ id: string; name: string }>("select p.id,p.name from parties p where p.id=$1 and p.status='active' for update of p", [partyId])).rows[0]
    if (existing) {
      await this.assertFolioSourceAvailable(client, 'parties', existing.id)
      return existing
    }
    const hasFolioRecords = await client.query('select 1 from folio.records limit 0').then(() => true, () => false)
    if (hasFolioRecords) {
      const folioRow = (await client.query<{
        id: string
        code: string | null
        fields: Record<string, unknown> | null
        version: number
        availability: string | null
      }>("select id, code, fields, version, availability from folio.records where id = $1 and kind = 'entities' limit 1", [partyId])).rows[0]
      if (folioRow) {
        const fields = (folioRow.fields ?? {}) as Record<string, unknown>
        const purposes = Array.isArray(fields['主体用途']) ? fields['主体用途'].map(String) : []
        const isCounterparty = purposes.length === 0 || purposes.includes('往来主体')
        const isActive = fields['资料状态'] !== '归档' && folioRow.availability !== 'archived'
        if (isCounterparty && isActive) {
          const name = (typeof fields['全名'] === 'string' && fields['全名'].trim())
            || (typeof fields['简称'] === 'string' && fields['简称'].trim())
            || folioRow.code?.trim()
            || folioRow.id
          const taxId = typeof fields['税号'] === 'string' && fields['税号'].trim() ? fields['税号'].trim() : null
          const rawRoles = Array.isArray(fields['往来角色']) ? fields['往来角色'].map(String) : []
          const roleMap: Record<string, 'customer' | 'supplier' | 'carrier'> = { 客户: 'customer', 供应商: 'supplier', 物流商: 'carrier' }
          const mappedRoles = [...new Set(rawRoles.map((item) => roleMap[item]).filter((item): item is 'customer' | 'supplier' | 'carrier' => Boolean(item)))]
          const folioGroupIds = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String).filter(Boolean) : []
          const localGroupId = folioGroupIds[0] ? await resolveLocalSourceId(client, 'customer_groups', folioGroupIds[0]) : null
          const byName = (await client.query<{ id: string; status: string }>('select id, status from parties where name=$1 limit 1 for update', [name])).rows[0]
          const ensuredId = byName?.id ?? folioRow.id
          if (!byName) {
            await client.query(
              'insert into parties(id, name, tax_id, customer_group_id, status) values($1, $2, $3, $4, \'active\') on conflict(id) do update set name=excluded.name, tax_id=coalesce(excluded.tax_id, parties.tax_id), customer_group_id=coalesce(excluded.customer_group_id, parties.customer_group_id), status=\'active\', updated_at=now()',
              [ensuredId, name, taxId, localGroupId],
            )
          } else if (byName.status !== 'active') {
            throw new HttpError(400, '请选择启用的往来主体')
          }
          for (const role of mappedRoles) {
            const hasRole = (await client.query('select 1 from party_roles where party_id=$1 and role=$2 limit 1', [ensuredId, role])).rowCount
            if (!hasRole) {
              await client.query('insert into party_roles(id, party_id, role) values($1, $2, $3)', [randomUUID(), ensuredId, role])
            }
          }
          const hasBindingsTable = await client.query('select 1 from folio_source_bindings limit 0').then(() => true, () => false)
          if (hasBindingsTable) {
            const existingBinding = (await client.query<{ id: string }>(
              `select id from folio_source_bindings where source_table = 'parties' and (folio_record_id = $1 or source_id = $2) limit 1`,
              [folioRow.id, ensuredId],
            )).rows[0]
            const versionsJson = JSON.stringify({ [folioRow.id]: folioRow.version ?? 1 })
            if (existingBinding) {
              await client.query(
                `update folio_source_bindings set source_id = $2, folio_record_id = $3, record_versions = $4::jsonb, status = 'active', updated_at = now() where id = $1`,
                [existingBinding.id, ensuredId, folioRow.id, versionsJson],
              )
            } else {
              await client.query(
                `insert into folio_source_bindings(id, source_table, source_id, folio_record_id, record_versions, status) values($1, 'parties', $2, $3, $4::jsonb, 'active')`,
                [randomUUID(), ensuredId, folioRow.id, versionsJson],
              )
            }
          }
          return { id: ensuredId, name }
        }
      }
    }
    throw new HttpError(400, '请选择启用的往来主体')
  }

export async function repo_requirePartyRole(this: PostgresRicherBusinessRepository, client: Queryable, partyId: string, role: string) {
    const party = (await client.query<{ id: string; name: string }>("select p.id,p.name from parties p join party_roles pr on pr.party_id=p.id where p.id=$1 and p.status='active' and pr.role=$2 for update of p", [partyId, role])).rows[0]
    if (!party) throw new HttpError(400, `所选往来单位不具备 ${role} 角色`)
    await this.assertFolioSourceAvailable(client, 'parties', partyId)
    return party
  }

export async function repo_contractCommercial(this: PostgresRicherBusinessRepository, client: Queryable, input: Partial<CreateLegalContractInput>, direction: 'purchase' | 'sale' | 'other', current?: LegalContract) {
    void direction
    if (input.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
    const ownEntityId = input.ownEntityId ?? current?.ownEntityId ?? null
    if ((!ownEntityId && !current) || (ownEntityId && !(await client.query("select 1 from own_entities where id=$1 and (status='active' or id=$2) for update", [ownEntityId, current?.ownEntityId ?? ''])).rowCount)) throw new HttpError(400, '请选择启用的合同抬头')
    if (ownEntityId) await this.assertFolioSourceAvailable(client, 'own_entities', ownEntityId)
    const rawPartyId = input.partyId ?? current?.partyId ?? ''
    const resolvedParty = await this.requireActiveParty(client, rawPartyId)
    const partyId = resolvedParty.id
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
    const tradeTerm = input.tradeTerm !== undefined ? (input.tradeTerm ?? null) : (current?.tradeTerm ?? null)
    if (tradeTerm && !(TRADE_TERMS as readonly string[]).includes(tradeTerm)) throw new HttpError(400, '贸易术语无效')
    const priceBasis = input.priceBasis ?? (tradeTerm ? tradeTermToPriceBasis(tradeTerm) : current?.priceBasis ?? null)
    if (priceBasis && !['delivered', 'ex_works'].includes(priceBasis)) throw new HttpError(400, '合同价格基准无效')
    const paymentDays = input.paymentDays ?? current?.paymentDays ?? null
    if (paymentDays !== null && (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > 3650)) throw new HttpError(400, '合同账期天数无效')
    const executionStartSource = input.executionStartDate ?? input.effectiveDate ?? current?.executionStartDate ?? current?.effectiveDate
    const executionEndSource = input.executionEndDate ?? input.expiryDate ?? current?.executionEndDate ?? current?.expiryDate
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
      tradeTerm,
      paymentDays,
      executionStartDate,
      executionEndDate,
      directCosts
    }
  }

export async function repo_contractProductIds(this: PostgresRicherBusinessRepository, client: Queryable, inputProductIds: string[] | undefined, deal: TradeDeal | null, current?: LegalContract) {
    const productIds = (inputProductIds ?? current?.productIds ?? (deal?.productId ? [deal.productId] : [])).map(id => id.trim())
    if (!productIds.length) throw new HttpError(400, '请至少选择一个合同产品')
    if (productIds.some(id => !id)) throw new HttpError(400, '合同产品不能为空')
    if (new Set(productIds).size !== productIds.length) throw new HttpError(400, '同一个合同产品不能重复关联')
    if (productIds.length > 50) throw new HttpError(400, '一份合同最多关联 50 个产品')
    const active = (
      current?.productIds?.length
        ? await client.query<{ id: string }>("select id from products where id=any($1::text[]) and (status='active' or id=any($2::text[])) for update", [productIds, current.productIds])
        : await client.query<{ id: string }>("select id from products where id=any($1::text[]) and status='active' for update", [productIds])
    ).rows.map(row => row.id)
    if (active.length !== productIds.length) throw new HttpError(400, '请选择启用的合同产品')
    for (const productId of productIds) await this.assertFolioSourceAvailable(client, 'products', productId)
    return productIds
  }

export async function repo_createDeal(this: PostgresRicherBusinessRepository, input: CreateTradeDealInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const owner = !hasRicherPermission(actor, 'deals.assign_owner') ? actor.authUserId : required(input.ownerAuthUserId ?? actor.authUserId, '负责人')
      let portfolioId: string | null = null
      let customerGroup: { id: string; name: string }
      let portfolioName: string | null = null

      if (input.businessPortfolioId?.trim()) {
        const portfolio = (await client.query<{ id: string; name: string; customer_group_id: string; customer_group_name: string }>("select bp.id,bp.name,bp.customer_group_id,cg.name customer_group_name from business_portfolios bp join customer_groups cg on cg.id=bp.customer_group_id where bp.id=$1 and bp.status='active' and cg.status='active' for update of bp,cg", [input.businessPortfolioId.trim()])).rows[0]
        if (!portfolio) throw new HttpError(400, '请选择启用的业务组')
        if (input.customerGroupId && input.customerGroupId !== portfolio.customer_group_id) throw new HttpError(400, '客户集团必须与业务组归属一致')
        portfolioId = portfolio.id
        portfolioName = portfolio.name
        customerGroup = { id: portfolio.customer_group_id, name: portfolio.customer_group_name }
      } else {
        const groupId = required(input.customerGroupId ?? '', '往来集团', 120)
        const group = (await client.query<{ id: string; name: string }>("select id,name from customer_groups where id=$1 and status='active' for update", [groupId])).rows[0]
        if (!group) throw new HttpError(400, '请选择启用的往来集团')
        customerGroup = group
      }

      await this.assertFolioSourceAvailable(client, 'customer_groups', customerGroup.id)
      if (input.customerPartyId) {
        const legacyCustomer = (await client.query<{ customer_group_id: string | null }>("select p.customer_group_id from parties p join party_roles pr on pr.party_id=p.id and pr.role='customer' where p.id=$1 and p.status='active'", [input.customerPartyId])).rows[0]
        if (!legacyCustomer || legacyCustomer.customer_group_id !== customerGroup.id) throw new HttpError(400, '客户往来单位必须属于业务项目的客户集团')
        await this.assertFolioSourceAvailable(client, 'parties', input.customerPartyId)
      }
      const prefix = dealCodePrefix(new Date(), customerGroup.name)
      await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [`richer:deal-code:${prefix}`])
      const code = nextDealCode(
        prefix,
        (await client.query<{ code: string }>('select code from trade_deals where code like $1', [`${prefix}-%`])).rows.map(row => row.code)
      )

      let productId: string | null = null
      let categoryId: string | null = null
      if (input.productId?.trim()) {
        const product = (await client.query<{ id: string; category_id: string }>("select p.id,p.category_id from products p join categories c on c.id=p.category_id where p.id=$1 and p.status='active' and c.status='active' for update of p,c", [input.productId.trim()])).rows[0]
        if (!product) throw new HttpError(400, '请选择归入启用品类的启用品名')
        await this.assertFolioSourceAvailable(client, 'products', product.id)
        productId = product.id
        categoryId = product.category_id
      }
      const projectName = input.name?.trim() || (portfolioName ? `${customerGroup.name} · ${portfolioName}` : null)
      if (!productId && !projectName) throw new HttpError(400, '请填写合同归组名称')
      const tradeType = input.tradeType?.trim() ? input.tradeType.trim().slice(0, 60) : null
      const contractIds = input.contractIds !== undefined ? [...new Set(input.contractIds.map(item => item.trim()).filter(Boolean))] : undefined
      if (contractIds !== undefined && contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')

      const id = randomUUID()
      try {
        await client.query('insert into trade_deals(id,code,name,trade_type,category_id,product_id,customer_group_id,business_portfolio_id,customer_party_id,owner_auth_user_id,committed_quantity,execution_start_date,execution_end_date,currency,current_terms_version) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null,null,null,0)', [id, code, projectName, tradeType, categoryId, productId, customerGroup.id, portfolioId, input.customerPartyId ?? null, owner])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '业务编号已存在')
        throw error
      }
      if (contractIds?.length) {
        const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
        const contractParams = !isGlobalReader(actor) ? [contractIds, visibleOwnerAuthUserIds(actor)] : [contractIds]
        const foundContracts = (await client.query<{ id: string; deal_id: string | null; status: LegalContract['status'] }>(
          `select lc.id,lc.deal_id,lc.status from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=any($1::text[])${ownerWhere} for update of lc`,
          contractParams,
        )).rows
        if (foundContracts.length !== contractIds.length) throw new HttpError(404, '部分所选合同不存在或无权访问')
        const movingIds = foundContracts.filter(row => row.deal_id && row.deal_id !== id).map(row => row.id)
        if (movingIds.length) {
          const locked = await client.query(
            `select 1 from contract_links where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
             union all select 1 from executions where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
             union all select 1 from settlement_periods where legal_contract_id=any($1::text[])
             limit 1`,
            [movingIds],
          )
          if (locked.rowCount) throw new HttpError(409, '部分所选合同已在原归组中存在背靠背关系、订单或对账记录，暂不能直接移入新归组')
        }
        await client.query('update legal_contracts set deal_id=$1,updated_at=now() where id=any($2::text[])', [id, contractIds])
        await client.query('update other_cost_items set deal_id=$1,updated_at=now() where contract_id=any($2::text[])', [id, contractIds])
      }
      assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'products', sourceRecordId: productId }, { sourceTable: 'customer_groups', sourceRecordId: customerGroup.id }, { sourceTable: 'parties', sourceRecordId: input.customerPartyId ?? null }])
      await replaceFolioReferences(client, 'trade_deal', id, input.folioReferences)
      await audit(client, actor, 'trade_deal.created', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }

export async function repo_updateDeal(this: PostgresRicherBusinessRepository, id: string, input: UpdateTradeDealInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const deal = (await client.query<DealRow>(`select td.*,c.name category,p.name product_name,cg.name customer_group_name,bp.name business_portfolio_name,customer.name customer_name from trade_deals td left join categories c on c.id=td.category_id left join products p on p.id=td.product_id left join customer_groups cg on cg.id=td.customer_group_id left join business_portfolios bp on bp.id=td.business_portfolio_id left join parties customer on customer.id=td.customer_party_id where td.id=$1${visibleSql(actor)} for update of td`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以编辑')
      let customerGroupId = deal.customer_group_id
      let customerPartyId = deal.customer_party_id
      let businessPortfolioId = deal.business_portfolio_id
      const nextName = input.name !== undefined ? required(input.name, '合同归组名称', 200) : (deal.name ?? null)
      const nextTradeType = input.tradeType !== undefined ? (input.tradeType?.trim() ? input.tradeType.trim().slice(0, 60) : null) : (deal.trade_type ?? null)
      if (input.businessPortfolioId !== undefined) {
        const portfolio = (await client.query<{ id: string; customer_group_id: string; status: BusinessPortfolio['status'] }>('select id,customer_group_id,status from business_portfolios where id=$1 for update', [required(input.businessPortfolioId, '业务组', 120)])).rows[0]
        if (!portfolio) throw new HttpError(400, '业务组不存在')
        const moving = portfolio.id !== deal.business_portfolio_id
        if (moving && portfolio.status !== 'active') throw new HttpError(409, '归档业务组不能接收业务')
        if (customerGroupId && portfolio.customer_group_id !== customerGroupId) throw new HttpError(409, '业务只能移动到同一客户集团的业务组')
        if (!customerGroupId) {
          if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '只有管理员或财务可以为历史业务补绑客户集团')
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
      if (input.customerGroupId !== undefined && input.customerGroupId !== customerGroupId) {
        if (!customerGroupId) {
          if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '只有管理员或财务可以为历史业务补绑客户集团')
          if (!(await client.query("select 1 from customer_groups where id=$1 and status='active' for update", [input.customerGroupId])).rowCount) throw new HttpError(400, '请选择启用的客户集团')
          customerGroupId = input.customerGroupId
        } else {
          throw new HttpError(400, '客户集团必须与业务项目归属一致')
        }
      }
      if (input.customerPartyId !== undefined) {
        customerPartyId = input.customerPartyId
        const legacyCustomer = (await client.query<{ customer_group_id: string | null }>("select p.customer_group_id from parties p join party_roles pr on pr.party_id=p.id and pr.role='customer' where p.id=$1 and p.status='active'", [input.customerPartyId])).rows[0]
        if (!legacyCustomer || legacyCustomer.customer_group_id !== customerGroupId) throw new HttpError(400, '客户往来单位必须属于业务项目的客户集团')
        await this.assertFolioSourceAvailable(client, 'parties', input.customerPartyId)
      }
      if (input.ownerAuthUserId !== undefined && !hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '业务员不能更换业务负责人')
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
      await client.query('update trade_deals set name=$2,trade_type=$3,customer_group_id=$4,business_portfolio_id=$5,customer_party_id=$6,product_id=$7,category_id=$8,owner_auth_user_id=$9,updated_at=now() where id=$1', [id, nextName, nextTradeType, customerGroupId, businessPortfolioId, customerPartyId, productId, categoryId, input.ownerAuthUserId === undefined ? deal.owner_auth_user_id : required(input.ownerAuthUserId, '负责人')])
      if (input.contractIds !== undefined) {
        const nextContractIds = [...new Set(input.contractIds.map(item => item.trim()).filter(Boolean))]
        if (nextContractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
        const currentIds = (await client.query<{ id: string }>('select id from legal_contracts where deal_id=$1 for update', [id])).rows.map(row => row.id)
        const currentSet = new Set(currentIds)
        const nextSet = new Set(nextContractIds)
        const removedIds = currentIds.filter(cid => !nextSet.has(cid))
        const addedIds = nextContractIds.filter(cid => !currentSet.has(cid))
        if (removedIds.length) {
          const lockedRemoved = await client.query(
            `select 1 from contract_links where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
             union all select 1 from executions where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
             union all select 1 from settlement_periods where legal_contract_id=any($1::text[])
             limit 1`,
            [removedIds],
          )
          if (lockedRemoved.rowCount) throw new HttpError(409, '部分待移出合同已存在背靠背关系、订单或对账记录，不能移出当前归组')
          await client.query('update legal_contracts set deal_id=null,updated_at=now() where id=any($1::text[])', [removedIds])
          await client.query('update other_cost_items set deal_id=null,updated_at=now() where contract_id=any($1::text[])', [removedIds])
        }
        if (addedIds.length) {
          const ownerWhere = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
          const contractParams = !isGlobalReader(actor) ? [addedIds, visibleOwnerAuthUserIds(actor)] : [addedIds]
          const foundAdded = (await client.query<{ id: string; deal_id: string | null }>(
            `select lc.id,lc.deal_id from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=any($1::text[])${ownerWhere} for update of lc`,
            contractParams,
          )).rows
          if (foundAdded.length !== addedIds.length) throw new HttpError(404, '部分所选合同不存在或无权访问')
          const movingFromOther = foundAdded.filter(row => row.deal_id && row.deal_id !== id).map(row => row.id)
          if (movingFromOther.length) {
            const lockedMoving = await client.query(
              `select 1 from contract_links where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
               union all select 1 from executions where purchase_contract_id=any($1::text[]) or sale_contract_id=any($1::text[])
               union all select 1 from settlement_periods where legal_contract_id=any($1::text[])
               limit 1`,
              [movingFromOther],
            )
            if (lockedMoving.rowCount) throw new HttpError(409, '部分所选合同在原归组中已存在背靠背关系、订单或对账记录，暂不能移入当前归组')
          }
          await client.query('update legal_contracts set deal_id=$1,updated_at=now() where id=any($2::text[])', [id, addedIds])
          await client.query('update other_cost_items set deal_id=$1,updated_at=now() where contract_id=any($2::text[])', [id, addedIds])
        }
      }
      assertFolioReferenceSources(input.folioReferences, [{ sourceTable: 'products', sourceRecordId: productId }, { sourceTable: 'customer_groups', sourceRecordId: customerGroupId }, { sourceTable: 'parties', sourceRecordId: customerPartyId }])
      const folioTransition = await replaceFolioReferences(client, 'trade_deal', id, input.folioReferences)
      if (folioTransition.changed && folioTransition.previous.length) await audit(client, actor, 'folio_reference.reselected', 'trade_deal', id)
      await audit(client, actor, 'trade_deal.updated', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }

export async function repo_deleteDeal(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    await withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const deal = (await client.query<{ status: TradeDeal['status'] }>(`select status from trade_deals td where id=$1${visibleSql(actor)} for update`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的空业务可以删除')
      const evidence = await client.query(
        `select 1 from deal_terms_versions where deal_id=$1
         union all select 1 from legal_contracts where deal_id=$1
         union all select 1 from executions where deal_id=$1
         union all select 1 from settlement_periods where deal_id=$1
         union all select 1 from other_cost_items where deal_id=$1
         union all select 1 from verified_profit_declarations where deal_id=$1
         union all select 1 from document_links where linked_type='trade_deal' and linked_id=$1
         limit 1`,
        [id]
      )
      if (evidence.rowCount) throw new HttpError(409, '业务已有合同、订单、费用、对账、核实利润或文件，不能删除')
      await audit(client, actor, 'trade_deal.deleted', 'trade_deal', id)
      await client.query('delete from trade_deals where id=$1', [id])
    })
  }

export async function repo_archiveDeal(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [id, visibleOwnerAuthUserIds(actor)] : [id]
      const deal = (await client.query<{ status: TradeDeal['status'] }>(`select status from trade_deals td where id=$1${visibleSql(actor)} for update`, params)).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      if (deal.status !== 'active') throw new HttpError(409, '只有进行中的业务可以归档')
      await client.query("update trade_deals set status='closed',updated_at=now() where id=$1", [id])
      await audit(client, actor, 'trade_deal.archived', 'trade_deal', id)
      return (await loadDeals(client, actor, id))[0]!
    })
  }

export async function repo_listExecutions(this: PostgresRicherBusinessRepository, actor: RicherActor, dealId?: string) {
    return loadExecutions(this.pool, actor, dealId)
  }



