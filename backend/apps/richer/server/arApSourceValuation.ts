import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { DecimalValue } from './decimal.js'
import {
  computeTaxInclusiveBillableAmount,
  roundToMoney,
  ZERO_DEC,
  type ArApCurrency,
  type ArApDirection,
  type ArApSourceType,
} from './arApLedgerMath.js'

type Queryable = Pick<Pool | PoolClient, 'query'>

export type BillableValuationStatus =
  | 'ready'
  | 'pending_receipt'
  | 'pending_pickup'
  | 'pending_contract_basis'
  | 'pending_tax_rate'
  | 'pending_currency'
  | 'pending_own_entity'

export interface BillableSourceValuation {
  sourceType: ArApSourceType
  sourceId: string
  direction: ArApDirection
  ownEntityId: string | null
  partyId: string | null
  customerTitleId: string | null
  currency: ArApCurrency | null
  legalContractId: string | null
  folioContractId: string | null
  dealId: string | null
  ownerAuthUserId: string | null
  sourceDate: string | null
  dueDate: string | null
  dueDateBasis: string | null
  reference: string
  productName: string | null
  /** Tax-inclusive billable amount, or null when required confirmation basis is missing (P0-2: never silent 0) */
  billableAmount: string | null
  taxExclusiveAmount: string | null
  taxAmount: string | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | null
  taxRate: string | null
  settledQuantity: string | null
  quantityUnit: string | null
  unitPrice: string | null
  valuationStatus: BillableValuationStatus
  valuationNote: string | null
  /** Underlying Pacta identifiers for transactional micro-status projection and shared lock acquisition */
  pactaFulfillmentLineId: string | null
  pactaVehicleGroupId: string | null
  pactaDispatchBatchId: string | null
  /** P1-1: True when this source already belongs to a legacy confirmed/under_review settlement_period */
  legacySettlementConflict: boolean
  legacySettlementPeriodId: string | null
}

