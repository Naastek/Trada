import { dateOnly } from '../../shared/dates.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { activeInventorySnapshotsSql } from '../inventory/inventorySourceSql.js'
import { weeklyShipmentSupplySql } from '../shipment/shipmentScheduleSupply.js'
import { dateTimeIso, sourceLabel } from './warehouseInventoryHistoryPresentation.js'

function inFilter(column: string, params: unknown[], values: string[] | null) {
  if (values === null) return ''
  if (values.length === 0) return ' and false'
  const placeholders = values.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...values)
  return ` and ${column} in (${placeholders})`
}

async function scopedProductIds(pool: Queryable, customerIds: string[] | null): Promise<Set<string> | null> {
  if (customerIds === null) return null
  if (customerIds.length === 0) return new Set()
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ product_id: string }>(
    `select product_id
     from product_customer_bindings
     where customer_id in (${placeholders})
     union
     select substitute_product_id as product_id
     from product_customer_substitutions
     where customer_id in (${placeholders})`,
    customerIds,
  )
  return new Set(result.rows.map((row) => row.product_id))
}

function snapshotIdFromOperationValue(value: unknown): string | null {
  const parsed = typeof value === 'string'
    ? (() => {
      try {
        return JSON.parse(value) as unknown
      } catch {
        return null
      }
    })()
    : value
  if (!parsed || typeof parsed !== 'object' || !('inventorySnapshotId' in parsed)) return null
  const snapshotId = (parsed as { inventorySnapshotId?: unknown }).inventorySnapshotId
  return snapshotId === undefined || snapshotId === null ? null : String(snapshotId)
}

