import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { safeCoreTableColumns } from '@trada/core-db/folio-read'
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
  | 'pending_party'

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
  /** Linked legacy freight_order ID when this other_cost_item was migrated from freight_orders */
  legacyFreightOrderId?: string | null
  /** P1-1: True when this source already belongs to a legacy confirmed/under_review settlement_period */
  legacySettlementConflict: boolean
  legacySettlementPeriodId: string | null
}

/**
 * Transaction-safe schema introspection helper using `pg_catalog` (fallback `information_schema`).
 * Works identically on real PostgreSQL 16+ (including cross-schema `pacta.*` tables) AND pg-mem,
 * while NEVER issuing failing SQL probes inside a PostgreSQL transaction (prevents 25P02 aborted TX).
 */
export async function getTableColumns(
  client: Queryable,
  schema: string,
  table: string,
): Promise<Set<string>> {
  return safeCoreTableColumns(client, schema, table)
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
}

interface ExecutionBasisRow {
  id: string
  contract_revision_id: string | null
  quantity: string | null
  quantity_unit: string | null
}

interface PriceIntervalRow {
  id: string
  basis_id: string
  contract_revision_id: string | null
  currency: string | null
  pricing_mode: string | null
  unit_price: string | null
  total_amount: string | null
  tax_basis: string | null
  tax_rate: string | null
  payment_days: number | null
}

interface ContractRevisionPricingRow {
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
  pacta_purchase_allocation_id: string | null
  pacta_sale_allocation_id: string | null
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
  pacta_receipt_status: string | null
  pacta_received_box_qty: string | number | null
  pacta_pickup_box_qty: string | number | null
  pacta_sale_received_box_qty: string | number | null
  pacta_purchase_pickup_box_qty: string | number | null
  pacta_purchase_received_box_qty: string | number | null
}

function resolveExecutionSplitBoxQty(
  siblings: ExecutionRow[],
  targetExec: ExecutionRow,
  liveParentRaw: string | number | null | undefined,
  readStored: (row: ExecutionRow) => string | number | null | undefined,
): DecimalValue | null {
  if (siblings.length <= 1) {
    return parseOptionalDec(liveParentRaw ?? readStored(targetExec), { nonNegative: true })
  }
  const liveParent = parseOptionalDec(liveParentRaw, { nonNegative: true })
  if (liveParent === null) {
    return null
  }
  const storedList = siblings.map((s) => parseOptionalDec(readStored(s), { nonNegative: true }))
  if (storedList.every((v): v is DecimalValue => v !== null)) {
    const storedSumUnits = storedList.reduce((acc, v) => acc + v.units, 0n)
    if (storedSumUnits === liveParent.units) {
      const idx = siblings.findIndex((s) => s.id === targetExec.id)
      return idx >= 0 ? storedList[idx]! : null
    }
  }
  // Live parent quantity changed since last sync: distribute across sibling executions with exact sum conservation.
  const sorted = [...siblings].sort((a, b) => a.id.localeCompare(b.id))
  const weights = sorted.map((s) => {
    const w =
      parseOptionalDec(s.pickup_quantity ?? s.ordered_quantity ?? s.quantity, { nonNegative: true })?.units ?? 0n
    return w > 0n ? w : 1n
  })
  const totalWeight = weights.reduce((acc, w) => acc + w, 0n)
  if (totalWeight <= 0n) return DecimalValue.fromUnits(0n)
  let allocated = 0n
  for (let i = 0; i < sorted.length; i++) {
    const row = sorted[i]!
    const shareUnits =
      i === sorted.length - 1
        ? liveParent.units - allocated
        : (liveParent.units * weights[i]!) / totalWeight
    allocated += shareUnits
    if (row.id === targetExec.id) {
      return DecimalValue.fromUnits(shareUnits)
    }
  }
  return null
}

