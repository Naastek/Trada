import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import { type PoolClient, type QueryResultRow } from 'pg'
import { computeSameCurrencyOrderCostsForExecution, isExecutionMonthLocked } from '@trada/core-db/richer-finance'
import { formatFenToMoney } from '@trada/core-db/pacta-fulfillment'
import { toDateOnly } from '@trada/core-db/folio-read'
import type { AllocateVehicleFreightInput, CreateFreightInput } from './businessRepositoryTypes.js'
import { allocateMoneyByWeights, DecimalValue, sumDecimals } from './decimal.js'
import type { Currency, FreightAllocationBasis, FreightOrder, RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import { hasPactaTables, syncPactaFulfillmentsWithClient } from './pactaFulfillment.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { nowIso } from './postgresDealRows.js'
import {
  audit,
  businessProfitSnapshot,
  dec,
  effectiveContractUnitPrice,
  folioReferencesByOwner,
  idempotencyReplay,
  insertSnapshot,
  loadContracts,
  loadDeals,
  loadExecutions,
  Queryable,
  recordIdempotency,
  replaceFolioReferences,
  requestFingerprint,
  required,
  validDate,
  visibleOwnerAuthUserIds,
  withTransaction,
} from './postgresRepositoryHelpers.js'

const ZERO = DecimalValue.fromUnits(0n)

type FreightOrderRow = QueryResultRow & {
  id: string
  carrier_party_id: string
  reference: string
  amount: string
  currency?: Currency | null
  expected_payment_date?: Date | string | null
  allocation_basis?: FreightAllocationBasis | null
  pacta_vehicle_group_id?: string | null
  pacta_vehicle_group_code?: string | null
  gross_vehicle_amount?: string | null
  external_shared_tonnage?: string | null
  external_shared_amount?: string | null
  external_tonnage_note?: string | null
  borne_by: FreightOrder['borneBy']
  status: 'allocated'
  created_at: Date
}

type FreightAllocationRow = QueryResultRow & {
  id: string
  freight_order_id: string
  execution_id: string
  amount: string
  basis?: FreightAllocationBasis | null
  weight_value?: string | null
}

function mapFreightOrder(
  row: FreightOrderRow,
  visibleAllocations: FreightAllocationRow[],
  actor: RicherActor,
  folioReferences: Map<string, FreightOrder['folioReferences']>,
): FreightOrder {
  const fmtDec = (value: string | number | null | undefined, scale: number) =>
    value == null ? null : DecimalValue.parse(String(value)).toString(scale)
  return {
    id: row.id,
    carrierPartyId: row.carrier_party_id,
    reference: row.reference,
    amount:
      !isGlobalReader(actor)
        ? sumDecimals(visibleAllocations.map((allocation) => DecimalValue.parse(String(allocation.amount)))).toString(2)
        : fmtDec(row.amount, 2)!,
    currency: (row.currency as Currency | null | undefined) ?? 'CNY',
    expectedPaymentDate: toDateOnly(row.expected_payment_date),
    allocationBasis: (row.allocation_basis as FreightAllocationBasis | null | undefined) ?? 'quantity',
    pactaVehicleGroupId: row.pacta_vehicle_group_id ?? null,
    pactaVehicleGroupCode: row.pacta_vehicle_group_code ?? null,
    grossVehicleAmount: fmtDec(row.gross_vehicle_amount, 2),
    externalSharedTonnage: fmtDec(row.external_shared_tonnage, 4),
    externalSharedAmount: fmtDec(row.external_shared_amount, 2),
    externalTonnageNote: row.external_tonnage_note ?? null,
    borneBy: row.borne_by,
    status: row.status,
    createdAt: nowIso(row.created_at),
    ...(folioReferences.get(row.id)?.length ? { folioReferences: folioReferences.get(row.id) } : {}),
    allocations: visibleAllocations.map((allocation) => ({
      id: allocation.id,
      executionId: allocation.execution_id,
      amount: fmtDec(allocation.amount, 2)!,
      basis: (allocation.basis as FreightAllocationBasis | null | undefined) ?? 'quantity',
      weightValue: fmtDec(allocation.weight_value, 4),
    })),
  }
}

const SALES_EXECUTION_OWNER_EXPR =
  'coalesce(td.owner_auth_user_id, plc.owner_auth_user_id, slc.owner_auth_user_id, e.created_by_auth_user_id)'

export async function repo_listFreight(this: PostgresRicherBusinessRepository, actor: RicherActor) {
  return this.loadFreight(this.pool, actor)
}

export async function repo_createFreight(this: PostgresRicherBusinessRepository, input: CreateFreightInput, actor: RicherActor) {
  return withTransaction(this.pool, async (client) => {
    if (!Array.isArray(input.executionIds)) throw new HttpError(400, 'executionIds 必须是数组')
    const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
    const ids = [...new Set(input.executionIds)].sort()
    if (!ids.length) throw new HttpError(400, '至少选择一条执行记录')
    const borneBy = input.borneBy ?? 'company'
    if (!['company', 'supplier', 'customer'].includes(borneBy)) throw new HttpError(400, 'borneBy 无效')
    const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计付款日期') : null
    const requestedCurrency = input.currency
    if (requestedCurrency && !['CNY', 'USD', 'HKD', 'EUR'].includes(requestedCurrency)) {
      throw new HttpError(400, '运费币种无效')
    }
    const fingerprint = requestFingerprint({
      carrierPartyId: input.carrierPartyId,
      reference: input.reference.trim(),
      amount: input.amount,
      currency: requestedCurrency ?? null,
      expectedPaymentDate,
      borneBy,
      executionIds: ids,
    })
    const total = dec(input.amount, '运费金额', true, 2)
    const params: unknown[] = [ids]
    let scope = ''
    if (!isGlobalReader(actor)) {
      params.push(visibleOwnerAuthUserIds(actor))
      scope = ` and ${SALES_EXECUTION_OWNER_EXPR}=any($2::text[])`
    }
    const candidates = (
      await client.query<
        QueryResultRow & {
          id: string
          deal_id: string | null
          quantity: string
          owner_auth_user_id: string
          currency: Currency
        }
      >(
        `select e.id, e.deal_id, e.quantity, ${SALES_EXECUTION_OWNER_EXPR} as owner_auth_user_id,
                coalesce(sc.currency, pc.currency, td.currency, 'CNY') as currency
         from executions e
         left join trade_deals td on td.id=e.deal_id
         left join legal_contracts plc on plc.id=e.purchase_contract_id
         left join legal_contracts slc on slc.id=e.sale_contract_id
         left join legal_contracts sc on sc.id=e.sale_contract_id
         left join legal_contracts pc on pc.id=e.purchase_contract_id
         where e.id=any($1::text[])${scope} order by e.id`,
        params,
      )
    ).rows
    if (candidates.length !== ids.length) throw new HttpError(404, '执行记录不存在')
    if (new Set(candidates.map((row) => row.owner_auth_user_id)).size !== 1) {
      throw new HttpError(400, '一张运费单不能跨业务负责人分摊')
    }
    const candidateCurrencies = new Set(candidates.map((row) => row.currency))
    if (candidateCurrencies.size !== 1) throw new HttpError(400, '一张运费单不能跨币种分摊')
    const currency: Currency = requestedCurrency ?? [...candidateCurrencies][0] ?? 'CNY'

    const dealIds = [...new Set(candidates.map((row) => row.deal_id).filter((id): id is string => Boolean(id)))].sort()
    if (dealIds.length) {
      await client.query('select id from trade_deals where id=any($1::text[]) order by id for update', [dealIds])
    }
    const replayId = await idempotencyReplay(client, 'freight', key, actor, fingerprint)
    if (replayId) {
      return (
        (await this.loadFreight(client, actor, replayId))[0] ??
        (() => {
          throw new HttpError(409, '幂等请求资源已不可见')
        })()
      )
    }
    await this.requirePartyRole(client, input.carrierPartyId, 'carrier')
    const executionRows = (
      await client.query<QueryResultRow & { id: string; deal_id: string | null; quantity: string }>(
        `select e.id,e.deal_id,e.quantity from executions e
         left join trade_deals td on td.id=e.deal_id
         left join legal_contracts plc on plc.id=e.purchase_contract_id
         left join legal_contracts slc on slc.id=e.sale_contract_id
         where e.id=any($1::text[])${scope} order by e.id for update of e`,
        params,
      )
    ).rows
    if (executionRows.length !== ids.length) throw new HttpError(404, '执行记录不存在')
    if (
      (
        await client.query(
          `select 1 from settlement_periods sp
           join executions e on (
             (e.deal_id is not null and e.deal_id=sp.deal_id)
             or e.purchase_contract_id=sp.legal_contract_id
             or e.sale_contract_id=sp.legal_contract_id
           ) and e.execution_date between sp.period_start and sp.period_end
           where e.id=any($1::text[]) and sp.current_revision>0 limit 1`,
          [ids],
        )
      ).rowCount
    ) {
      throw new HttpError(409, '已确认过的结算期间禁止新增运费分摊')
    }
    const shares = allocateMoneyByWeights(
      total,
      executionRows.map((row) => ({
        key: row.id,
        weight: DecimalValue.parse(String(row.quantity)),
      })),
    )
    const orderId = randomUUID()
    try {
      await client.query(
        `insert into freight_orders(
           id,carrier_party_id,reference,amount,currency,expected_payment_date,allocation_basis,borne_by,idempotency_key
         ) values($1,$2,$3,$4,$5,$6,'quantity',$7,$8)`,
        [orderId, input.carrierPartyId, required(input.reference, '运费单号', 120), total.toString(2), currency, expectedPaymentDate, borneBy, key],
      )
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
      throw error
    }
    await replaceFolioReferences(client, 'freight_order', orderId, input.folioReferences)
    for (const row of executionRows) {
      await client.query(
        `insert into freight_allocations(id,freight_order_id,execution_id,amount,basis,weight_value)
         values($1,$2,$3,$4,'quantity',$5)`,
        [randomUUID(), orderId, row.id, shares.get(row.id), DecimalValue.parse(String(row.quantity)).toString(4)],
      )
    }
    if (borneBy === 'company') {
      for (const row of executionRows) await this.refreshSnapshot(client, row.id, actor)
    }
    await recordIdempotency(client, 'freight', key, actor, fingerprint, orderId)
    await audit(client, actor, 'freight.allocated', 'freight_order', orderId)
    return (await this.loadFreight(client, actor, orderId))[0]!
  })
}

export async function repo_allocateVehicleGroupFreight(
  this: PostgresRicherBusinessRepository,
  input: AllocateVehicleFreightInput,
  actor: RicherActor,
): Promise<FreightOrder> {
  const hasPacta = await hasPactaTables(this.pool)
  return withTransaction(this.pool, async (client) => {
    const vehicleGroupId = required(input.vehicleGroupId, '车辆分组', 120)
    const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
    const reference = required(input.reference, '运费单号', 120)
    const borneBy = input.borneBy ?? 'company'
    if (!['company', 'supplier', 'customer'].includes(borneBy)) throw new HttpError(400, 'borneBy 无效')
    const allocationBasis: FreightAllocationBasis = input.allocationBasis ?? 'received_tonnage'
    if (!['quantity', 'received_tonnage', 'dispatched_tonnage'].includes(allocationBasis)) {
      throw new HttpError(400, '运费分摊口径无效')
    }
    const grossTotal = dec(input.grossVehicleAmount, '整车运费金额', true, 2)
    const expectedPaymentDate = input.expectedPaymentDate ? validDate(input.expectedPaymentDate, '预计付款日期') : null
    if (input.currency && !['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) {
      throw new HttpError(400, '运费币种无效')
    }

    const fingerprint = requestFingerprint({
      vehicleGroupId,
      carrierPartyId: input.carrierPartyId,
      reference,
      grossVehicleAmount: grossTotal.toString(2),
      currency: input.currency ?? null,
      borneBy,
      allocationBasis,
      expectedPaymentDate,
      includeExternalSharedTonnage: input.includeExternalSharedTonnage !== false,
      externalSharedTonnageOverride: input.externalSharedTonnageOverride ?? null,
      externalTonnageNote: input.externalTonnageNote?.trim() ?? null,
      recalculateExisting: input.recalculateExisting === true,
    })

    const replayId = await idempotencyReplay(client, `vehicle-freight:${vehicleGroupId}`, key, actor, fingerprint)
    if (replayId) {
      const replayed = (await this.loadFreight(client, actor, replayId))[0]
      if (replayed) return replayed
      throw new HttpError(409, '幂等请求资源已不可见')
    }

    await this.requirePartyRole(client, input.carrierPartyId, 'carrier')

    // Ensure all priced & picked-up Pacta lines on this vehicle group are synced into Richer executions first.
    if (hasPacta) {
      await syncPactaFulfillmentsWithClient(client, actor, { vehicleGroupId }, { assumePactaExists: true })
    }

    const vgRow = hasPacta
      ? (
          await client.query<
            QueryResultRow & {
              id: string
              code: string
              external_shared_tonnage: string | number | null
              external_tonnage_note: string | null
            }
          >(
            'select id, code, external_shared_tonnage, external_tonnage_note from pacta.vehicle_groups where id = $1',
            [vehicleGroupId],
          )
        ).rows[0] ?? null
      : null

    const allVehicleExecutions = (
      await client.query<
        QueryResultRow & {
          id: string
          deal_id: string | null
          quantity: string
          ordered_quantity: string | null
          pickup_quantity: string | null
          received_quantity: string | null
          unit_weight_kg: string | null
          pacta_vehicle_group_code: string | null
          owner_auth_user_id: string
          currency: Currency
        }
      >(
        `select e.id, e.deal_id, e.quantity, e.ordered_quantity, e.pickup_quantity, e.received_quantity,
                e.unit_weight_kg, e.pacta_vehicle_group_code,
                ${SALES_EXECUTION_OWNER_EXPR} as owner_auth_user_id,
                coalesce(sc.currency, pc.currency, td.currency, 'CNY') as currency
         from executions e
         left join trade_deals td on td.id=e.deal_id
         left join legal_contracts plc on plc.id=e.purchase_contract_id
         left join legal_contracts slc on slc.id=e.sale_contract_id
         left join legal_contracts sc on sc.id=e.sale_contract_id
         left join legal_contracts pc on pc.id=e.purchase_contract_id
         where e.pacta_vehicle_group_id = $1
         order by e.id for update of e`,
        [vehicleGroupId],
      )
    ).rows

    if (!allVehicleExecutions.length) {
      throw new HttpError(409, '该车辆分组下暂无已入账计价的执行记录（请先补齐合同报价并同步履约）')
    }

    if (!isGlobalReader(actor)) {
      const visibleSet = new Set(visibleOwnerAuthUserIds(actor))
      if (allVehicleExecutions.some((row) => !visibleSet.has(row.owner_auth_user_id))) {
        throw new HttpError(403, '该车辆包含其他业务负责人的拼车货品，请由财务或管理员统一分摊整车运费')
      }
    }

    const currencies = new Set(allVehicleExecutions.map((row) => row.currency))
    if (!input.currency && currencies.size > 1) {
      throw new HttpError(400, '该车辆包含多币种合同，请明确指定运费结算币种')
    }
    const currency: Currency = input.currency ?? [...currencies][0] ?? 'CNY'
    const executionIds = allVehicleExecutions.map((r) => r.id)

    if (
      (
        await client.query(
          `select 1 from settlement_lines sl
           join settlement_revisions sr on sr.id=sl.revision_id
           join settlement_periods sp on sp.id=sr.period_id
           where sl.execution_id=any($1::text[]) and sp.status='confirmed' limit 1`,
          [executionIds],
        )
      ).rowCount
    ) {
      throw new HttpError(409, '该车辆关联的执行记录已确认结算，禁止新增或重算整车运费')
    }

    const computeDispatchedWeight = (row: (typeof allVehicleExecutions)[number]): DecimalValue => {
      const unitWeightKg = row.unit_weight_kg != null ? DecimalValue.parse(String(row.unit_weight_kg)) : null
      const pickupQty = DecimalValue.parse(String(row.pickup_quantity ?? row.ordered_quantity ?? row.quantity))
      if (unitWeightKg && unitWeightKg.isGreaterThan(ZERO)) {
        return pickupQty.multiply(unitWeightKg).divide(DecimalValue.parse('1000'))
      }
      return pickupQty
    }

    const computeReceivedWeight = (row: (typeof allVehicleExecutions)[number]): DecimalValue => {
      const unitWeightKg = row.unit_weight_kg != null ? DecimalValue.parse(String(row.unit_weight_kg)) : null
      const receivedQty = row.received_quantity != null ? DecimalValue.parse(String(row.received_quantity)) : null
      const pickupQty = DecimalValue.parse(String(row.pickup_quantity ?? row.ordered_quantity ?? row.quantity))
      const baseBox = receivedQty !== null ? receivedQty : pickupQty
      if (allocationBasis === 'received_tonnage' && unitWeightKg && unitWeightKg.isGreaterThan(ZERO)) {
        return baseBox.multiply(unitWeightKg).divide(DecimalValue.parse('1000'))
      }
      return baseBox
    }

    const dispatchedWeights = allVehicleExecutions.map((row) => ({
      key: row.id,
      weight: computeDispatchedWeight(row),
    }))
    const receivedWeights = allVehicleExecutions.map((row) => ({
      key: row.id,
      weight: computeReceivedWeight(row),
    }))
    const totalReceivedWeight = sumDecimals(receivedWeights.map((w) => w.weight))

    // If received_tonnage/quantity is selected and at least one order on the truck was received (> 0),
    // rejected lines (received = 0) get 0 weight and 0 freight; if the whole truck was rejected (sum = 0),
    // fall back to dispatched tonnage so empty-run freight is cleanly attributed without error.
    const weightedItems =
      allocationBasis === 'dispatched_tonnage' || !totalReceivedWeight.isGreaterThan(ZERO)
        ? dispatchedWeights
        : receivedWeights

    const positiveWeightedItems = weightedItems.filter((item) => item.weight.isGreaterThan(ZERO))
    if (positiveWeightedItems.length === 0) {
      throw new HttpError(400, '车辆执行记录的分摊权重必须大于 0')
    }

    const includeExternal = input.includeExternalSharedTonnage !== false
    let externalSharedTonnage = ZERO
    if (includeExternal) {
      if (input.externalSharedTonnageOverride !== undefined && input.externalSharedTonnageOverride !== null && input.externalSharedTonnageOverride !== '') {
        externalSharedTonnage = dec(input.externalSharedTonnageOverride, '表外拼车共摊吨数', false, 4)
      } else if (vgRow?.external_shared_tonnage != null && Number(vgRow.external_shared_tonnage) > 0) {
        externalSharedTonnage = DecimalValue.parse(Number(vgRow.external_shared_tonnage).toFixed(4))
      }
    }
    const externalTonnageNote =
      input.externalTonnageNote !== undefined
        ? (input.externalTonnageNote?.trim() || null)
        : (vgRow?.external_tonnage_note ?? null)

    const allocationBuckets = externalSharedTonnage.isGreaterThan(ZERO)
      ? [...positiveWeightedItems, { key: '__external__', weight: externalSharedTonnage }]
      : positiveWeightedItems

    const shares = allocateMoneyByWeights(grossTotal, allocationBuckets)
    const externalSharedAmount = externalSharedTonnage.isGreaterThan(ZERO)
      ? DecimalValue.parse(shares.get('__external__') ?? '0.00')
      : ZERO
    const businessAllocatedAmount = grossTotal.subtract(externalSharedAmount)
    const vehicleGroupCode = vgRow?.code ?? allVehicleExecutions[0]?.pacta_vehicle_group_code ?? vehicleGroupId

    const existingOrder = (
      await client.query<{ id: string }>(
        'select id from freight_orders where pacta_vehicle_group_id = $1 order by created_at desc limit 1 for update',
        [vehicleGroupId],
      )
    ).rows[0]

    let orderId: string
    const affectedExecutionIds = new Set<string>(executionIds)

    if (existingOrder) {
      if (!input.recalculateExisting) {
        throw new HttpError(409, `车辆分组 ${vehicleGroupCode} 已登记整车运费；如需按最新实收重算，请开启重算选项`)
      }
      orderId = existingOrder.id
      const prevAllocs = (
        await client.query<{ execution_id: string }>(
          'select execution_id from freight_allocations where freight_order_id = $1',
          [orderId],
        )
      ).rows
      for (const prev of prevAllocs) affectedExecutionIds.add(prev.execution_id)

      await client.query(
        `update freight_orders set
          carrier_party_id = $2,
          reference = $3,
          amount = $4,
          currency = $5,
          expected_payment_date = $6,
          allocation_basis = $7,
          pacta_vehicle_group_code = $8,
          gross_vehicle_amount = $9,
          external_shared_tonnage = $10,
          external_shared_amount = $11,
          external_tonnage_note = $12,
          borne_by = $13
         where id = $1`,
        [
          orderId,
          input.carrierPartyId,
          reference,
          businessAllocatedAmount.toString(2),
          currency,
          expectedPaymentDate,
          allocationBasis,
          vehicleGroupCode,
          grossTotal.toString(2),
          externalSharedTonnage.isGreaterThan(ZERO) ? externalSharedTonnage.toString(4) : null,
          externalSharedTonnage.isGreaterThan(ZERO) ? externalSharedAmount.toString(2) : null,
          externalTonnageNote,
          borneBy,
        ],
      )
      await client.query('delete from freight_allocations where freight_order_id = $1', [orderId])
    } else {
      orderId = randomUUID()
      try {
        await client.query(
          `insert into freight_orders(
             id, carrier_party_id, reference, amount, currency, expected_payment_date, allocation_basis,
             pacta_vehicle_group_id, pacta_vehicle_group_code, gross_vehicle_amount,
             external_shared_tonnage, external_shared_amount, external_tonnage_note,
             borne_by, idempotency_key
           ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            orderId,
            input.carrierPartyId,
            reference,
            businessAllocatedAmount.toString(2),
            currency,
            expectedPaymentDate,
            allocationBasis,
            vehicleGroupId,
            vehicleGroupCode,
            grossTotal.toString(2),
            externalSharedTonnage.isGreaterThan(ZERO) ? externalSharedTonnage.toString(4) : null,
            externalSharedTonnage.isGreaterThan(ZERO) ? externalSharedAmount.toString(2) : null,
            externalTonnageNote,
            borneBy,
            key,
          ],
        )
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
        throw error
      }
    }

    await replaceFolioReferences(client, 'freight_order', orderId, input.folioReferences)
    for (const item of weightedItems) {
      await client.query(
        `insert into freight_allocations(id, freight_order_id, execution_id, amount, basis, weight_value)
         values($1,$2,$3,$4,$5,$6)`,
        [randomUUID(), orderId, item.key, shares.get(item.key) ?? '0.00', allocationBasis, item.weight.toString(4)],
      )
    }

    // Always refresh snapshots for affected executions (even if switched between company/customer borne_by).
    for (const execId of affectedExecutionIds) {
      await this.refreshSnapshot(client, execId, actor)
    }

    await recordIdempotency(client, `vehicle-freight:${vehicleGroupId}`, key, actor, fingerprint, orderId)
    await audit(client, actor, existingOrder ? 'freight.vehicle_reallocated' : 'freight.vehicle_allocated', 'freight_order', orderId)
    return (await this.loadFreight(client, actor, orderId))[0]!
  })
}

export async function repo_loadFreight(this: PostgresRicherBusinessRepository, queryable: Queryable, actor: RicherActor, id?: string) {
  const params: unknown[] = []
  let where = 'where true'
  if (id) {
    params.push(id)
    where += ` and fo.id=$${params.length}`
  }
  if (!isGlobalReader(actor)) {
    params.push(visibleOwnerAuthUserIds(actor))
    where += ` and ${SALES_EXECUTION_OWNER_EXPR}=any($${params.length}::text[])`
  }
  const hasFreightDeletedAt = await queryable
    .query(`select 1 from information_schema.columns where table_schema='public' and table_name='freight_orders' and column_name='deleted_at' limit 1`)
    .then((r) => Boolean(r.rowCount))
    .catch(() => false)
  const hasExecDeletedAt = await queryable
    .query(`select 1 from information_schema.columns where table_schema='public' and table_name='executions' and column_name='deleted_at' limit 1`)
    .then((r) => Boolean(r.rowCount))
    .catch(() => false)
  const rows = (
    await queryable.query<FreightOrderRow>(
      `select distinct fo.* from freight_orders fo
       join freight_allocations fa on fa.freight_order_id=fo.id
       join executions e on e.id=fa.execution_id
       left join trade_deals td on td.id=e.deal_id
       left join legal_contracts plc on plc.id=e.purchase_contract_id
       left join legal_contracts slc on slc.id=e.sale_contract_id
       ${where}${hasFreightDeletedAt ? ' and fo.deleted_at is null' : ''}${hasExecDeletedAt ? ' and e.deleted_at is null' : ''} order by fo.created_at desc`,
      params,
    )
  ).rows
  if (!rows.length) return []
  const folioReferences = await folioReferencesByOwner(queryable, 'freight_order', rows.map((row) => row.id))
  const allocationParams: unknown[] = [rows.map((row) => row.id)]
  const scope =
    !isGlobalReader(actor)
      ? (allocationParams.push(visibleOwnerAuthUserIds(actor)), ` and ${SALES_EXECUTION_OWNER_EXPR}=any($2::text[])`)
      : ''
  const allocations = (
    await queryable.query<FreightAllocationRow>(
      `select fa.* from freight_allocations fa
       join executions e on e.id=fa.execution_id
       left join trade_deals td on td.id=e.deal_id
       left join legal_contracts plc on plc.id=e.purchase_contract_id
       left join legal_contracts slc on slc.id=e.sale_contract_id
       where fa.freight_order_id=any($1::text[])${scope} order by fa.execution_id`,
      allocationParams,
    )
  ).rows
  return rows.map((row) =>
    mapFreightOrder(
      row,
      allocations.filter((allocation) => allocation.freight_order_id === row.id),
      actor,
      folioReferences,
    ),
  )
}

export async function repo_refreshSnapshot(
  this: PostgresRicherBusinessRepository,
  client: PoolClient,
  executionId: string,
  actor: RicherActor,
  overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {},
) {
  const execution = (await loadExecutions(client, { ...actor, role: 'admin' })).find((row) => row.id === executionId)!
  const currencyRow = (
    await client.query<QueryResultRow & { currency: string | null }>(
      `select coalesce(sc.currency, pc.currency, td.currency, 'CNY') as currency
       from executions e
       left join legal_contracts sc on sc.id = e.sale_contract_id
       left join legal_contracts pc on pc.id = e.purchase_contract_id
       left join trade_deals td on td.id = e.deal_id
       where e.id = $1`,
      [executionId],
    )
  ).rows[0]
  const execCurrency = currencyRow?.currency ?? 'CNY'

  // Hard Constraint #2: Never overwrite profit_snapshots for executions in locked accounting / verified months
  if (execution.profitSnapshot) {
    const lockedMonth = await isExecutionMonthLocked(client, {
      executionId,
      dealId: execution.dealId ?? null,
      purchaseContractId: execution.purchaseContractId ?? null,
      saleContractId: execution.saleContractId ?? null,
      executionDate: execution.executionDate,
      currency: execCurrency,
    })
    if (lockedMonth) return
  }

  const orderCosts = await computeSameCurrencyOrderCostsForExecution(client, {
    id: executionId,
    pactaFulfillmentLineId: execution.pactaFulfillmentLineId ?? null,
    quantity: execution.quantity,
    currency: execCurrency,
  })
  const freight = orderCosts.sameCurrencyFreightFen > 0n ? [formatFenToMoney(orderCosts.sameCurrencyFreightFen)] : []
  const unifiedDirectCost =
    orderCosts.sameCurrencyOtherDirectFen > 0n
      ? formatFenToMoney(orderCosts.sameCurrencyOtherDirectFen)
      : execution.pactaSyncKey
        ? '0.00'
        : execution.profitSnapshot.allocatedDirectCostAmount

  // Pacta-synced executions carry exact priced revenue & purchaseCostAmount on their snapshot (and may be single-sided or ungrouped).
  if (execution.pactaSyncKey) {
    await insertSnapshot(
      client,
      businessProfitSnapshot({
        executionId,
        dealId: execution.dealId,
        termsVersion: null,
        taxBasis: execution.profitSnapshot.taxBasis,
        quantity: execution.quantity,
        committedQuantity: execution.quantity,
        purchaseCostAmount: overrides.purchaseCostAmount ?? execution.profitSnapshot.purchaseCostAmount,
        revenueAmount: overrides.revenueAmount ?? execution.profitSnapshot.revenueAmount,
        purchasePriceBasis: 'delivered',
        salePriceBasis: 'delivered',
        allocatedDirectCostAmount: overrides.allocatedDirectCostAmount ?? unifiedDirectCost,
        companyFreightAmounts: freight,
        revision: execution.profitSnapshot.revision + 1,
      }),
    )
    return
  }

  const deal = (await loadDeals(client, { ...actor, role: 'admin' }, execution.dealId!))[0]!
  if (execution.purchaseExecutionBasisId && execution.saleExecutionBasisId && execution.purchasePriceIntervalId && execution.salePriceIntervalId) {
    const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, execution.dealId!)
    const bases = contracts.flatMap((contract) => contract.executionBases ?? [])
    const purchaseBasis = bases.find((basis) => basis.id === execution.purchaseExecutionBasisId)
    const saleBasis = bases.find((basis) => basis.id === execution.saleExecutionBasisId)
    const purchase = purchaseBasis?.priceIntervals.find((interval) => interval.id === execution.purchasePriceIntervalId)
    const sale = saleBasis?.priceIntervals.find((interval) => interval.id === execution.salePriceIntervalId)
    if (!purchaseBasis?.quantity || !saleBasis?.quantity || !purchase || !sale || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis) {
      throw new HttpError(409, '订单冻结的执行依据或价格区间证据不完整')
    }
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
        revision: execution.profitSnapshot.revision + 1,
      }),
    )
    return
  }
  if (execution.purchaseContractId && execution.saleContractId && execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
    const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, execution.dealId!)
    const purchase = contracts.find((contract) => contract.id === execution.purchaseContractId)?.revisions.find((revision) => revision.id === execution.purchaseContractRevisionId)
    const sale = contracts.find((contract) => contract.id === execution.saleContractId)?.revisions.find((revision) => revision.id === execution.saleContractRevisionId)
    const purchaseUnitPrice = purchase ? effectiveContractUnitPrice(purchase) : null
    const saleUnitPrice = sale ? effectiveContractUnitPrice(sale) : null
    if (!purchase?.quantity || !purchaseUnitPrice || !purchase.priceBasis || !sale?.quantity || !saleUnitPrice || !sale.priceBasis || !sale.taxBasis) {
      throw new HttpError(409, '执行关联的合同修订证据不完整')
    }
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
        revision: execution.profitSnapshot.revision + 1,
      }),
    )
    return
  }
  const terms = deal.terms.find((term) => term.version === execution.termsVersion)!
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
      revision: execution.profitSnapshot.revision + 1,
    }),
  )
}