function toDateStr(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const s = String(value).trim()
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

function isCurrency(value: string | null | undefined): value is ArApCurrency {
  return value === 'CNY' || value === 'USD' || value === 'HKD' || value === 'EUR'
}

function isTonUnit(unit: string | null | undefined): boolean {
  if (!unit) return false
  const normalized = unit.trim().toLowerCase()
  return normalized === '吨' || normalized === 't' || normalized === 'ton' || normalized === 'tons' || normalized === 'mt'
}

function toDecStr(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null
  const s = typeof value === 'number' ? value.toFixed(6).replace(/\.?0+$/, '') || '0' : String(value).trim()
  return s || null
}

function parseOptionalDec(
  value: string | number | null | undefined,
  options: { nonNegative?: boolean; positive?: boolean } = {},
): DecimalValue | null {
  const s = toDecStr(value)
  if (s === null) return null
  return DecimalValue.parse(s, options)
}

function computePricingQuantity(
  boxQty: DecimalValue,
  contractUnit: string | null,
  unitWeightKg: string | number | null,
): DecimalValue | null {
  if (isTonUnit(contractUnit)) {
    const kgPerBox = parseOptionalDec(unitWeightKg, { positive: true })
    if (!kgPerBox) return null
    return boxQty.multiply(kgPerBox).divide(DecimalValue.parse('1000'))
  }
  return boxQty
}

interface ContractPricingRow {
  contract_id: string
  folio_contract_id: string | null
  deal_id: string | null
  direction: string
  own_entity_id: string | null
  party_id: string
  customer_title_id: string | null
  currency: string | null
  pricing_mode: string | null
  unit_price: string | null
  total_amount: string | null
  quantity: string | null
  quantity_unit: string | null
  tax_basis: string | null
  tax_rate: string | null
  payment_days: number | null
  quota_deduction_basis: string | null
  owner_auth_user_id: string | null
  deal_owner_auth_user_id: string | null
}

interface ContractLinePricingRow {
  id: string
  contract_id: string
  unit_price: string | null
  total_amount: string | null
  quantity: string | null
  quantity_unit: string | null
  pricing_mode: string | null
  tax_basis: string | null
  tax_rate: string | null
  payment_days: number | null
  currency: string | null
}

interface PriceIntervalRow {
  id: string
  unit_price: string | null
  total_amount: string | null
  basis_id: string
}

interface ExecutionBasisRow {
  id: string
  currency: string | null
  quantity: string | null
  quantity_unit: string | null
  tax_basis: string | null
  tax_rate: string | null
  payment_days: number | null
}

interface ExecutionRow {
  id: string
  deal_id: string | null
  purchase_contract_id: string | null
  sale_contract_id: string | null
  purchase_contract_revision_id: string | null
  sale_contract_revision_id: string | null
  purchase_execution_basis_id: string | null
  sale_execution_basis_id: string | null
  purchase_price_interval_id: string | null
  sale_price_interval_id: string | null
  purchase_contract_line_id: string | null
  sale_contract_line_id: string | null
  pacta_fulfillment_line_id: string | null
  pacta_vehicle_group_id: string | null
  pacta_batch_code: string | null
  pacta_vehicle_group_code: string | null
  product_id: string | null
  product_name: string | null
  ordered_quantity: string | null
  pickup_quantity: string | null
  received_quantity: string | null
  quantity_unit: string | null
  unit_weight_kg: string | null
  settlement_qty_status: string | null
  execution_date: Date | string
  actual_received_date: Date | string | null
  pickup_date: Date | string | null
  quantity: string
  reference: string
  variance_resolved_amount_item_id: string | null
  pacta_return_disposition: string | null
  pacta_dispatch_batch_id: string | null
}

function evaluateExecutionSide(input: {
  exec: ExecutionRow
  direction: ArApDirection
  contract: ContractPricingRow
  contractLine: ContractLinePricingRow | null
  basis: ExecutionBasisRow | null
  interval: PriceIntervalRow | null
  revision: {
    own_entity_id: string | null
    party_id: string | null
    customer_title_id: string | null
    currency: string | null
    pricing_mode: string | null
    unit_price: string | null
    total_amount: string | null
    quantity: string | null
    quantity_unit: string | null
    tax_basis: string | null
    tax_rate: string | null
    payment_days: number | null
  } | null
  legacyConflictPeriodId: string | null
}): BillableSourceValuation {
  const { exec, direction, contract, contractLine, basis, interval, revision, legacyConflictPeriodId } = input
  const sourceType: ArApSourceType = direction === 'receivable' ? 'execution_sale' : 'execution_purchase'

  const ownEntityId = revision?.own_entity_id ?? contract.own_entity_id ?? null
  const partyId = revision?.party_id ?? contract.party_id ?? null
  const customerTitleId = revision?.customer_title_id ?? contract.customer_title_id ?? null
  const currencyRaw = contractLine?.currency ?? basis?.currency ?? revision?.currency ?? contract.currency ?? null
  const currency = isCurrency(currencyRaw) ? currencyRaw : null
  const taxBasisRaw = contractLine?.tax_basis ?? basis?.tax_basis ?? revision?.tax_basis ?? contract.tax_basis ?? null
  const taxBasis =
    taxBasisRaw === 'tax_inclusive' || taxBasisRaw === 'tax_exclusive' ? taxBasisRaw : null
  const taxRate = toDecStr(contractLine?.tax_rate ?? basis?.tax_rate ?? revision?.tax_rate ?? contract.tax_rate ?? null)
  const paymentDays =
    contractLine?.payment_days ?? basis?.payment_days ?? revision?.payment_days ?? contract.payment_days ?? null
  const contractUnit =
    contractLine?.quantity_unit ?? basis?.quantity_unit ?? revision?.quantity_unit ?? contract.quantity_unit ?? exec.quantity_unit ?? null
  const ownerAuthUserId = contract.owner_auth_user_id ?? contract.deal_owner_auth_user_id ?? null

  const sourceDate =
    direction === 'receivable'
      ? toDateStr(exec.actual_received_date) ?? toDateStr(exec.execution_date)
      : toDateStr(exec.pickup_date) ?? toDateStr(exec.execution_date)
  const dueDate = sourceDate && paymentDays !== null ? addDays(sourceDate, paymentDays) : null
  const dueDateBasis = dueDate ? 'execution_date_plus_payment_days' : null

  const base: BillableSourceValuation = {
    sourceType,
    sourceId: exec.id,
    direction,
    ownEntityId,
    partyId,
    customerTitleId,
    currency,
    legalContractId: contract.contract_id,
    folioContractId: contract.folio_contract_id,
    dealId: exec.deal_id ?? contract.deal_id,
    ownerAuthUserId,
    sourceDate,
    dueDate,
    dueDateBasis,
    reference: exec.reference || exec.pacta_batch_code || exec.id.slice(0, 8),
    productName: exec.product_name,
    billableAmount: null,
    taxExclusiveAmount: null,
    taxAmount: null,
    taxBasis,
    taxRate,
    settledQuantity: null,
    quantityUnit: contractUnit,
    unitPrice: null,
    valuationStatus: 'ready',
    valuationNote: null,
    pactaFulfillmentLineId: exec.pacta_fulfillment_line_id,
    pactaVehicleGroupId: exec.pacta_vehicle_group_id,
    pactaDispatchBatchId: exec.pacta_dispatch_batch_id,
    legacySettlementConflict: Boolean(legacyConflictPeriodId),
    legacySettlementPeriodId: legacyConflictPeriodId,
  }

  if (!ownEntityId) {
    return { ...base, valuationStatus: 'pending_own_entity', valuationNote: '合同缺少我方主体，待补齐' }
  }
  if (!currency) {
    return { ...base, valuationStatus: 'pending_currency', valuationNote: '合同缺少结算币种，待补齐' }
  }

  // P0-2: Determine confirmed settlement quantity strictly by direction & actual confirmation evidence.
  // Never treat estimated in-transit ordered quantity as confirmed receivable!
  let confirmedBoxQty: DecimalValue | null = null
  const isPactaBacked = Boolean(exec.pacta_fulfillment_line_id)
  if (direction === 'receivable') {
    if (isPactaBacked) {
      if (exec.settlement_qty_status !== 'actual_received' || exec.received_quantity === null) {
        return {
          ...base,
          valuationStatus: 'pending_receipt',
          valuationNote: '销售单尚在途未签收，缺少客户实收确认依据，暂不生成确认应收金额',
        }
      }
      confirmedBoxQty = parseOptionalDec(exec.received_quantity, { nonNegative: true })
    } else {
      // Legacy manual Richer execution: received_quantity if recorded, else posted execution quantity
      confirmedBoxQty = parseOptionalDec(exec.received_quantity ?? exec.quantity, { nonNegative: true })
    }
  } else {
    // Payable (purchase side)
    if (isPactaBacked) {
      const pickupQty = parseOptionalDec(exec.pickup_quantity, { nonNegative: true })
      const receivedQty = parseOptionalDec(exec.received_quantity, { nonNegative: true })
      const purchaseBasis = contract.quota_deduction_basis ?? 'auto_direction'

      if (exec.settlement_qty_status === 'actual_received' && exec.pacta_return_disposition === 'damaged_loss') {
        confirmedBoxQty = pickupQty
      } else if (exec.settlement_qty_status === 'actual_received' && exec.pacta_return_disposition === 'reusable') {
        confirmedBoxQty = receivedQty
      } else if (purchaseBasis === 'received') {
        if (exec.settlement_qty_status !== 'actual_received' || receivedQty === null) {
          return {
            ...base,
            valuationStatus: 'pending_receipt',
            valuationNote: '采购合同按实收结算，尚缺少实收数量依据，待补齐',
          }
        }
        confirmedBoxQty = receivedQty
      } else {
        confirmedBoxQty = pickupQty
      }

      if (confirmedBoxQty === null) {
        return {
          ...base,
          valuationStatus: 'pending_pickup',
          valuationNote: '采购单缺少提货数量确认依据，待补齐',
        }
      }
    } else {
      confirmedBoxQty = parseOptionalDec(exec.pickup_quantity ?? exec.quantity, { nonNegative: true })
    }
  }

  if (confirmedBoxQty === null) {
    return {
      ...base,
      valuationStatus: 'pending_receipt',
      valuationNote: '缺少有效结算数量依据，待补齐',
    }
  }

  const pricingQty = computePricingQuantity(confirmedBoxQty, contractUnit, exec.unit_weight_kg)
  if (pricingQty === null) {
    return {
      ...base,
      valuationStatus: 'pending_contract_basis',
      valuationNote: '合同按吨计价但缺少单件重量折算依据，待补齐',
    }
  }

  // Zero received quantity (e.g. full rejection / full reusable return): legitimate confirmed 0.00 settlement
  const unitPriceStr = toDecStr(
    interval?.unit_price ??
      contractLine?.unit_price ??
      revision?.unit_price ??
      contract.unit_price ??
      null,
  )
  const totalAmountStr = toDecStr(
    interval?.total_amount ??
      contractLine?.total_amount ??
      revision?.total_amount ??
      contract.total_amount ??
      null,
  )
  const basisQtyStr = toDecStr(
    contractLine?.quantity ??
      basis?.quantity ??
      revision?.quantity ??
      contract.quantity ??
      null,
  )

  let rawAmount: DecimalValue | null = null
  let effectiveUnitPrice: string | null = null

  if (unitPriceStr !== null) {
    const up = DecimalValue.parse(unitPriceStr, { nonNegative: true })
    effectiveUnitPrice = up.toString(6)
    rawAmount = roundToMoney(pricingQty.multiply(up))
  } else if (totalAmountStr !== null && basisQtyStr !== null) {
    const tot = DecimalValue.parse(totalAmountStr, { nonNegative: true })
    const bq = DecimalValue.parse(basisQtyStr, { positive: true })
    const derivedUnit = tot.divide(bq)
    effectiveUnitPrice = derivedUnit.toString(6)
    rawAmount = roundToMoney(pricingQty.multiply(derivedUnit))
  } else {
    return {
      ...base,
      settledQuantity: pricingQty.toString(3),
      valuationStatus: 'pending_contract_basis',
      valuationNote: '缺少有效合同版本价格依据，待补齐',
    }
  }

  const taxResult = computeTaxInclusiveBillableAmount({
    rawAmount,
    taxBasis,
    taxRatePercent: taxRate,
  })
  if (!taxResult.ok) {
    return {
      ...base,
      settledQuantity: pricingQty.toString(3),
      unitPrice: effectiveUnitPrice,
      valuationStatus: taxResult.reason === 'pending_tax_rate' ? 'pending_tax_rate' : 'pending_contract_basis',
      valuationNote:
        taxResult.reason === 'pending_tax_rate'
          ? '合同为未税口径或税口径未明确且缺少税率，无法核算含税应结金额，待补齐'
          : '缺少金额依据，待补齐',
    }
  }

  return {
    ...base,
    settledQuantity: pricingQty.toString(3),
    unitPrice: effectiveUnitPrice,
    billableAmount: taxResult.taxInclusiveAmount,
    taxExclusiveAmount: taxResult.taxExclusiveAmount,
    taxAmount: taxResult.taxAmount,
    valuationStatus: 'ready',
    valuationNote: null,
  }
}

/**
 * P0-2: Evaluates all live billable AR/AP sources directly from contract versions,
 * confirmed receipt/pickup quantities, tax basis/rate, freight orders, other costs,
 * and contract amount items — NEVER using profit_snapshots as tax-inclusive AR/AP amounts.
 */
export async function loadBillableSourceValuations(
  client: Queryable,
  filter: {
    direction?: ArApDirection
    sourceType?: ArApSourceType
    sourceIds?: string[]
    ownEntityId?: string
    partyId?: string
    currency?: ArApCurrency
  } = {},
): Promise<BillableSourceValuation[]> {
  const results: BillableSourceValuation[] = []

  const hasSoftDeleteExec = await client
    .query(`SELECT deleted_at FROM executions LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  const hasPactaLines = await client
    .query(`SELECT return_disposition, dispatch_batch_id FROM pacta.fulfillment_lines LIMIT 0`)
    .then(() => true)
    .catch(() => false)

  // Track contract_amount_items already reflected by execution received quantity variance (prevent double deduction!)
  const reflectedAmountItemIds = new Set<string>()

  // 1. Executions -> execution_sale (receivable) & execution_purchase (payable)
  const needExecutions =
    !filter.sourceType ||
    filter.sourceType === 'execution_sale' ||
    filter.sourceType === 'execution_purchase'

  if (needExecutions) {
    const execRows = (
      await client.query<QueryResultRow & ExecutionRow>(
        `SELECT e.id, e.deal_id, e.purchase_contract_id, e.sale_contract_id,
                e.purchase_contract_revision_id, e.sale_contract_revision_id,
                e.purchase_execution_basis_id, e.sale_execution_basis_id,
                e.purchase_price_interval_id, e.sale_price_interval_id,
                e.purchase_contract_line_id, e.sale_contract_line_id,
                e.pacta_fulfillment_line_id, e.pacta_vehicle_group_id,
                e.pacta_batch_code, e.pacta_vehicle_group_code,
                e.product_id, p.name AS product_name,
                e.ordered_quantity, e.pickup_quantity, e.received_quantity,
                e.quantity_unit, e.unit_weight_kg, e.settlement_qty_status,
                e.execution_date, e.actual_received_date, e.pickup_date,
                e.quantity, e.reference, e.variance_resolved_amount_item_id,
                ${hasPactaLines ? 'fl.return_disposition AS pacta_return_disposition, fl.dispatch_batch_id AS pacta_dispatch_batch_id' : 'NULL AS pacta_return_disposition, NULL AS pacta_dispatch_batch_id'}
         FROM executions e
         LEFT JOIN products p ON p.id = e.product_id
         ${hasPactaLines ? 'LEFT JOIN pacta.fulfillment_lines fl ON fl.id = e.pacta_fulfillment_line_id' : ''}
         ${hasSoftDeleteExec ? 'WHERE e.deleted_at IS NULL' : ''}`,
      )
    ).rows

    for (const e of execRows) {
      if (e.variance_resolved_amount_item_id) {
        reflectedAmountItemIds.add(e.variance_resolved_amount_item_id)
      }
    }

    const contractRows = (
      await client.query<QueryResultRow & ContractPricingRow>(
        `SELECT lc.id AS contract_id, lc.folio_contract_id, lc.deal_id, lc.direction,
                lc.own_entity_id, lc.party_id, lc.customer_title_id, lc.currency,
                lc.pricing_mode, lc.unit_price, lc.total_amount, lc.quantity, lc.quantity_unit,
                lc.tax_basis, lc.tax_rate, lc.payment_days, lc.quota_deduction_basis,
                lc.owner_auth_user_id, td.owner_auth_user_id AS deal_owner_auth_user_id
         FROM legal_contracts lc
         LEFT JOIN trade_deals td ON td.id = lc.deal_id`,
      )
    ).rows
    const contractMap = new Map(contractRows.map((c) => [c.contract_id, c]))

    const revisionRows = (
      await client
        .query<
          QueryResultRow & {
            id: string
            own_entity_id: string | null
            party_id: string | null
            customer_title_id: string | null
            currency: string | null
            pricing_mode: string | null
            unit_price: string | null
            total_amount: string | null
            quantity: string | null
            quantity_unit: string | null
            tax_basis: string | null
            tax_rate: string | null
            payment_days: number | null
          }
        >(
          `SELECT id, own_entity_id, party_id, customer_title_id, currency,
                  pricing_mode, unit_price, total_amount, quantity, quantity_unit,
                  tax_basis, tax_rate, payment_days
           FROM legal_contract_revisions`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    const revisionMap = new Map(revisionRows.map((r) => [r.id, r]))

    const lineRows = (
      await client
        .query<QueryResultRow & ContractLinePricingRow>(
          `SELECT id, contract_id, unit_price, total_amount, quantity, quantity_unit,
                  pricing_mode, tax_basis, tax_rate, payment_days, currency
           FROM contract_lines`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    const lineMap = new Map(lineRows.map((l) => [l.id, l]))

    const basisRows = (
      await client
        .query<QueryResultRow & ExecutionBasisRow>(
          `SELECT id, currency, quantity, quantity_unit, tax_basis, tax_rate, payment_days
           FROM execution_bases`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    const basisMap = new Map(basisRows.map((b) => [b.id, b]))

    const intervalRows = (
      await client
        .query<QueryResultRow & PriceIntervalRow>(
          `SELECT id, unit_price, total_amount, basis_id FROM price_intervals`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    const intervalMap = new Map(intervalRows.map((i) => [i.id, i]))

    // P1-1: Legacy settlement_periods conflict lookup by (execution_id, direction) or (legal_contract_id, date window)
    const legacyLineConflict = new Map<string, string>()
    const legacyPeriods = (
      await client
        .query<QueryResultRow & { id: string; direction: string; legal_contract_id: string; period_start: Date | string; period_end: Date | string }>(
          `SELECT id, direction, legal_contract_id, period_start, period_end
           FROM settlement_periods
           WHERE status IN ('confirmed', 'under_review')`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    const legacyLineRows = (
      await client
        .query<QueryResultRow & { execution_id: string; direction: string; period_id: string }>(
          `SELECT sl.execution_id, sp.direction, sp.id AS period_id
           FROM settlement_lines sl
           JOIN settlement_revisions sr ON sr.id = sl.revision_id
           JOIN settlement_periods sp ON sp.id = sr.period_id
           WHERE sp.status IN ('confirmed', 'under_review')`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    for (const row of legacyLineRows) {
      const dir: ArApDirection = row.direction === 'sale' ? 'receivable' : 'payable'
      legacyLineConflict.set(`${dir}:${row.execution_id}`, row.period_id)
    }

    const findLegacyPeriodConflict = (execId: string, contractId: string, direction: ArApDirection, execDate: string | null) => {
      const direct = legacyLineConflict.get(`${direction}:${execId}`)
      if (direct) return direct
      if (!execDate) return null
      const legacyDir = direction === 'receivable' ? 'sale' : 'purchase'
      for (const sp of legacyPeriods) {
        if (sp.legal_contract_id === contractId && sp.direction === legacyDir) {
          const ps = toDateStr(sp.period_start)
          const pe = toDateStr(sp.period_end)
          if (ps && pe && execDate >= ps && execDate <= pe) return sp.id
        }
      }
      return null
    }

    for (const exec of execRows) {
      if (filter.sourceIds && !filter.sourceIds.includes(exec.id)) continue
      const execDateStr = toDateStr(exec.execution_date)

      // Receivable side (ONLY if sale_contract_id exists; unilateral purchase produces NO receivable source)
      if (
        exec.sale_contract_id &&
        (!filter.direction || filter.direction === 'receivable') &&
        (!filter.sourceType || filter.sourceType === 'execution_sale')
      ) {
        const saleContract = contractMap.get(exec.sale_contract_id)
        if (saleContract) {
          const val = evaluateExecutionSide({
            exec,
            direction: 'receivable',
            contract: saleContract,
            contractLine: exec.sale_contract_line_id ? lineMap.get(exec.sale_contract_line_id) ?? null : null,
            basis: exec.sale_execution_basis_id ? basisMap.get(exec.sale_execution_basis_id) ?? null : null,
            interval: exec.sale_price_interval_id ? intervalMap.get(exec.sale_price_interval_id) ?? null : null,
            revision: exec.sale_contract_revision_id ? revisionMap.get(exec.sale_contract_revision_id) ?? null : null,
            legacyConflictPeriodId: findLegacyPeriodConflict(exec.id, saleContract.contract_id, 'receivable', execDateStr),
          })
          results.push(val)
        }
      }

      // Payable side (ONLY if purchase_contract_id exists; unilateral sale produces NO payable source)
      if (
        exec.purchase_contract_id &&
        (!filter.direction || filter.direction === 'payable') &&
        (!filter.sourceType || filter.sourceType === 'execution_purchase')
      ) {
        const purchaseContract = contractMap.get(exec.purchase_contract_id)
        if (purchaseContract) {
          const val = evaluateExecutionSide({
            exec,
            direction: 'payable',
            contract: purchaseContract,
            contractLine: exec.purchase_contract_line_id ? lineMap.get(exec.purchase_contract_line_id) ?? null : null,
            basis: exec.purchase_execution_basis_id ? basisMap.get(exec.purchase_execution_basis_id) ?? null : null,
            interval: exec.purchase_price_interval_id ? intervalMap.get(exec.purchase_price_interval_id) ?? null : null,
            revision: exec.purchase_contract_revision_id ? revisionMap.get(exec.purchase_contract_revision_id) ?? null : null,
            legacyConflictPeriodId: findLegacyPeriodConflict(exec.id, purchaseContract.contract_id, 'payable', execDateStr),
          })
          results.push(val)
        }
      }
    }
  }

  // 2. Freight orders (payable to carrier_party_id when borne_by = 'company')
  if (
    (!filter.direction || filter.direction === 'payable') &&
    (!filter.sourceType || filter.sourceType === 'freight_order')
  ) {
    const hasSoftDeleteFreight = await client
      .query(`SELECT deleted_at FROM freight_orders LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    const hasPactaVg = await client
      .query(`SELECT dispatch_batch_id FROM pacta.vehicle_groups LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    const freightRows = (
      await client
        .query<
          QueryResultRow & {
            id: string
            carrier_party_id: string
            reference: string
            amount: string
            currency: string
            borne_by: string
            expected_payment_date: Date | string | null
            pacta_vehicle_group_id: string | null
            pacta_vehicle_group_code: string | null
            created_at: Date | string
            pacta_dispatch_batch_id: string | null
          }
        >(
          `SELECT fo.id, fo.carrier_party_id, fo.reference, fo.amount, fo.currency, fo.borne_by,
                  fo.expected_payment_date, fo.pacta_vehicle_group_id, fo.pacta_vehicle_group_code,
                  fo.created_at,
                  ${hasPactaVg ? 'vg.dispatch_batch_id AS pacta_dispatch_batch_id' : 'NULL AS pacta_dispatch_batch_id'}
           FROM freight_orders fo
           ${hasPactaVg ? 'LEFT JOIN pacta.vehicle_groups vg ON vg.id = fo.pacta_vehicle_group_id' : ''}
           WHERE fo.borne_by = 'company' ${hasSoftDeleteFreight ? 'AND fo.deleted_at IS NULL' : ''}`,
        )
        .catch(() => ({ rows: [] }))
    ).rows

    // Derive own_entity_id & owner_auth_user_id from freight_allocations -> executions -> contracts
    const freightMeta = new Map<string, { ownEntityIds: Set<string>; dealId: string | null; ownerAuthUserId: string | null }>()
    const allocRows = (
      await client
        .query<QueryResultRow & { freight_order_id: string; own_entity_id: string | null; deal_id: string | null; owner_auth_user_id: string | null }>(
          `SELECT fa.freight_order_id,
                  COALESCE(sc.own_entity_id, pc.own_entity_id) AS own_entity_id,
                  e.deal_id,
                  COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
           FROM freight_allocations fa
           JOIN executions e ON e.id = fa.execution_id
           LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
           LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
           LEFT JOIN trade_deals td ON td.id = e.deal_id`,
        )
        .catch(() => ({ rows: [] }))
    ).rows
    for (const r of allocRows) {
      let entry = freightMeta.get(r.freight_order_id)
      if (!entry) {
        entry = { ownEntityIds: new Set(), dealId: r.deal_id, ownerAuthUserId: r.owner_auth_user_id }
        freightMeta.set(r.freight_order_id, entry)
      }
      if (r.own_entity_id) entry.ownEntityIds.add(r.own_entity_id)
      if (!entry.dealId && r.deal_id) entry.dealId = r.deal_id
      if (!entry.ownerAuthUserId && r.owner_auth_user_id) entry.ownerAuthUserId = r.owner_auth_user_id
    }

    for (const fo of freightRows) {
      if (filter.sourceIds && !filter.sourceIds.includes(fo.id)) continue
      const meta = freightMeta.get(fo.id)
      const ownEntityId = meta && meta.ownEntityIds.size === 1 ? [...meta.ownEntityIds][0]! : null
      const currency = isCurrency(fo.currency) ? fo.currency : null
      const amount = roundToMoney(DecimalValue.parse(toDecStr(fo.amount) ?? '0', { nonNegative: true }))
      const valuationStatus: BillableValuationStatus = !ownEntityId
        ? 'pending_own_entity'
        : !currency
          ? 'pending_currency'
          : 'ready'

      results.push({
        sourceType: 'freight_order',
        sourceId: fo.id,
        direction: 'payable',
        ownEntityId,
        partyId: fo.carrier_party_id,
        customerTitleId: null,
        currency,
        legalContractId: null,
        folioContractId: null,
        dealId: meta?.dealId ?? null,
        ownerAuthUserId: meta?.ownerAuthUserId ?? null,
        sourceDate: toDateStr(fo.created_at),
        dueDate: toDateStr(fo.expected_payment_date),
        dueDateBasis: fo.expected_payment_date ? 'freight_expected_payment_date' : null,
        reference: fo.reference || fo.pacta_vehicle_group_code || fo.id.slice(0, 8),
        productName: '整车运费',
        billableAmount: valuationStatus === 'ready' ? amount.toString(2) : null,
        taxExclusiveAmount: null,
        taxAmount: null,
        taxBasis: 'tax_inclusive',
        taxRate: null,
        settledQuantity: null,
        quantityUnit: null,
        unitPrice: null,
        valuationStatus,
        valuationNote: !ownEntityId ? '运费单未唯一关联我方主体，待补齐' : null,
        pactaFulfillmentLineId: null,
        pactaVehicleGroupId: fo.pacta_vehicle_group_id,
        pactaDispatchBatchId: fo.pacta_dispatch_batch_id,
        legacySettlementConflict: false,
        legacySettlementPeriodId: null,
      })
    }
  }

  // 3. Contract amount items (receivable / payable adjustments, excluding variance items already deducted via execution qty)
  if (!filter.sourceType || filter.sourceType === 'contract_amount_item') {
    const hasSoftDeleteItems = await client
      .query(`SELECT deleted_at FROM contract_amount_items LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    const itemRows = (
      await client
        .query<
          QueryResultRow & {
            id: string
            contract_id: string
            folio_contract_id: string | null
            deal_id: string | null
            own_entity_id: string | null
            party_id: string
            customer_title_id: string | null
            owner_auth_user_id: string | null
            financial_effect: string
            amount: string
            currency: string
            occurred_on: Date | string
            expected_settlement_date: Date | string | null
            reason: string
            status: string
          }
        >(
          `SELECT cai.id, cai.contract_id, lc.folio_contract_id, lc.deal_id,
                  lc.own_entity_id, lc.party_id, lc.customer_title_id,
                  COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id) AS owner_auth_user_id,
                  cai.financial_effect, cai.amount, cai.currency,
                  cai.occurred_on, cai.expected_settlement_date, cai.reason, cai.status
           FROM contract_amount_items cai
           JOIN legal_contracts lc ON lc.id = cai.contract_id
           LEFT JOIN trade_deals td ON td.id = lc.deal_id
           WHERE cai.status <> 'cancelled' ${hasSoftDeleteItems ? 'AND cai.deleted_at IS NULL' : ''}`,
        )
        .catch(() => ({ rows: [] }))
    ).rows

    for (const item of itemRows) {
      if (filter.sourceIds && !filter.sourceIds.includes(item.id)) continue
      // P0-2: Never double-deduct returns/damage already reflected in execution received quantity!
      if (reflectedAmountItemIds.has(item.id)) continue

      const isReceivable =
        item.financial_effect === 'increase_receivable' || item.financial_effect === 'decrease_receivable'
      const direction: ArApDirection = isReceivable ? 'receivable' : 'payable'
      if (filter.direction && filter.direction !== direction) continue

      const isDecrease =
        item.financial_effect === 'decrease_receivable' || item.financial_effect === 'decrease_payable'
      const raw = roundToMoney(DecimalValue.parse(toDecStr(item.amount) ?? '0', { nonNegative: true }))
      const signed = isDecrease ? ZERO_DEC.subtract(raw) : raw
      const currency = isCurrency(item.currency) ? item.currency : null

      results.push({
        sourceType: 'contract_amount_item',
        sourceId: item.id,
        direction,
        ownEntityId: item.own_entity_id,
        partyId: item.party_id,
        customerTitleId: item.customer_title_id,
        currency,
        legalContractId: item.contract_id,
        folioContractId: item.folio_contract_id,
        dealId: item.deal_id,
        ownerAuthUserId: item.owner_auth_user_id,
        sourceDate: toDateStr(item.occurred_on),
        dueDate: toDateStr(item.expected_settlement_date),
        dueDateBasis: item.expected_settlement_date ? 'contract_amount_expected_date' : null,
        reference: item.reason || item.id.slice(0, 8),
        productName: '合同增减项',
        billableAmount: item.own_entity_id && currency ? signed.toString(2) : null,
        taxExclusiveAmount: null,
        taxAmount: null,
        taxBasis: 'tax_inclusive',
        taxRate: null,
        settledQuantity: null,
        quantityUnit: null,
        unitPrice: null,
        valuationStatus: !item.own_entity_id ? 'pending_own_entity' : !currency ? 'pending_currency' : 'ready',
        valuationNote: !item.own_entity_id ? '合同缺少我方主体，待补齐' : null,
        pactaFulfillmentLineId: null,
        pactaVehicleGroupId: null,
        pactaDispatchBatchId: null,
        legacySettlementConflict: false,
        legacySettlementPeriodId: null,
      })
    }
  }

  return results.filter((row) => {
    if (filter.direction && row.direction !== filter.direction) return false
    if (filter.sourceType && row.sourceType !== filter.sourceType) return false
    if (filter.ownEntityId && row.ownEntityId !== filter.ownEntityId) return false
    if (filter.partyId && row.partyId !== filter.partyId) return false
    if (filter.currency && row.currency !== filter.currency) return false
    return true
  })
}
