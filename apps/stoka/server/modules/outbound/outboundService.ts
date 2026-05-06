import { badRequest, forbidden, notFound } from '../../shared/errors'
import { dateOnly } from '../../shared/dates'
import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { CurrentUser, Queryable, TransactionCapable } from '../../shared/types'
import {
  assertCustomerOwnsDc,
  assertCustomerProductBinding,
  assertProductActive,
  assertWarehouseActive,
} from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'

type InventoryRow = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  available_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  status: string
}

type OutboundLogRow = {
  id: string
  customer_id: string
  dc_id: string
  warehouse_id: string
  product_id: string
  inventory_id: string
  demand_id: string
  quantity_ton: string
  pickup_date: unknown
  status: string
  created_by: string | null
  created_at: unknown
  undone_by: string | null
  undone_at: unknown
  remark: string | null
}

type DemandAggregateRow = {
  id: string
  quantity_ton: string
  status: string
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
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

function dateText(value: unknown) {
  const text = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    badRequest('提货日期格式不正确')
  }
  return text
}

function quantity(value: unknown) {
  const parsed = toNumber(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    badRequest('出库吨数必须大于 0')
  }
  return parsed
}

function optionalText(value: unknown) {
  const text = String(value ?? '').trim()
  return text ? text : null
}

function outboundDto(row: OutboundLogRow) {
  return {
    id: row.id,
    customerId: row.customer_id,
    dcId: row.dc_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    inventoryId: row.inventory_id,
    demandId: row.demand_id,
    quantityTon: toFixedTon(toNumber(row.quantity_ton)),
    qtyTon: toFixedTon(toNumber(row.quantity_ton)),
    pickupDate: dateOnly(row.pickup_date),
    occurredOn: dateOnly(row.pickup_date),
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    undoneBy: row.undone_by,
    undoneAt: row.undone_at,
    remark: row.remark,
  }
}

async function findInventoryForOutbound(
  client: Queryable,
  warehouseId: string,
  productId: string,
  requestedInventoryId: unknown,
): Promise<InventoryRow> {
  const values = requestedInventoryId
    ? [String(requestedInventoryId), warehouseId, productId]
    : [warehouseId, productId]
  const result = await client.query<InventoryRow>(
    requestedInventoryId
      ? `select *
         from inventories
         where id = $1 and warehouse_id = $2 and product_id = $3 and status = 'normal'
         for update`
      : `select *
         from inventories
         where warehouse_id = $1 and product_id = $2 and status = 'normal'
         order by update_time desc, id
         limit 2
         for update`,
    values,
  )
  if (!requestedInventoryId && result.rows.length > 1) {
    badRequest('同仓同 SKU 有多条库存记录，请指定库存行后再出库')
  }
  const row = result.rows[0]
  if (!row) notFound('未找到可出库库存')
  return row
}

