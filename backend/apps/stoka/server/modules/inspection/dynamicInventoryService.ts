import { activeInventoriesSql, activeShipmentSnapshotsSql } from '../inventory/inventorySourceSql.js'
import { addDays, dateOnly, daysBetween, endOfIsoWeek, isDateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import {
  DEFAULT_PLAN_MODEL,
  expandPlanSupplyDemands,
  listPlanSupplyInputs,
  parsePlanModel,
  planModelLabel,
  type PlanModel,
} from '../customerPlan/customerPlanService.js'
import { listOrderCoverageInputs } from '../actualPickup/actualPickupService.js'
import { isPactaOrderSourceActive } from '../actualPickup/pactaOrderReader.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { shipmentSnapshotProductDate } from '../shipment/shipmentSnapshotDates.js'

const DYNAMIC_INVENTORY_DAYS = [30, 60, 90] as const
type DynamicInventoryDays = typeof DYNAMIC_INVENTORY_DAYS[number]

type ProductRow = { id: string; product_code: string; product_name: string }
type WarehouseRow = { id: string; warehouse_code: string; warehouse_name: string }
type InventoryRow = {
  id: string
  warehouse_id: string
  on_hand_qty_ton: string
  balance_date: unknown
  update_time: unknown
  created_at: unknown
}
type InboundRow = { id: string; shipment_code: string; warehouse_id: string; inbound_date: unknown; quantity_ton: string }
type OrderDetailRow = { id: string; customer_name: string }
type TransitSnapshotRow = { id: string; snapshot_date: unknown; sheet_sources: unknown; confirmed_at: unknown }

export type DynamicInventoryEvent = {
  type: 'inbound' | 'order' | 'plan'
  id: string
  label: string
  qtyTon: number
}

export type DynamicInventoryPoint = {
  date: string
  /** True only when this point is the inventory effective-date end-of-day baseline. */
  isInventoryBaseline: boolean
  openingQtyTon: number | null
  /** null means the current weekly transit snapshot is absent, not zero inbound. */
  inboundQtyTon: number | null
  orderQtyTon: number
  planQtyTon: number
  balanceQtyTon: number | null
  events: DynamicInventoryEvent[]
}

export type DynamicInventoryWarehouse = {
  warehouseId: string
  /** Stable display field for the dynamic-inventory UI. */
  name: string
  warehouseCode: string
  warehouseName: string
  inventoryDate: string | null
  inventoryUpdatedAt: string | null
  openingQtyTon: number | null
  projectionStartDate: string | null
  carriedInEstimate: boolean
  projectionNote: string | null
  rollforwardOpeningQtyTon: number | null
  rollforwardInboundQtyTon: number | null
  rollforwardOrderQtyTon: number | null
  rollforwardPlanQtyTon: number | null
  warning: string | null
  points: DynamicInventoryPoint[]
}

export type DynamicInventoryResult = {
  productId: string
  productCode: string
  productName: string
  from: string
  today: string
  to: string
  days: DynamicInventoryDays
  planModel: PlanModel
  planModelLabel: string
  generatedAt: string
  scoped: boolean
  scopeCustomerIds: string[]
  scopeWarning: string | null
  transitSnapshot: {
    id: string
    snapshotDate: string
    confirmedAt: string | null
    warning: string | null
  } | null
  transitWarning: string | null
  warehouses: DynamicInventoryWarehouse[]
}

export type DynamicInventoryQuery = {
  productId: string
  days?: DynamicInventoryDays
  planModel?: PlanModel
  /** Internal-only observation date for deterministic tests. Routes never forward a client value. */
  today?: string
  /** Customer filtering is resolved by the route after permission/scope checks. */
  customerIds?: string[]
}

function asTimestamp(value: unknown) {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
  }
  return null
}

function roundTon(value: number) {
  return Number(toFixedTon(value))
}

function requiredProductId(value: unknown) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > 128) {
    badRequest('产品标识不正确')
  }
  return value
}

