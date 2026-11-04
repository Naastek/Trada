import { dateOnly, daysBetween } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import {
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel
} from '../customerPlan/customerPlanService.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { feishuInventoriesSql } from '../feishuSheets/feishuSourceSql.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import {
  clipPlanRowsToInventoryBaselines,
  hasUsableInventoryBaselineDate
} from './inspectionMatrixModel.js'
import { acceptedProductIdsForCustomers, addListFilter, observationDate, parseFilterList, parsePlanScenario, requiredDate, savedPlanShares } from './inspectionShared.js'

type FullMatrixDetailOrderRow = {
  id: string
  customer_id: string
  customer_name: string
  outbound_date: unknown
  qty_ton: string
  box_qty: number
  status: string
  source: string
  remark: string | null
  created_at: unknown
}

type FullMatrixDetailInventoryRow = {
  id: string
  on_hand_qty_ton: string
  balance_date: unknown
  update_source: string
  update_time: unknown
  status: string
}

type FullMatrixDetailShipmentRow = {
  id: string
  shipment_code: string
  quantity_ton: string
  eta: unknown
  expected_warehouse_date: unknown
  expected_available_date: unknown
  inbound_date: unknown
  status: string
  remark: string | null
  updated_at: unknown
}

async function canSeeProductForCustomers(pool: Queryable, productId: string, customerIds: string[]) {
  if (customerIds.length === 0) return true
  const scopedProductIds = await acceptedProductIdsForCustomers(pool, customerIds)
  return scopedProductIds.includes(productId)
}

function requiredText(value: unknown, label: string) {
  const text = String(value ?? '').trim()
  if (!text) {
    badRequest(`请选择${label}`)
  }
  return text
}