async function writeInventorySnapshot(client: Queryable, row: InventoryRow, source: string) {
  await client.query(
    `insert into inventory_snapshots
      (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      createId('IS'),
      row.warehouse_id,
      row.product_id,
      row.on_hand_qty_ton,
      row.allocated_qty_ton,
      row.frozen_qty_ton,
      row.safety_stock_qty_ton,
      source,
    ],
  )
}

async function createActualPickupDemand(
  client: Queryable,
  userId: string | undefined,
  input: {
    customerId: string
    dcId: string
    productId: string
    pickupDate: string
    quantityTon: number
  },
) {
  const id = createId('DEM')
  const inserted = await client.query<DemandAggregateRow>(
    `insert into demand_plans
      (id, customer_id, dc_id, product_id, demand_type, demand_tier, granularity,
       demand_date, demand_start_date, demand_end_date, quantity_ton, source, status, created_by)
     values ($1,$2,$3,$4,'precise','actual_pickup','day',$5,$5,$5,$6,'outbound_registration','confirmed',$7)
     returning id, quantity_ton, status`,
    [
      id,
      input.customerId,
      input.dcId,
      input.productId,
      input.pickupDate,
      toFixedTon(input.quantityTon),
      userId ?? null,
    ],
  )
  return inserted.rows[0]
}

async function cancelActualPickupDemand(client: Queryable, demandId: string) {
  await client.query(
    `update demand_plans
     set status = 'cancelled',
         updated_at = now()
     where id = $1`,
    [demandId],
  )
}

export async function registerOutbound(pool: Queryable, user: CurrentUser | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const customerId = String(input.customerId ?? '')
    const dcId = String(input.dcId ?? '')
    const warehouseId = String(input.warehouseId ?? '')
    const productId = String(input.productId ?? '')
    const pickupDate = dateText(input.occurredOn ?? input.pickupDate ?? input.demandDate)
    const quantityTon = quantity(input.qtyTon ?? input.quantityTon)

    await assertCustomerOwnsDc(client, customerId, dcId)
    await assertCustomerProductBinding(client, customerId, productId)
    await assertProductActive(client, productId)
    await assertWarehouseActive(client, warehouseId)

    const inventory = await findInventoryForOutbound(client, warehouseId, productId, input.inventoryId)
    const available = toNumber(inventory.available_qty_ton)
    const onHand = toNumber(inventory.on_hand_qty_ton)
    if (available < quantityTon || onHand < quantityTon) {
      badRequest(`库存不足，当前 ${Math.min(available, onHand).toLocaleString('zh-CN')} 吨，需 ${quantityTon.toLocaleString('zh-CN')} 吨`)
    }

    const nextInventory: InventoryRow = {
      ...inventory,
      on_hand_qty_ton: toFixedTon(onHand - quantityTon),
      available_qty_ton: toFixedTon(available - quantityTon),
    }
    await client.query(
      `update inventories
       set on_hand_qty_ton = $2,
           available_qty_ton = $3,
           update_source = 'outbound_registration',
           update_time = now(),
           updated_at = now()
       where id = $1`,
      [inventory.id, nextInventory.on_hand_qty_ton, nextInventory.available_qty_ton],
    )
    await writeInventorySnapshot(client, nextInventory, 'outbound_registration')

    const demand = await createActualPickupDemand(client, user?.id, {
      customerId,
      dcId,
      productId,
      pickupDate,
      quantityTon,
    })

    const outboundId = createId('OUT')
    const result = await client.query<OutboundLogRow>(
      `insert into outbound_logs
        (id, customer_id, dc_id, warehouse_id, product_id, inventory_id, demand_id,
         quantity_ton, pickup_date, status, created_by, remark)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'posted',$10,$11)
       returning *`,
      [
        outboundId,
        customerId,
        dcId,
        warehouseId,
        productId,
        inventory.id,
        demand.id,
        toFixedTon(quantityTon),
        pickupDate,
        user?.id ?? null,
        optionalText(input.remark),
      ],
    )
    const row = result.rows[0]
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_inventory_update',
      objectType: 'inventory',
      objectId: inventory.id,
      oldValue: { inventory },
      newValue: { inventory: nextInventory, outboundId },
    })
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_actual_pickup_sync',
      objectType: 'demand',
      objectId: demand.id,
      newValue: { actualPickupDemand: demand, outboundId },
    })
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_register',
      objectType: 'outbound_log',
      objectId: outboundId,
      oldValue: { inventory },
      newValue: { outbound: row, inventory: nextInventory, actualPickupDemand: demand },
    })
    return {
      ...outboundDto(row),
      inventoryAfter: {
        onHandQtyTon: nextInventory.on_hand_qty_ton,
        availableQtyTon: nextInventory.available_qty_ton,
        willBreachSafety: toNumber(nextInventory.available_qty_ton) < toNumber(nextInventory.safety_stock_qty_ton),
      },
    }
  })
}

export async function undoOutbound(pool: Queryable, user: CurrentUser | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const result = await client.query<OutboundLogRow>('select * from outbound_logs where id = $1 for update', [id])
    const outbound = result.rows[0]
    if (!outbound) notFound('出库记录不存在')
    if (outbound.status !== 'posted') {
      badRequest('这条出库记录已撤销')
    }
    if (user?.role !== 'admin' && outbound.created_by !== user?.id) {
      forbidden('只能撤销本人登记的出库')
    }
    const age = await client.query<{ within_window: boolean }>(
      `select $1::timestamptz >= now() - interval '24 hours' as within_window`,
      [outbound.created_at],
    )
    if (!age.rows[0]?.within_window) {
      badRequest('已超 24 小时撤销窗口')
    }

    const inventoryResult = await client.query<InventoryRow>('select * from inventories where id = $1 for update', [
      outbound.inventory_id,
    ])
    const inventory = inventoryResult.rows[0]
    if (!inventory) notFound('关联库存不存在')
    const quantityTon = toNumber(outbound.quantity_ton)
    const restoredInventory: InventoryRow = {
      ...inventory,
      on_hand_qty_ton: toFixedTon(toNumber(inventory.on_hand_qty_ton) + quantityTon),
      available_qty_ton: toFixedTon(toNumber(inventory.available_qty_ton) + quantityTon),
    }
    await client.query(
      `update inventories
       set on_hand_qty_ton = $2,
           available_qty_ton = $3,
           update_source = 'outbound_undo',
           update_time = now(),
           updated_at = now()
       where id = $1`,
      [inventory.id, restoredInventory.on_hand_qty_ton, restoredInventory.available_qty_ton],
    )
    await writeInventorySnapshot(client, restoredInventory, 'outbound_undo')
    await cancelActualPickupDemand(client, outbound.demand_id)
    const updated = await client.query<OutboundLogRow>(
      `update outbound_logs
       set status = 'undone',
           undone_by = $2,
           undone_at = now()
       where id = $1
       returning *`,
      [id, user?.id ?? null],
    )
    const row = updated.rows[0]
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_inventory_restore',
      objectType: 'inventory',
      objectId: inventory.id,
      oldValue: { inventory },
      newValue: { inventory: restoredInventory, outboundId: id },
    })
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_actual_pickup_sync',
      objectType: 'demand',
      objectId: outbound.demand_id,
      newValue: { outboundId: id, undone: true },
    })
    await logOperation(client, {
      userId: user?.id,
      actionType: 'outbound_undo',
      objectType: 'outbound_log',
      objectId: id,
      oldValue: { outbound, inventory },
      newValue: { outbound: row, inventory: restoredInventory },
    })
    return outboundDto(row)
  })
}

export async function listOutboundLogs(pool: Queryable) {
  const result = await pool.query<OutboundLogRow>(
    `select *
     from outbound_logs
     order by created_at desc
     limit 100`,
  )
  return result.rows.map(outboundDto)
}