function evaluateExecutionSide(input: {
  exec: ExecutionRow
  direction: ArApDirection
  contract: ContractPricingRow
  contractLine: ContractLinePricingRow | null
  basis: ExecutionBasisRow | null
  interval: PriceIntervalRow | null
  revision: ContractRevisionPricingRow | null
  legacyConflictPeriodId: string | null
  splitSiblings: ExecutionRow[]
}): BillableSourceValuation {
  const { exec, direction, contract, contractLine, basis, interval, revision, legacyConflictPeriodId, splitSiblings } = input
  const sourceType: ArApSourceType = direction === 'receivable' ? 'execution_sale' : 'execution_purchase'

  const ownEntityId = revision?.own_entity_id ?? contract.own_entity_id ?? null
  const partyId = revision?.party_id ?? contract.party_id ?? null
  const customerTitleId = revision?.customer_title_id ?? contract.customer_title_id ?? null

  // Real schema hierarchy: price_intervals -> legal_contract_revisions -> legal_contracts
  // (contract_lines and execution_bases do NOT have a currency column; execution_bases does NOT have tax/payment_days columns)
  const currencyRaw = interval?.currency ?? revision?.currency ?? contract.currency ?? null
  const currency = isCurrency(currencyRaw) ? currencyRaw : null
  const taxBasisRaw = interval?.tax_basis ?? contractLine?.tax_basis ?? revision?.tax_basis ?? contract.tax_basis ?? null
  const taxBasis =
    taxBasisRaw === 'tax_inclusive' || taxBasisRaw === 'tax_exclusive' ? taxBasisRaw : null
  const taxRate = toDecStr(
    interval?.tax_rate ?? contractLine?.tax_rate ?? revision?.tax_rate ?? contract.tax_rate ?? null,
  )
  const paymentDays =
    interval?.payment_days ?? contractLine?.payment_days ?? revision?.payment_days ?? contract.payment_days ?? null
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

  // P0-2 & P1-1: Determine confirmed settlement quantity strictly by direction & live confirmation evidence.
  // When backed by Pacta (`pacta_fulfillment_line_id`), prefer live `pacta.fulfillment_lines` / `pacta.contract_allocations`
  // quantities read inside the shared `pacta:batch-lifecycle:<batchId>` lock so concurrent receipt corrections take effect immediately.
  let confirmedBoxQty: DecimalValue | null = null
  const isPactaBacked = Boolean(exec.pacta_fulfillment_line_id)
  const hasLivePactaReceipt = isPactaBacked && exec.pacta_receipt_status !== null
  const isReceiptConfirmed = hasLivePactaReceipt
    ? exec.pacta_receipt_status !== 'pending_receipt'
    : exec.settlement_qty_status === 'actual_received'

  if (direction === 'receivable') {
    if (isPactaBacked) {
      const liveReceivedRaw = hasLivePactaReceipt
        ? exec.pacta_sale_received_box_qty ?? exec.pacta_received_box_qty ?? exec.received_quantity
        : exec.received_quantity
      if (!isReceiptConfirmed || liveReceivedRaw === null || liveReceivedRaw === undefined) {
        return {
          ...base,
          valuationStatus: 'pending_receipt',
          valuationNote: '销售单尚在途未签收，缺少客户实收确认依据，暂不生成确认应收金额',
        }
      }
      confirmedBoxQty = resolveExecutionSplitBoxQty(
        splitSiblings,
        exec,
        liveReceivedRaw,
        (row) => row.received_quantity,
      )
    } else {
      confirmedBoxQty = parseOptionalDec(exec.received_quantity ?? exec.quantity, { nonNegative: true })
    }
  } else {
    // Payable (purchase side)
    if (isPactaBacked) {
      const livePickupRaw = hasLivePactaReceipt
        ? exec.pacta_purchase_pickup_box_qty ?? exec.pacta_pickup_box_qty ?? exec.pickup_quantity
        : exec.pickup_quantity
      const liveReceivedRaw = hasLivePactaReceipt
        ? exec.pacta_purchase_received_box_qty ?? exec.pacta_received_box_qty ?? exec.received_quantity
        : exec.received_quantity
      const pickupQty = resolveExecutionSplitBoxQty(
        splitSiblings,
        exec,
        livePickupRaw,
        (row) => row.pickup_quantity ?? row.ordered_quantity,
      )
      const receivedQty = resolveExecutionSplitBoxQty(
        splitSiblings,
        exec,
        liveReceivedRaw,
        (row) => row.received_quantity,
      )
      const purchaseBasis = contract.quota_deduction_basis ?? 'auto_direction'

      const isDamagedLoss =
        exec.pacta_receipt_status === 'partial_receipt' || exec.pacta_return_disposition === 'damaged_loss'
      if (isReceiptConfirmed && isDamagedLoss) {
        confirmedBoxQty = pickupQty
      } else if (isReceiptConfirmed && exec.pacta_return_disposition === 'reusable') {
        confirmedBoxQty = receivedQty
      } else if (purchaseBasis === 'received') {
        if (!isReceiptConfirmed || receivedQty === null) {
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
 * P0-2: Evaluates all live billable AR/AP sources directly from real migrated schema tables
 * (contract versions, price intervals, live Pacta receipt quantities, tax basis/rate, freight orders,
 * and contract amount items) — NEVER reading `profit_snapshots` and NEVER swallowing schema SQL errors.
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

  const execCols = await getTableColumns(client, 'public', 'executions')
  const pactaLineCols = await getTableColumns(client, 'pacta', 'fulfillment_lines')
  const pactaAllocCols = await getTableColumns(client, 'pacta', 'contract_allocations')
  const hasSoftDeleteExec = execCols.has('deleted_at')
  const hasPactaLines = pactaLineCols.has('dispatch_batch_id') && pactaLineCols.has('return_disposition')
  const hasPactaAllocs =
    hasPactaLines &&
    execCols.has('pacta_sale_allocation_id') &&
    execCols.has('pacta_purchase_allocation_id') &&
    pactaAllocCols.has('allocated_received_box_qty') &&
    pactaAllocCols.has('allocated_pickup_box_qty')

  // Track executions linked to variance_resolved_amount_item_id so we ONLY skip contract_amount_items
  // whose reduction is ALREADY reflected by execution received quantity (never skipping carrier claims,
  // increase_receivable, or damaged_loss / partial_receipt supplier deductions!).
  const varianceReflectedExecByItemId = new Map<
    string,
    {
      saleContractId: string | null
      purchaseContractId: string | null
      purchaseSettledByReceived: boolean
    }
  >()

  // 1. Executions -> execution_sale (receivable) & execution_purchase (payable)
  const needExecutions =
    !filter.sourceType ||
    filter.sourceType === 'execution_sale' ||
    filter.sourceType === 'execution_purchase' ||
    filter.sourceType === 'contract_amount_item'

  if (needExecutions && execCols.size > 0) {
    const execRows = (
      await client.query<QueryResultRow & ExecutionRow>(
        `SELECT e.id, e.deal_id, e.purchase_contract_id, e.sale_contract_id,
                e.purchase_contract_revision_id, e.sale_contract_revision_id,
                e.purchase_execution_basis_id, e.sale_execution_basis_id,
                e.purchase_price_interval_id, e.sale_price_interval_id,
                e.purchase_contract_line_id, e.sale_contract_line_id,
                e.pacta_fulfillment_line_id,
                ${execCols.has('pacta_purchase_allocation_id') ? 'e.pacta_purchase_allocation_id' : 'NULL AS pacta_purchase_allocation_id'},
                ${execCols.has('pacta_sale_allocation_id') ? 'e.pacta_sale_allocation_id' : 'NULL AS pacta_sale_allocation_id'},
                e.pacta_vehicle_group_id,
                e.pacta_batch_code, e.pacta_vehicle_group_code,
                e.product_id, p.name AS product_name,
                e.ordered_quantity, e.pickup_quantity, e.received_quantity,
                e.quantity_unit, e.unit_weight_kg, e.settlement_qty_status,
                e.execution_date, e.actual_received_date, e.pickup_date,
                e.quantity, e.reference, e.variance_resolved_amount_item_id,
                ${
                  hasPactaLines
                    ? `fl.return_disposition AS pacta_return_disposition,
                       fl.dispatch_batch_id AS pacta_dispatch_batch_id,
                       fl.receipt_status AS pacta_receipt_status,
                       fl.received_box_qty AS pacta_received_box_qty,
                       fl.pickup_box_qty AS pacta_pickup_box_qty`
                    : `NULL AS pacta_return_disposition,
                       NULL AS pacta_dispatch_batch_id,
                       NULL AS pacta_receipt_status,
                       NULL AS pacta_received_box_qty,
                       NULL AS pacta_pickup_box_qty`
                },
                ${
                  hasPactaAllocs
                    ? `psa.allocated_received_box_qty AS pacta_sale_received_box_qty,
                       ppa.allocated_pickup_box_qty AS pacta_purchase_pickup_box_qty,
                       ppa.allocated_received_box_qty AS pacta_purchase_received_box_qty`
                    : `NULL AS pacta_sale_received_box_qty,
                       NULL AS pacta_purchase_pickup_box_qty,
                       NULL AS pacta_purchase_received_box_qty`
                }
         FROM executions e
         LEFT JOIN products p ON p.id = e.product_id
         ${hasPactaLines ? 'LEFT JOIN pacta.fulfillment_lines fl ON fl.id = e.pacta_fulfillment_line_id' : ''}
         ${hasPactaAllocs ? 'LEFT JOIN pacta.contract_allocations psa ON psa.id = e.pacta_sale_allocation_id' : ''}
         ${hasPactaAllocs ? 'LEFT JOIN pacta.contract_allocations ppa ON ppa.id = e.pacta_purchase_allocation_id' : ''}
         ${hasSoftDeleteExec ? 'WHERE e.deleted_at IS NULL' : ''}`,
      )
    ).rows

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

    for (const e of execRows) {
      if (!e.variance_resolved_amount_item_id) continue
      const isDamagedLoss =
        e.pacta_receipt_status === 'partial_receipt' || e.pacta_return_disposition === 'damaged_loss'
      const purchaseContract = e.purchase_contract_id ? contractMap.get(e.purchase_contract_id) : undefined
      const purchaseBasis = purchaseContract?.quota_deduction_basis ?? 'auto_direction'
      const purchaseSettledByReceived =
        !isDamagedLoss && (e.pacta_return_disposition === 'reusable' || purchaseBasis === 'received')
      varianceReflectedExecByItemId.set(e.variance_resolved_amount_item_id, {
        saleContractId: e.sale_contract_id,
        purchaseContractId: e.purchase_contract_id,
        purchaseSettledByReceived,
      })
    }

    const revCols = await getTableColumns(client, 'public', 'legal_contract_revisions')
    const revisionRows =
      revCols.size > 0
        ? (
            await client.query<QueryResultRow & ContractRevisionPricingRow>(
              `SELECT id, own_entity_id, party_id, customer_title_id, currency,
                      pricing_mode, unit_price, total_amount, quantity, quantity_unit,
                      tax_basis, tax_rate, payment_days
               FROM legal_contract_revisions`,
            )
          ).rows
        : []
    const revisionMap = new Map(revisionRows.map((r) => [r.id, r]))

    const lineCols = await getTableColumns(client, 'public', 'contract_lines')
    const lineRows =
      lineCols.size > 0
        ? (
            await client.query<QueryResultRow & ContractLinePricingRow>(
              `SELECT id, contract_id, unit_price, total_amount, quantity, quantity_unit,
                      pricing_mode, tax_basis, tax_rate, payment_days
               FROM contract_lines`,
            )
          ).rows
        : []
    const lineMap = new Map(lineRows.map((l) => [l.id, l]))

    const basisCols = await getTableColumns(client, 'public', 'execution_bases')
    const basisRows =
      basisCols.size > 0
        ? (
            await client.query<QueryResultRow & ExecutionBasisRow>(
              `SELECT id, contract_revision_id, quantity, quantity_unit
               FROM execution_bases`,
            )
          ).rows
        : []
    const basisMap = new Map(basisRows.map((b) => [b.id, b]))

    const intervalCols = await getTableColumns(client, 'public', 'price_intervals')
    const intervalRows =
      intervalCols.size > 0
        ? (
            await client.query<QueryResultRow & PriceIntervalRow>(
              `SELECT id, basis_id, contract_revision_id, currency, pricing_mode,
                      unit_price, total_amount, tax_basis, tax_rate, payment_days
               FROM price_intervals`,
            )
          ).rows
        : []
    const intervalMap = new Map(intervalRows.map((i) => [i.id, i]))

    // P1-1: Legacy settlement_periods conflict lookup using REAL schema direction values ('receivable' | 'payable')
    const legacyLineConflict = new Map<string, string>()
    const spCols = await getTableColumns(client, 'public', 'settlement_periods')
    const slCols = await getTableColumns(client, 'public', 'settlement_lines')
    const legacyPeriods =
      spCols.size > 0
        ? (
            await client.query<
              QueryResultRow & {
                id: string
                direction: string
                legal_contract_id: string | null
                period_start: Date | string
                period_end: Date | string
              }
            >(
              `SELECT id, direction, legal_contract_id, period_start, period_end
               FROM settlement_periods
               WHERE status IN ('confirmed', 'under_review')`,
            )
          ).rows
        : []

    const legacyLineRows =
      spCols.size > 0 && slCols.size > 0
        ? (
            await client.query<QueryResultRow & { execution_id: string; direction: string; period_id: string }>(
              `SELECT sl.execution_id, sp.direction, sp.id AS period_id
               FROM settlement_lines sl
               JOIN settlement_revisions sr ON sr.id = sl.revision_id
               JOIN settlement_periods sp ON sp.id = sr.period_id
               WHERE sp.status IN ('confirmed', 'under_review')`,
            )
          ).rows
        : []

    for (const row of legacyLineRows) {
      if (row.direction === 'receivable' || row.direction === 'payable') {
        legacyLineConflict.set(`${row.direction}:${row.execution_id}`, row.period_id)
      }
    }

    const findLegacyPeriodConflict = (
      execId: string,
      contractId: string,
      direction: ArApDirection,
      execDate: string | null,
    ) => {
      const direct = legacyLineConflict.get(`${direction}:${execId}`)
      if (direct) return direct
      if (!execDate) return null
      for (const sp of legacyPeriods) {
        if (sp.legal_contract_id === contractId && sp.direction === direction) {
          const ps = toDateStr(sp.period_start)
          const pe = toDateStr(sp.period_end)
          if (ps && pe && execDate >= ps && execDate <= pe) return sp.id
        }
      }
      return null
    }

    // P0 #6: Group executions sharing a parent sale/purchase allocation (MxN splits: 1-purchase-N-sales or N-purchases-1-sale)
    // so each execution is valued strictly on its split share, NEVER doubling parent allocation/line totals!
    const saleSplitSiblingsByKey = new Map<string, ExecutionRow[]>()
    const purchaseSplitSiblingsByKey = new Map<string, ExecutionRow[]>()
    for (const row of execRows) {
      if (row.sale_contract_id && row.pacta_fulfillment_line_id) {
        const sKey = row.pacta_sale_allocation_id
          ? `sa:${row.pacta_sale_allocation_id}`
          : `fl-s:${row.pacta_fulfillment_line_id}`
        const list = saleSplitSiblingsByKey.get(sKey) ?? []
        list.push(row)
        saleSplitSiblingsByKey.set(sKey, list)
      }
      if (row.purchase_contract_id && row.pacta_fulfillment_line_id) {
        const pKey = row.pacta_purchase_allocation_id
          ? `pa:${row.pacta_purchase_allocation_id}`
          : `fl-p:${row.pacta_fulfillment_line_id}`
        const list = purchaseSplitSiblingsByKey.get(pKey) ?? []
        list.push(row)
        purchaseSplitSiblingsByKey.set(pKey, list)
      }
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
          const saleInterval = exec.sale_price_interval_id ? intervalMap.get(exec.sale_price_interval_id) ?? null : null
          const saleBasis = exec.sale_execution_basis_id
            ? basisMap.get(exec.sale_execution_basis_id) ?? null
            : saleInterval?.basis_id
              ? basisMap.get(saleInterval.basis_id) ?? null
              : null
          const saleRevisionId =
            exec.sale_contract_revision_id ?? saleInterval?.contract_revision_id ?? saleBasis?.contract_revision_id ?? null
          const saleSplitKey = exec.pacta_fulfillment_line_id
            ? exec.pacta_sale_allocation_id
              ? `sa:${exec.pacta_sale_allocation_id}`
              : `fl-s:${exec.pacta_fulfillment_line_id}`
            : null
          const val = evaluateExecutionSide({
            exec,
            direction: 'receivable',
            contract: saleContract,
            contractLine: exec.sale_contract_line_id ? lineMap.get(exec.sale_contract_line_id) ?? null : null,
            basis: saleBasis,
            interval: saleInterval,
            revision: saleRevisionId ? revisionMap.get(saleRevisionId) ?? null : null,
            legacyConflictPeriodId: findLegacyPeriodConflict(exec.id, saleContract.contract_id, 'receivable', execDateStr),
            splitSiblings: saleSplitKey ? (saleSplitSiblingsByKey.get(saleSplitKey) ?? [exec]) : [exec],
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
          const purchaseInterval = exec.purchase_price_interval_id
            ? intervalMap.get(exec.purchase_price_interval_id) ?? null
            : null
          const purchaseBasis = exec.purchase_execution_basis_id
            ? basisMap.get(exec.purchase_execution_basis_id) ?? null
            : purchaseInterval?.basis_id
              ? basisMap.get(purchaseInterval.basis_id) ?? null
              : null
          const purchaseRevisionId =
            exec.purchase_contract_revision_id ??
            purchaseInterval?.contract_revision_id ??
            purchaseBasis?.contract_revision_id ??
            null
          const purchaseSplitKey = exec.pacta_fulfillment_line_id
            ? exec.pacta_purchase_allocation_id
              ? `pa:${exec.pacta_purchase_allocation_id}`
              : `fl-p:${exec.pacta_fulfillment_line_id}`
            : null
          const val = evaluateExecutionSide({
            exec,
            direction: 'payable',
            contract: purchaseContract,
            contractLine: exec.purchase_contract_line_id ? lineMap.get(exec.purchase_contract_line_id) ?? null : null,
            basis: purchaseBasis,
            interval: purchaseInterval,
            revision: purchaseRevisionId ? revisionMap.get(purchaseRevisionId) ?? null : null,
            legacyConflictPeriodId: findLegacyPeriodConflict(exec.id, purchaseContract.contract_id, 'payable', execDateStr),
            splitSiblings: purchaseSplitKey ? (purchaseSplitSiblingsByKey.get(purchaseSplitKey) ?? [exec]) : [exec],
          })
          results.push(val)
        }
      }
    }
  }

  // Track legacy freight_orders already migrated to unified other_cost_items so they never appear twice
  const migratedFreightOrderIds = new Set<string>()
  const ociColsPre = await getTableColumns(client, 'public', 'other_cost_items')
  if (ociColsPre.has('legacy_freight_order_id')) {
    const migratedRows = (
      await client.query<QueryResultRow & { legacy_freight_order_id: string }>(
        `SELECT legacy_freight_order_id
         FROM other_cost_items
         WHERE legacy_freight_order_id IS NOT NULL
           ${ociColsPre.has('deleted_at') ? 'AND deleted_at IS NULL' : ''}`,
      )
    ).rows
    for (const r of migratedRows) migratedFreightOrderIds.add(String(r.legacy_freight_order_id))
  }

  // 2. Legacy Freight orders (payable to carrier_party_id when borne_by = 'company' AND not yet migrated to other_cost_items)
  if (
    (!filter.direction || filter.direction === 'payable') &&
    (!filter.sourceType || filter.sourceType === 'freight_order')
  ) {
    const freightCols = await getTableColumns(client, 'public', 'freight_orders')
    if (freightCols.size > 0) {
      const hasSoftDeleteFreight = freightCols.has('deleted_at')
      const pactaVgCols = await getTableColumns(client, 'pacta', 'vehicle_groups')
      const hasPactaVg = pactaVgCols.has('dispatch_batch_id')
      const freightRows = (
        await client.query<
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
      ).rows

      const freightMeta = new Map<string, { ownEntityIds: Set<string>; dealId: string | null; ownerAuthUserId: string | null }>()
      const faCols = await getTableColumns(client, 'public', 'freight_allocations')
      const allocRows =
        faCols.size > 0
          ? (
              await client.query<
                QueryResultRow & {
                  freight_order_id: string
                  own_entity_id: string | null
                  deal_id: string | null
                  owner_auth_user_id: string | null
                }
              >(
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
            ).rows
          : []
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
        // Hard Constraint #3: Migrated freight orders ALWAYS resolve live valuation from unified `other_cost_items`
        if (migratedFreightOrderIds.has(fo.id)) continue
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
  }

  // 2B. Unified Business Costs (`other_cost_items`, payable to payee_party_id when borne_by = 'company')
  // Policy A-1 & A-3 & Hard Constraint #3: Both estimated and actual company-borne expenses enter the payable pool;
  // also resolves migrated `freight_order` queries onto live unified cost valuations without mutating legacy keys.
  if (
    (!filter.direction || filter.direction === 'payable') &&
    (!filter.sourceType || filter.sourceType === 'other_cost_item' || filter.sourceType === 'freight_order')
  ) {
    const ociCols = ociColsPre
    if (ociCols.size > 0 && ociCols.has('borne_by')) {
      const hasDeleted = ociCols.has('deleted_at')
      const hasOrderAllocs = (await getTableColumns(client, 'public', 'other_cost_order_allocations')).size > 0
      const costRows = (
        await client.query<
          QueryResultRow & {
            id: string
            code?: string | null
            reference_no?: string | null
            deal_id: string | null
            contract_id: string | null
            cost_type: string
            label: string
            currency: string
            borne_by: string
            own_entity_id: string | null
            payee_party_id: string | null
            expected_payment_date: Date | string | null
            legacy_freight_order_id: string | null
            legacy_vehicle_group_id: string | null
            created_at: Date | string
            contract_own_entity_id: string | null
            folio_contract_id: string | null
            owner_auth_user_id: string | null
          }
        >(
          `SELECT oci.id,
                  ${ociCols.has('code') ? 'oci.code' : 'NULL::text AS code'},
                  ${ociCols.has('reference_no') ? 'oci.reference_no' : 'NULL::text AS reference_no'},
                  oci.deal_id, oci.contract_id, oci.cost_type, oci.label, oci.currency,
                  oci.borne_by, oci.own_entity_id, oci.payee_party_id,
                  oci.expected_payment_date,
                  ${ociCols.has('legacy_freight_order_id') ? 'oci.legacy_freight_order_id' : 'NULL::text AS legacy_freight_order_id'},
                  ${ociCols.has('legacy_vehicle_group_id') ? 'oci.legacy_vehicle_group_id' : 'NULL::text AS legacy_vehicle_group_id'},
                  oci.created_at,
                  lc.own_entity_id AS contract_own_entity_id,
                  lc.folio_contract_id,
                  COALESCE(td.owner_auth_user_id, lc.owner_auth_user_id) AS owner_auth_user_id
           FROM other_cost_items oci
           LEFT JOIN legal_contracts lc ON lc.id = oci.contract_id
           LEFT JOIN trade_deals td ON td.id = COALESCE(oci.deal_id, lc.deal_id)
           WHERE oci.borne_by = 'company' ${hasDeleted ? 'AND oci.deleted_at IS NULL' : ''}`,
        )
      ).rows

      if (costRows.length > 0) {
        const costIds = costRows.map((r) => r.id)
        const cPh = costIds.map((_, i) => `$${i + 1}`).join(', ')
        const entryRows = (
          await client.query<QueryResultRow & { cost_item_id: string; entry_type: string; amount: string; occurred_on: Date | string }>(
            `SELECT cost_item_id, entry_type, amount, occurred_on
             FROM other_cost_entries
             WHERE cost_item_id IN (${cPh})
             ORDER BY occurred_on DESC, created_at DESC`,
            costIds,
          )
        ).rows
        const effectiveByCost = new Map<string, DecimalValue>()
        const latestOccurredByCost = new Map<string, string>()
        for (const e of entryRows) {
          const cid = String(e.cost_item_id)
          const amt = roundToMoney(DecimalValue.parse(toDecStr(e.amount) ?? '0', { nonNegative: true }))
          const cur = effectiveByCost.get(cid) ?? ZERO_DEC
          effectiveByCost.set(cid, e.entry_type === 'offset' ? cur.subtract(amt) : cur.add(amt))
          if (!latestOccurredByCost.has(cid)) {
            const d = toDateStr(e.occurred_on)
            if (d) latestOccurredByCost.set(cid, d)
          }
        }

        const batchByCost = new Map<string, string | null>()
        const ownerByCostFromAlloc = new Map<string, string | null>()
        if (hasOrderAllocs) {
          const allocMetaRows = (
            await client.query<QueryResultRow & { cost_item_id: string; dispatch_batch_id: string | null; owner_auth_user_id: string | null }>(
              `SELECT oca.cost_item_id, oca.dispatch_batch_id,
                      COALESCE(td.owner_auth_user_id, sc.owner_auth_user_id, pc.owner_auth_user_id) AS owner_auth_user_id
               FROM other_cost_order_allocations oca
               LEFT JOIN executions e ON e.id = oca.legacy_execution_id
               LEFT JOIN trade_deals td ON td.id = e.deal_id
               LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
               LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
               WHERE oca.cost_item_id IN (${cPh})`,
              costIds,
            )
          ).rows
          for (const r of allocMetaRows) {
            if (!batchByCost.has(r.cost_item_id) && r.dispatch_batch_id) {
              batchByCost.set(r.cost_item_id, r.dispatch_batch_id)
            }
            if (!ownerByCostFromAlloc.has(r.cost_item_id) && r.owner_auth_user_id) {
              ownerByCostFromAlloc.set(r.cost_item_id, r.owner_auth_user_id)
            }
          }
        }

        for (const item of costRows) {
          if (filter.sourceType === 'freight_order') {
            if (!item.legacy_freight_order_id) continue
            if (filter.sourceIds && !filter.sourceIds.includes(item.legacy_freight_order_id)) continue
          } else if (filter.sourceIds && !filter.sourceIds.includes(item.id)) {
            continue
          }
          const effective = roundToMoney(effectiveByCost.get(item.id) ?? ZERO_DEC)
          if (effective.units <= 0n) continue
          const ownEntityId = item.own_entity_id ?? item.contract_own_entity_id ?? null
          const partyId = item.payee_party_id ?? null
          const currency = isCurrency(item.currency) ? item.currency : null
          const valuationStatus: BillableValuationStatus = !ownEntityId
            ? 'pending_own_entity'
            : !partyId
              ? 'pending_party'
              : !currency
                ? 'pending_currency'
                : 'ready'
          const valuationNote = !ownEntityId
            ? '业务费用缺少我方付款主体，待补齐后方可进入应付对账'
            : !partyId
              ? '业务费用缺少收款服务商，待补齐后方可进入应付对账'
              : !currency
                ? '业务费用缺少币种，待补齐'
                : null

          results.push({
            sourceType: 'other_cost_item',
            sourceId: item.id,
            direction: 'payable',
            ownEntityId,
            partyId,
            customerTitleId: null,
            currency,
            legalContractId: item.contract_id,
            folioContractId: item.folio_contract_id,
            dealId: item.deal_id,
            ownerAuthUserId: item.owner_auth_user_id ?? ownerByCostFromAlloc.get(item.id) ?? null,
            sourceDate: latestOccurredByCost.get(item.id) ?? toDateStr(item.created_at),
            dueDate: toDateStr(item.expected_payment_date),
            dueDateBasis: item.expected_payment_date ? 'business_cost_expected_payment_date' : null,
            reference: item.reference_no || item.code || item.label || item.id.slice(0, 8),
            productName: item.label || '业务费用',
            billableAmount: valuationStatus === 'ready' ? effective.toString(2) : null,
            taxExclusiveAmount: null,
            taxAmount: null,
            taxBasis: 'tax_inclusive',
            taxRate: null,
            settledQuantity: null,
            quantityUnit: null,
            unitPrice: null,
            valuationStatus,
            valuationNote,
            pactaFulfillmentLineId: null,
            pactaVehicleGroupId: item.legacy_vehicle_group_id ?? null,
            pactaDispatchBatchId: batchByCost.get(item.id) ?? null,
            legacyFreightOrderId: item.legacy_freight_order_id ?? null,
            legacySettlementConflict: false,
            legacySettlementPeriodId: null,
          })
        }
      }
    }
  }

  // 3. Contract amount items (contract adjustments & independent carrier/logistics damage claims)
  if (!filter.sourceType || filter.sourceType === 'contract_amount_item') {
    const itemCols = await getTableColumns(client, 'public', 'contract_amount_items')
    if (itemCols.size > 0) {
      const hasSoftDeleteItems = itemCols.has('deleted_at')
      const hasPartyCol = itemCols.has('party_id')
      const hasOwnEntityCol = itemCols.has('own_entity_id')
      const hasDealCol = itemCols.has('deal_id')
      const hasFulfillmentLineCol = itemCols.has('fulfillment_line_id')
      const hasCreatedByCol = itemCols.has('created_by_auth_user_id')
      const itemRows = (
        await client.query<
          QueryResultRow & {
            id: string
            contract_id: string | null
            folio_contract_id: string | null
            deal_id: string | null
            own_entity_id: string | null
            party_id: string | null
            customer_title_id: string | null
            owner_auth_user_id: string | null
            fulfillment_line_id: string | null
            financial_effect: string
            amount: string
            currency: string
            occurred_on: Date | string
            expected_payment_date: Date | string | null
            reason: string
            status: string
          }
        >(
          `SELECT cai.id,
                  cai.contract_id,
                  lc.folio_contract_id,
                  ${hasDealCol ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'} AS deal_id,
                  ${hasOwnEntityCol ? 'COALESCE(cai.own_entity_id, lc.own_entity_id)' : 'lc.own_entity_id'} AS own_entity_id,
                  ${hasPartyCol ? 'COALESCE(cai.party_id, lc.party_id)' : 'lc.party_id'} AS party_id,
                  lc.customer_title_id,
                  ${hasCreatedByCol ? 'COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id, cai.created_by_auth_user_id)' : 'COALESCE(lc.owner_auth_user_id, td.owner_auth_user_id)'} AS owner_auth_user_id,
                  ${hasFulfillmentLineCol ? 'cai.fulfillment_line_id' : 'NULL::text AS fulfillment_line_id'},
                  cai.financial_effect, cai.amount, cai.currency,
                  cai.occurred_on, cai.expected_payment_date, cai.reason, cai.status
           FROM contract_amount_items cai
           LEFT JOIN legal_contracts lc ON lc.id = cai.contract_id
           LEFT JOIN trade_deals td ON td.id = ${hasDealCol ? 'COALESCE(cai.deal_id, lc.deal_id)' : 'lc.deal_id'}
           ${hasSoftDeleteItems ? 'WHERE cai.deleted_at IS NULL' : ''}`,
        )
      ).rows

      for (const item of itemRows) {
        if (filter.sourceIds && !filter.sourceIds.includes(item.id)) continue
        // P0-2 anti-double-deduction: ONLY skip items whose reduction is already reflected by execution received qty:
        // - Sale `decrease_receivable` on the same sale contract
        // - Purchase `decrease_payable` on the same purchase contract ONLY when purchase was already settled by received qty
        // NEVER skip independent carrier claims (contract_id IS NULL), `increase_receivable`, `increase_payable`,
        // or `damaged_loss` / `partial_receipt` supplier deductions (where purchase payable stayed 100% pickup qty)!
        const reflectedExec = varianceReflectedExecByItemId.get(item.id)
        if (reflectedExec && item.contract_id !== null) {
          const alreadyReflectedSaleDecrease =
            item.financial_effect === 'decrease_receivable' && item.contract_id === reflectedExec.saleContractId
          const alreadyReflectedPurchaseDecrease =
            item.financial_effect === 'decrease_payable' &&
            item.contract_id === reflectedExec.purchaseContractId &&
            reflectedExec.purchaseSettledByReceived
          if (alreadyReflectedSaleDecrease || alreadyReflectedPurchaseDecrease) continue
        }

        const isReceivable =
          item.financial_effect === 'increase_receivable' || item.financial_effect === 'decrease_receivable'
        const direction: ArApDirection = isReceivable ? 'receivable' : 'payable'
        if (filter.direction && filter.direction !== direction) continue

        const isDecrease =
          item.financial_effect === 'decrease_receivable' || item.financial_effect === 'decrease_payable'
        const raw = roundToMoney(DecimalValue.parse(toDecStr(item.amount) ?? '0', { nonNegative: true }))
        const signed = isDecrease ? ZERO_DEC.subtract(raw) : raw
        const currency = isCurrency(item.currency) ? item.currency : null
        const valuationStatus: BillableValuationStatus = !item.own_entity_id
          ? 'pending_own_entity'
          : !item.party_id
            ? 'pending_party'
            : !currency
              ? 'pending_currency'
              : 'ready'
        const valuationNote = !item.own_entity_id
          ? item.contract_id
            ? '合同缺少我方主体，待补齐'
            : '物流索赔单缺少我方收款主体，待补齐'
          : !item.party_id
            ? '缺少往来方/物流承运商主体，待补齐'
            : !currency
              ? '缺少结算币种，待补齐'
              : null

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
          dueDate: toDateStr(item.expected_payment_date),
          dueDateBasis: item.expected_payment_date ? 'contract_amount_expected_date' : null,
          reference: item.reason || item.id.slice(0, 8),
          productName: item.contract_id ? '合同增减项' : '物流货损赔款',
          billableAmount: valuationStatus === 'ready' ? signed.toString(2) : null,
          taxExclusiveAmount: null,
          taxAmount: null,
          taxBasis: 'tax_inclusive',
          taxRate: null,
          settledQuantity: null,
          quantityUnit: null,
          unitPrice: null,
          valuationStatus,
          valuationNote,
          pactaFulfillmentLineId: item.fulfillment_line_id,
          pactaVehicleGroupId: null,
          pactaDispatchBatchId: null,
          legacySettlementConflict: false,
          legacySettlementPeriodId: null,
        })
      }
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
