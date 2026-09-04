import type { Queryable } from '../../shared/types.js'

export type ShipmentListRow = Record<string, unknown>

/**
 * Historical per-shipment records remain queryable for audit and timeline
 * reconstruction. Current supply calculations use weekly shipment snapshots.
 */
export async function listActiveShipments(pool: Queryable): Promise<ShipmentListRow[]> {
  const result = await pool.query<ShipmentListRow>(
    `select s.*, p.product_name, w.warehouse_name
     from shipments s
     left join products p on p.id = s.product_id
     left join warehouses w on w.id = s.target_warehouse_id
     where s.status not in ('cancelled', 'deleted')
     order by s.eta nulls last, s.expected_available_date nulls last`,
  )

  return result.rows
}