function resolvedDays(value: unknown): DynamicInventoryDays {
  if (value === undefined) return 30
  if (!DYNAMIC_INVENTORY_DAYS.includes(value as DynamicInventoryDays)) {
    badRequest('days 仅支持 30、60 或 90')
  }
  return value as DynamicInventoryDays
}

export function dynamicInventoryBusinessDate(now = new Date()) {
  return stokaBusinessDate(now)
}

function resolvedToday(value: unknown) {
  const date = value === undefined ? dynamicInventoryBusinessDate() : dateOnly(value)
  if (!isDateOnly(date)) badRequest('观察日期格式不正确')
  return date
}

function addToMap(map: Map<string, number>, key: string, qty: number) {
  map.set(key, (map.get(key) ?? 0) + qty)
}

function addEvent(map: Map<string, DynamicInventoryEvent[]>, date: string, event: DynamicInventoryEvent) {
  map.set(date, [...(map.get(date) ?? []), event])
}

function compareEvent(left: DynamicInventoryEvent, right: DynamicInventoryEvent) {
  const rank: Record<DynamicInventoryEvent['type'], number> = { inbound: 0, order: 1, plan: 2 }
  return rank[left.type] - rank[right.type] || left.label.localeCompare(right.label) || left.id.localeCompare(right.id)
}

function roundedEvents(
  events: DynamicInventoryEvent[],
  totals: Record<DynamicInventoryEvent['type'], number>,
) {
  const rounded: DynamicInventoryEvent[] = []
  for (const type of ['inbound', 'order', 'plan'] as const) {
    const items = events.filter((event) => event.type === type).sort(compareEvent)
    let allocated = 0
    for (let index = 0; index < items.length; index += 1) {
      const event = items[index]
      const qtyTon = index === items.length - 1
        ? roundTon(totals[type] - allocated)
        : roundTon(event.qtyTon)
      allocated += qtyTon
      rounded.push({ ...event, qtyTon })
    }
  }
  return rounded.sort(compareEvent)
}

async function withReadSnapshot<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    // A single snapshot prevents the inventory baseline and its forecast inputs from crossing a concurrent import.
    await client.query('begin isolation level repeatable read read only')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

function planEventId(splitId: string, date: string, planModel: PlanModel) {
  return `${splitId}:${planModel}:${date}`
}

async function canSeeProductForCustomers(pool: Queryable, productId: string, customerIds: string[]) {
  if (customerIds.length === 0) return true
  const placeholders = customerIds.map((_, index) => `$${index + 2}`).join(', ')
  const visible = await pool.query<{ product_id: string }>(
    `select product_id
     from product_customer_bindings
     where product_id = $1 and customer_id in (${placeholders})
     limit 1`,
    [productId, ...customerIds],
  )
  return (visible.rowCount ?? 0) > 0
}

