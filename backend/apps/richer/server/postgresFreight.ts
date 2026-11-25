import { randomUUID } from 'node:crypto'
import { type PoolClient,type QueryResultRow } from 'pg'
import type { CreateFreightInput } from './businessRepository.js'
import { allocateMoneyByWeights,DecimalValue,sumDecimals } from './decimal.js'
import type { Currency,FreightOrder,RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { nowIso } from './postgresDealRows.js'
import { audit,businessProfitSnapshot,dec,effectiveContractUnitPrice,folioReferencesByOwner,idempotencyReplay,insertSnapshot,loadContracts,loadDeals,loadExecutions,Queryable,recordIdempotency,replaceFolioReferences,requestFingerprint,required,visibleOwnerAuthUserIds,withTransaction } from './postgresRepositoryHelpers.js'

export async function repo_listFreight(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    const params = actor.role === 'sales' ? [visibleOwnerAuthUserIds(actor)] : []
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
      >(`select distinct fo.* from freight_orders fo join freight_allocations fa on fa.freight_order_id=fo.id join executions e on e.id=fa.execution_id join trade_deals td on td.id=e.deal_id where true${actor.role === 'sales' ? ' and td.owner_auth_user_id=any($1::text[])' : ''} order by fo.created_at desc`, params)
    ).rows
    if (!rows.length) return []
    const folioReferences = await folioReferencesByOwner(this.pool, 'freight_order', rows.map(row => row.id))
    const allocationParams: unknown[] = [rows.map(row => row.id)]
    const allocationScope = actor.role === 'sales' ? (allocationParams.push(visibleOwnerAuthUserIds(actor)), ' and td.owner_auth_user_id=any($2::text[])') : ''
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

export async function repo_createFreight(this: PostgresRicherBusinessRepository, input: CreateFreightInput, actor: RicherActor) {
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
        params.push(visibleOwnerAuthUserIds(actor))
        scope = ' and td.owner_auth_user_id=any($2::text[])'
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

export async function repo_loadFreight(this: PostgresRicherBusinessRepository, queryable: Queryable, actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let where = 'where true'
    if (id) {
      params.push(id)
      where += ` and fo.id=$${params.length}`
    }
    if (actor.role === 'sales') {
      params.push(visibleOwnerAuthUserIds(actor))
      where += ` and td.owner_auth_user_id=any($${params.length}::text[])`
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
    const scope = actor.role === 'sales' ? (allocationParams.push(visibleOwnerAuthUserIds(actor)), ' and td.owner_auth_user_id=any($2::text[])') : ''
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

export async function repo_refreshSnapshot(this: PostgresRicherBusinessRepository, client: PoolClient, executionId: string, actor: RicherActor, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) {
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