export async function getFullMatrixDetail(pool: Queryable, query: Record<string, unknown>) {
  const customerId = query.customerId ? String(query.customerId) : null
  const customerIds = parseFilterList(query.customerIds)
  const productId = requiredText(query.productId, '产品')
  const warehouseId = requiredText(query.warehouseId, '大仓')
  const from = requiredDate(query.from, '开始日期')
  const to = requiredDate(query.to, '结束日期')
  const planModel = parsePlanModel(query.planModel)
  const today = observationDate(query.today)
  parsePlanScenario(query.planScenario)

  if (daysBetween(from, to) < 0) {
    badRequest('结束日期不能早于开始日期')
  }

  if (customerId) {
    const binding = await pool.query(
      `select 1
       from product_customer_bindings
       where customer_id = $1 and product_id = $2`,
      [customerId, productId],
    )
    if (binding.rowCount === 0) {
      badRequest('该客户未供应该产品')
    }
  } else if (!(await canSeeProductForCustomers(pool, productId, customerIds))) {
    badRequest('该客户未供应该产品')
  }

  const scopedCustomerIds = customerId ? [customerId] : customerIds
  const sourceKeys = await loadCurrentFeishuSourceKeys(pool)
  const orderParams: unknown[] = [productId, warehouseId, from, to, sourceKeys.orders]
  const orderFilters: string[] = []
  addListFilter(orderParams, orderFilters, 'ap.customer_id', scopedCustomerIds)
  const customerFilterClause = orderFilters.length ? `and ${orderFilters.join(' and ')}` : ''
  const orders = await pool.query<FullMatrixDetailOrderRow>(
    `select ap.id, ap.customer_id, c.customer_name, to_char(ap.outbound_date, 'YYYY-MM-DD') as outbound_date, ap.qty_ton, ap.box_qty,
            ap.status, ap.source, ap.remark, ap.created_at
     from actual_pickups ap
     join customers c on c.id = ap.customer_id
     join product_customer_bindings pcb on pcb.customer_id = ap.customer_id and pcb.product_id = ap.product_id
     where ap.product_id = $1
       and ap.warehouse_id = $2
       and ap.status = 'posted' and ap.source = $5 and ap.feishu_record_id is not null
       and ap.outbound_date >= $3
       and ap.outbound_date <= $4
       ${customerFilterClause}
     order by ap.outbound_date, c.customer_name, ap.created_at, ap.id`,
    orderParams,
  )

  const inventories = await pool.query<FullMatrixDetailInventoryRow>(
    `select id, on_hand_qty_ton, to_char(balance_date, 'YYYY-MM-DD') as balance_date, update_source, update_time, status
     from ${feishuInventoriesSql()} inventories
     where product_id = $1
       and warehouse_id = $2
       and status = 'normal'
     order by update_time desc, id`,
    [productId, warehouseId],
  )
  const balanceDate = inventories.rows
    .map((row) => row.balance_date ? dateOnly(row.balance_date) : null)
    .find((date): date is string => hasUsableInventoryBaselineDate(date, today)) ?? null
  const planRows = clipPlanRowsToInventoryBaselines(await listPlanSupplyInputs(pool, {
    // Remaining plans start at the business date; physical D+1 only clips output.
    today,
    customerId: customerId ?? undefined,
    productId,
    warehouseId,
    validOnly: true,
  }), new Map([[`${warehouseId}::${productId}`, balanceDate]]), today)
    .filter((row) => !customerIds.length || customerIds.includes(row.customerId))
  const planRowsBySplit = new Map(planRows.map((row) => [row.splitId, row]))
  const plans = expandPlanSupplyDemands(planRows, planModel).flatMap((point) => {
    if (point.demandDate < from || point.demandDate > to) return []
    const row = planRowsBySplit.get(point.splitId)
    if (!row) return []
    const scenarioShares = savedPlanShares(point.bufferedQtyTon)
    return [{
      splitId: row.splitId,
      planId: row.planId,
      planModel,
      customerId: row.customerId,
      customerName: row.customerName ?? row.customerId,
      warehouseId: row.warehouseId,
      productId: row.productId,
      planStartDate: row.planStartDate,
      planEndDate: row.planEndDate,
      lifecycleStatus: row.lifecycleStatus,
      remainingStartDate: row.remainingStartDate,
      remainingEndDate: row.remainingEndDate,
      periodStart: point.demandDate,
      periodEnd: point.demandDate,
      periodPlannedQtyTon: toFixedTon(scenarioShares.plannedQty),
      periodBufferedQtyTon: toFixedTon(scenarioShares.bufferedQty),
      splitQtyTon: toFixedTon(row.splitQtyTon),
      bufferedQtyTon: toFixedTon(row.bufferedQtyTon),
    }]
  })

  const shipments = await pool.query<FullMatrixDetailShipmentRow>(
    `select id, shipment_code, quantity_ton, to_char(eta, 'YYYY-MM-DD') as eta,
            to_char(expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(expected_available_date, 'YYYY-MM-DD') as expected_available_date,
            to_char(coalesce(expected_warehouse_date, expected_available_date), 'YYYY-MM-DD') as inbound_date,
            status, remark, updated_at
     from ${weeklyShipmentSupplySql()} shipments
     where product_id = $1
       and target_warehouse_id = $2
       and status not in ('cancelled', 'deleted')
       and coalesce(expected_warehouse_date, expected_available_date) >= $3
       and coalesce(expected_warehouse_date, expected_available_date) <= $4
     order by coalesce(expected_warehouse_date, expected_available_date), shipment_code, id`,
    [productId, warehouseId, from, to],
  )

  return {
    context: {
      customerId,
      customerIds: scopedCustomerIds,
      productId,
      warehouseId,
      from,
      to,
      today,
      planModel,
      planModelLabel: planModelLabel(planModel),
      planScenario: {},
    },
    orders: orders.rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      outboundDate: dateOnly(row.outbound_date),
      qtyTon: toFixedTon(toNumber(row.qty_ton)),
      boxQty: Number(row.box_qty),
      status: row.status,
      source: row.source,
      remark: row.remark,
      createdAt: row.created_at,
    })),
    plans,
    inventories: inventories.rows.map((row) => ({
      id: row.id,
      onHandQtyTon: toFixedTon(toNumber(row.on_hand_qty_ton)),
      balanceDate: row.balance_date ? dateOnly(row.balance_date) : null,
      updateSource: row.update_source,
      updateTime: row.update_time,
      status: row.status,
    })),
    shipments: shipments.rows.map((row) => ({
      id: row.id,
      shipmentCode: row.shipment_code,
      inboundDate: dateOnly(row.inbound_date),
      quantityTon: toFixedTon(toNumber(row.quantity_ton)),
      eta: row.eta ? dateOnly(row.eta) : null,
      expectedWarehouseDate: row.expected_warehouse_date ? dateOnly(row.expected_warehouse_date) : null,
      expectedAvailableDate: dateOnly(row.expected_available_date),
      status: row.status,
      remark: row.remark,
      updatedAt: row.updated_at,
    })),
  }
}