export async function getDynamicInventory(pool: Queryable, query: DynamicInventoryQuery): Promise<DynamicInventoryResult> {
  const productId = requiredProductId(query.productId)
  const days = resolvedDays(query.days)
  const today = resolvedToday(query.today)
  const to = addDays(today, days - 1)
  const planModel = parsePlanModel(query.planModel ?? DEFAULT_PLAN_MODEL)
  const customerIds = query.customerIds ? [...new Set(query.customerIds)].sort() : []

  return withReadSnapshot(pool, async (client) => {
    const productResult = await client.query<ProductRow>(
      `select id, product_code, product_name
       from products
       where id = $1 and status = 'active'`,
      [productId],
    )
    const product = productResult.rows[0]
    if (!product) badRequest('产品不存在或已停用')
    if (!(await canSeeProductForCustomers(client, productId, customerIds))) {
      badRequest('该客户未供应该产品')
    }

    const [warehouseResult, inventoryResult, transitResult] = await Promise.all([
      client.query<WarehouseRow>(
        `select id, warehouse_code, warehouse_name
         from warehouses
         where status = 'active'
         order by warehouse_code, id`,
      ),
      client.query<InventoryRow>(
        `select id, warehouse_id, on_hand_qty_ton,
                to_char(balance_date, 'YYYY-MM-DD') as balance_date, update_time, created_at
         from ${activeInventoriesSql()} inventories
         where product_id = $1 and status = 'normal'
         order by warehouse_id, update_time desc, created_at desc, id desc`,
        [productId],
      ),
      client.query<TransitSnapshotRow>(
        `select id, to_char(snapshot_date, 'YYYY-MM-DD') as snapshot_date, sheet_sources, confirmed_at
         from ${activeShipmentSnapshotsSql()} shipment_schedule_snapshots
         where is_current = true
         limit 1`,
      ),
    ])
    const transitRow = transitResult.rows[0]
    const transitSnapshotDate = transitRow ? shipmentSnapshotProductDate(transitRow, productId) : null
    const hasTransitForProduct = transitSnapshotDate !== null
    const transitWarning = !transitRow
      ? '当前在途周度快照缺失，预计到货待确认'
      : !hasTransitForProduct
        ? '当前在途周度快照未包含该 SKU，预计到货待确认'
      : transitSnapshotDate && transitSnapshotDate < today
        ? `当前在途周度快照截至 ${transitSnapshotDate}，请确认是否已更新`
        : null

    const latestInventoryByWarehouse = new Map<string, InventoryRow>()
    for (const inventory of inventoryResult.rows) {
      if (!latestInventoryByWarehouse.has(inventory.warehouse_id)) {
        latestInventoryByWarehouse.set(inventory.warehouse_id, inventory)
      }
    }
    const projectionStartByWarehouse = new Map<string, string>()
    for (const warehouse of warehouseResult.rows) {
      const inventory = latestInventoryByWarehouse.get(warehouse.id)
      const inventoryDate = inventory ? dateOnly(inventory.balance_date) : null
      if (!inventoryDate || !isDateOnly(inventoryDate)) continue
      const ageDays = daysBetween(inventoryDate, today)
      if (ageDays < 0 || ageDays > 366) continue
      projectionStartByWarehouse.set(warehouse.id, addDays(inventoryDate, 1))
    }
    const inputFrom = [...projectionStartByWarehouse.values()].sort()[0] ?? today

    const planSupply = (await listPlanSupplyInputs(client, {
      today,
      productId,
      validOnly: true,
    })).filter((row) => customerIds.length === 0 || customerIds.includes(row.customerId))

    const planQtyByWarehouseDate = new Map<string, Map<string, number>>()
    const planEventsByWarehouseDate = new Map<string, Map<string, DynamicInventoryEvent[]>>()
    const planSupplyByWarehouse = new Map<string, typeof planSupply>()
    for (const row of planSupply) {
      planSupplyByWarehouse.set(row.warehouseId, [...(planSupplyByWarehouse.get(row.warehouseId) ?? []), row])
    }
    for (const [warehouseId, rows] of planSupplyByWarehouse) {
      // Each warehouse starts after its own physical D-day close. The plan
      // schedule itself stays anchored to the business day, even when output
      // begins later or the physical balance is older.
      const outputFrom = projectionStartByWarehouse.get(warehouseId) ?? today
      const outputEnd = planModel === 'iso_week_linear' ? endOfIsoWeek(to) : to
      const boundedRows = rows.filter((row) => row.remainingStartDate && row.remainingEndDate).map((row) => ({
        ...row,
        remainingStartDate: row.remainingStartDate && row.remainingStartDate > outputFrom ? row.remainingStartDate : outputFrom,
        remainingEndDate: row.remainingEndDate && row.remainingEndDate < outputEnd ? row.remainingEndDate : outputEnd,
      }))
      const rowsBySplit = new Map(boundedRows.map((row) => [row.splitId, row]))
      for (const point of expandPlanSupplyDemands(boundedRows, planModel)) {
        if (point.demandDate > to) continue
        const row = rowsBySplit.get(point.splitId)
        if (!row) continue
        const qty = point.bufferedQtyTon
        const byDate = planQtyByWarehouseDate.get(warehouseId) ?? new Map<string, number>()
        planQtyByWarehouseDate.set(warehouseId, byDate)
        addToMap(byDate, point.demandDate, qty)
        const eventDates = planEventsByWarehouseDate.get(warehouseId) ?? new Map<string, DynamicInventoryEvent[]>()
        planEventsByWarehouseDate.set(warehouseId, eventDates)
        addEvent(eventDates, point.demandDate, {
          type: 'plan',
          id: planEventId(row.splitId, point.demandDate, planModel),
          label: `${row.customerName ?? row.customerId} · ${row.planStartDate}~${row.planEndDate} 剩余计划 · 计划 ${row.planId}`,
          qtyTon: qty,
        })
      }
    }

    const orderInput = await listOrderCoverageInputs(client, { today: inputFrom })
    const scopedOrders = orderInput.orders.filter((order) => {
      const eventDate = order.warehouseDeductionDate ?? order.arrivalDate
      return (
        order.productId === productId
        && eventDate <= to
        && (customerIds.length === 0 || customerIds.includes(order.customerId))
      )
    })
    const pactaActive = await isPactaOrderSourceActive(client)
    const legacyOrderIds = pactaActive
      ? []
      : scopedOrders.filter((order) => order.source !== 'pacta' && !order.customerName).map((order) => order.id)
    const orderDetailResult = legacyOrderIds.length
      ? await client.query<OrderDetailRow>(
        `select ap.id, c.customer_name
         from actual_pickups ap
         join customers c on c.id = ap.customer_id
         where ap.id in (${legacyOrderIds.map((_, index) => `$${index + 1}`).join(', ')})`,
        legacyOrderIds,
      )
      : { rows: [] as OrderDetailRow[] }
    const orderNamesById = new Map<string, string>(orderDetailResult.rows.map((order) => [order.id, order.customer_name]))
    for (const order of scopedOrders) {
      if (order.customerName) orderNamesById.set(order.id, order.customerName)
    }
    const inboundResult = hasTransitForProduct ? await client.query<InboundRow>(
      `select supply.id, supply.shipment_code, supply.target_warehouse_id as warehouse_id,
              to_char(supply.expected_available_date, 'YYYY-MM-DD') as inbound_date, supply.quantity_ton
       from ${weeklyShipmentSupplySql()} supply
       where supply.product_id = $1
         and supply.expected_available_date >= $2::date
         and supply.expected_available_date <= $3::date
       order by supply.expected_available_date, supply.target_warehouse_id, supply.shipment_code, supply.id`,
      [productId, inputFrom, to],
    ) : { rows: [] as InboundRow[] }

    const orderQtyByWarehouseDate = new Map<string, Map<string, number>>()
    const orderEventsByWarehouseDate = new Map<string, Map<string, DynamicInventoryEvent[]>>()
    for (const order of scopedOrders) {
      const date = order.warehouseDeductionDate ?? order.arrivalDate
      const qty = order.quantityTon
      const byDate = orderQtyByWarehouseDate.get(order.warehouseId) ?? new Map<string, number>()
      orderQtyByWarehouseDate.set(order.warehouseId, byDate)
      addToMap(byDate, date, qty)
      const eventDates = orderEventsByWarehouseDate.get(order.warehouseId) ?? new Map<string, DynamicInventoryEvent[]>()
      orderEventsByWarehouseDate.set(order.warehouseId, eventDates)
      addEvent(eventDates, date, {
        type: 'order', id: order.id,
        label: `${orderNamesById.get(order.id) ?? order.customerId} · ${date} 订单 · 记录 ${order.id}`,
        qtyTon: qty,
      })
    }

    const inboundQtyByWarehouseDate = new Map<string, Map<string, number>>()
    const inboundEventsByWarehouseDate = new Map<string, Map<string, DynamicInventoryEvent[]>>()
    for (const inbound of inboundResult.rows) {
      const date = dateOnly(inbound.inbound_date)
      const qty = toNumber(inbound.quantity_ton)
      const byDate = inboundQtyByWarehouseDate.get(inbound.warehouse_id) ?? new Map<string, number>()
      inboundQtyByWarehouseDate.set(inbound.warehouse_id, byDate)
      addToMap(byDate, date, qty)
      const eventDates = inboundEventsByWarehouseDate.get(inbound.warehouse_id) ?? new Map<string, DynamicInventoryEvent[]>()
      inboundEventsByWarehouseDate.set(inbound.warehouse_id, eventDates)
      addEvent(eventDates, date, {
        type: 'inbound', id: inbound.id, label: `${inbound.shipment_code} 预计到货`, qtyTon: qty,
      })
    }

    const dates = Array.from({ length: days }, (_, index) => addDays(today, index))
    const warehouses = warehouseResult.rows.map((warehouse) => {
      const inventory = latestInventoryByWarehouse.get(warehouse.id)
      const inventoryDate = inventory ? dateOnly(inventory.balance_date) : null
      const hasValidInventoryDate = Boolean(inventoryDate && isDateOnly(inventoryDate))
      const inventoryAgeDays = hasValidInventoryDate ? daysBetween(inventoryDate!, today) : null
      const inventoryDateIsFuture = inventoryAgeDays !== null && inventoryAgeDays < 0
      const inventoryTooOld = inventoryAgeDays !== null && inventoryAgeDays > 366
      const hasUsableInventory = Boolean(inventory && hasValidInventoryDate && !inventoryDateIsFuture && !inventoryTooOld)
      const recordedOpeningQtyTon = hasUsableInventory
        ? toNumber(inventory!.on_hand_qty_ton)
        : null
      const carriedInEstimate = Boolean(hasUsableInventory && inventoryDate! < today)
      const projectionStartDate = hasUsableInventory
        ? addDays(inventoryDate!, 1)
        : null
      const inboundByDate = inboundQtyByWarehouseDate.get(warehouse.id)
      const orderByDate = orderQtyByWarehouseDate.get(warehouse.id)
      const planByDate = planQtyByWarehouseDate.get(warehouse.id)
      const inboundEvents = inboundEventsByWarehouseDate.get(warehouse.id)
      const orderEvents = orderEventsByWarehouseDate.get(warehouse.id)
      const planEvents = planEventsByWarehouseDate.get(warehouse.id)
      let rollforwardInboundQty = 0
      let rollforwardOrderQty = 0
      let rollforwardPlanQty = 0
      let carriedInQty = recordedOpeningQtyTon
      if (carriedInEstimate && projectionStartDate) {
        for (let date = projectionStartDate; date < today; date = addDays(date, 1)) {
          const inboundQty = inboundByDate?.get(date) ?? 0
          const orderQty = orderByDate?.get(date) ?? 0
          const planQty = planByDate?.get(date) ?? 0
          rollforwardInboundQty += inboundQty
          rollforwardOrderQty += orderQty
          rollforwardPlanQty += planQty
          if (carriedInQty !== null && hasTransitForProduct) carriedInQty += inboundQty - orderQty - planQty
          else carriedInQty = null
        }
      }
      const warningParts: string[] = []
      let projectionNote: string | null = null
      if (!inventory) warningParts.push('缺少该仓该 SKU 的库存余额，预计库存待确认')
      else if (!hasValidInventoryDate) warningParts.push('库存余额日期缺失，预计库存待确认')
      else if (inventoryDateIsFuture) warningParts.push('库存余额日期晚于观察日，预计库存待确认')
      else if (inventoryTooOld) warningParts.push('库存余额日期早于可回放的 366 天上限，预计库存待确认')
      else if (carriedInEstimate) {
        projectionNote = `库存余额截至 ${inventoryDate}；已按已登记订单和在途推演至 ${today}，中间为估算，不是历史事实`
        warningParts.push(projectionNote)
        if (transitSnapshotDate && transitSnapshotDate > inventoryDate!) {
          warningParts.push('以已登记订单和当前在途重新估算，中间可能有未记录实际变动')
        }
      } else if (hasUsableInventory) {
        projectionNote = '库存余额为今日已确认数量，作为今日参考'
      }
      if (transitWarning) warningParts.push(transitWarning)
      let balance = carriedInQty
      const points = dates.map((date) => {
        const isInventoryBaseline = Boolean(hasUsableInventory && inventoryDate === date)
        if (isInventoryBaseline) {
          const baselineQtyTon = recordedOpeningQtyTon === null ? null : roundTon(recordedOpeningQtyTon)
          return {
            date,
            isInventoryBaseline: true,
            // This is an end-of-day confirmed physical balance.  It has no date-opening
            // figure: demand and supply begin on the following business day.
            openingQtyTon: null,
            inboundQtyTon: 0,
            orderQtyTon: 0,
            planQtyTon: 0,
            balanceQtyTon: baselineQtyTon,
            events: [],
          }
        }
        const openingQtyTon = balance === null ? null : roundTon(balance)
        const inboundQtyTon = hasTransitForProduct ? roundTon(inboundByDate?.get(date) ?? 0) : null
        const orderQtyTon = roundTon(orderByDate?.get(date) ?? 0)
        const planQtyTon = roundTon(planByDate?.get(date) ?? 0)
        if (balance !== null && inboundQtyTon !== null) {
          balance += (inboundByDate?.get(date) ?? 0) - (orderByDate?.get(date) ?? 0) - (planByDate?.get(date) ?? 0)
        }
        else balance = null
        return {
          date,
          isInventoryBaseline: false,
          openingQtyTon,
          inboundQtyTon,
          orderQtyTon,
          planQtyTon,
          balanceQtyTon: balance === null ? null : roundTon(balance),
          events: roundedEvents([
            ...(inboundEvents?.get(date) ?? []),
            ...(orderEvents?.get(date) ?? []),
            ...(planEvents?.get(date) ?? []),
          ], { inbound: inboundQtyTon ?? 0, order: orderQtyTon, plan: planQtyTon }),
        }
      })
      return {
        warehouseId: warehouse.id,
        name: warehouse.warehouse_name,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
        inventoryDate: inventoryDate && isDateOnly(inventoryDate) ? inventoryDate : null,
        inventoryUpdatedAt: inventory ? asTimestamp(inventory.update_time) : null,
        openingQtyTon: points[0]?.openingQtyTon ?? null,
        projectionStartDate,
        carriedInEstimate,
        projectionNote,
        rollforwardOpeningQtyTon: recordedOpeningQtyTon === null ? null : roundTon(recordedOpeningQtyTon),
        rollforwardInboundQtyTon: recordedOpeningQtyTon === null || (carriedInEstimate && !hasTransitForProduct)
          ? null
          : roundTon(rollforwardInboundQty),
        rollforwardOrderQtyTon: recordedOpeningQtyTon === null ? null : roundTon(rollforwardOrderQty),
        rollforwardPlanQtyTon: recordedOpeningQtyTon === null ? null : roundTon(rollforwardPlanQty),
        warning: warningParts.length ? warningParts.join('；') : null,
        points,
      }
    })

    const scoped = customerIds.length > 0
    return {
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      from: today,
      today,
      to,
      days,
      planModel,
      planModelLabel: planModelLabel(planModel),
      generatedAt: new Date().toISOString(),
      scoped,
      scopeCustomerIds: customerIds,
      scopeWarning: scoped ? '已按客户范围筛选计划和订单；库存与在途仍是整仓 SKU 数据，不能代表整仓完整供需。' : null,
      transitSnapshot: transitRow && transitSnapshotDate && isDateOnly(transitSnapshotDate) ? {
        id: transitRow.id,
        snapshotDate: transitSnapshotDate,
        confirmedAt: asTimestamp(transitRow.confirmed_at),
        warning: transitWarning,
      } : null,
      transitWarning,
      warehouses,
    }
  })
}