export async function getWarehouseInventoryHistory(
  pool: Queryable,
  warehouseId: string,
  options: { productId?: unknown; customerIds?: unknown } = {},
) {
  const productId = options.productId ? String(options.productId) : null
  const scopedCustomerIds = Array.isArray(options.customerIds)
    ? options.customerIds.map((value) => String(value)).filter(Boolean)
    : null
  const allowedProductIds = await scopedProductIds(pool, scopedCustomerIds)
  const scopedProducts = allowedProductIds ? [...allowedProductIds] : null
  const productParams: unknown[] = productId ? [productId] : []
  const productScopeFilter = productId ? inFilter('p.id', productParams, scopedProducts) : ''
  const confirmedParams: unknown[] = [warehouseId, productId]
  const confirmedScopeFilter = inFilter('snap.product_id', confirmedParams, scopedProducts)
  const expectedParams: unknown[] = [warehouseId, productId]
  const expectedScopeFilter = inFilter('s.product_id', expectedParams, scopedProducts)
  const warehouse = await pool.query<{ warehouse_name: string }>(
    `select warehouse_name from warehouses where id = $1`,
    [warehouseId],
  )
  const product = productId
    ? await pool.query<{ product_name: string }>(
      `select p.product_name
       from products p
       where p.id = $1
       ${productScopeFilter}`,
      productParams,
    )
    : { rows: [] as Array<{ product_name: string }> }
  const confirmed = await pool.query<{
    id: string
    product_id: string
    product_name: string
    on_hand_qty_ton: string
    balance_date: unknown
    snapshot_at: unknown
    source: string
    operator_id: string | null
    operator_name: string | null
    reason: string | null
    shipment_id: string | null
    shipment_code: string | null
    shipment_quantity_ton: string | null
  }>(
    `select snap.id,
            snap.product_id,
            p.product_name,
            snap.on_hand_qty_ton,
            snap.balance_date,
            snap.snapshot_at,
            snap.source,
            snap.operator_id,
            operator_user.display_name as operator_name,
            snap.reason,
            ship.id as shipment_id,
            ship.shipment_code,
            ship.quantity_ton as shipment_quantity_ton
     from ${activeInventorySnapshotsSql()} snap
     join products p on p.id = snap.product_id
     left join users operator_user on operator_user.id = snap.operator_id
     left join shipments ship on snap.source in ('shipment:' || ship.id, 'shipment:' || ship.id || ':undo')
     where snap.warehouse_id = $1
       and ($2::text is null or snap.product_id = $2)
       and snap.superseded_at is null
       ${confirmedScopeFilter}
     order by coalesce(snap.balance_date, snap.snapshot_at::date), snap.snapshot_at, snap.id`,
    confirmedParams,
  )
  const expected = await pool.query<{
    id: string
    shipment_code: string
    product_id: string
    product_name: string
    quantity_ton: string
    expected_warehouse_date: unknown
    expected_available_date: unknown
    updated_at: unknown
  }>(
    `select s.id,
            s.shipment_code,
            s.product_id,
            p.product_name,
            s.quantity_ton,
            to_char(s.expected_warehouse_date, 'YYYY-MM-DD') as expected_warehouse_date,
            to_char(s.expected_available_date, 'YYYY-MM-DD') as expected_available_date,
            s.updated_at
     from ${weeklyShipmentSupplySql()} s
     join products p on p.id = s.product_id
     where s.target_warehouse_id = $1
       and ($2::text is null or s.product_id = $2)
       and s.status not in ('cancelled', 'deleted')
       and coalesce(s.expected_warehouse_date, s.expected_available_date) is not null
       ${expectedScopeFilter}
     order by coalesce(s.expected_warehouse_date, s.expected_available_date), s.shipment_code, s.id`,
    expectedParams,
  )
  const snapshotIds = new Set(confirmed.rows.map((row) => row.id))
  const operationReasonBySnapshotId = new Map<string, string>()
  if (snapshotIds.size > 0) {
    const reasonLogs = await pool.query<{ new_value: unknown; reason: string }>(
      `select new_value, reason
       from operation_logs
       where object_type = 'inventory'
         and reason is not null
       order by created_at desc, id desc`,
    )
    for (const log of reasonLogs.rows) {
      const snapshotId = snapshotIdFromOperationValue(log.new_value)
      if (snapshotId && snapshotIds.has(snapshotId) && !operationReasonBySnapshotId.has(snapshotId)) {
        operationReasonBySnapshotId.set(snapshotId, log.reason)
      }
    }
  }

  const points = [
    ...confirmed.rows.map((row) => {
      const onHand = toNumber(row.on_hand_qty_ton)
      return {
        id: row.id,
        kind: 'confirmed' as const,
        productId: row.product_id,
        productName: row.product_name,
        source: row.source,
        sourceLabel: sourceLabel(row.source),
        happenedAt: dateTimeIso(row.snapshot_at),
        effectiveDate: dateOnly(row.balance_date ?? row.snapshot_at),
        qtyTon: toFixedTon(row.shipment_quantity_ton ? toNumber(row.shipment_quantity_ton) : onHand),
        balanceQtyTon: toFixedTon(onHand),
        operatorId: row.operator_id,
        operatorName: row.operator_name,
        reason: row.reason ?? operationReasonBySnapshotId.get(row.id) ?? null,
        shipmentId: row.shipment_id,
        shipmentCode: row.shipment_code,
      }
    }),
    ...expected.rows.map((row) => ({
      id: row.id,
      kind: 'expected' as const,
      productId: row.product_id,
      productName: row.product_name,
      source: `shipment:${row.id}`,
      sourceLabel: '预计船期入仓',
      happenedAt: dateTimeIso(row.updated_at),
      effectiveDate: dateOnly(row.expected_warehouse_date ?? row.expected_available_date),
      qtyTon: toFixedTon(toNumber(row.quantity_ton)),
      balanceQtyTon: null,
      operatorId: null,
      operatorName: null,
      reason: null,
      shipmentId: row.id,
      shipmentCode: row.shipment_code,
    })),
  ].sort((left, right) => {
    if (left.effectiveDate !== right.effectiveDate) return left.effectiveDate.localeCompare(right.effectiveDate)
    if (left.kind !== right.kind) return left.kind === 'confirmed' ? -1 : 1
    return left.id.localeCompare(right.id)
  })

  return {
    warehouseId,
    warehouseName: warehouse.rows[0]?.warehouse_name ?? warehouseId,
    productId,
    productName: product.rows[0]?.product_name ?? null,
    points,
  }
}
