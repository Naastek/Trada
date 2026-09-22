import { feishuInventoriesSql, feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
/**
 * Adapts the current weekly snapshot to Stoka's existing inbound-supply DTO.
 * These are forecast arrivals, never vessel milestones or stock movements.
 * A dated stock balance already includes arrivals on or before that date.
 */
export function weeklyShipmentSupplySql(): string {
  return `(select line.id,
                  line.schedule_year::text || '-W' || line.schedule_week::text as shipment_code,
                  line.product_id, line.target_warehouse_id, line.quantity_ton,
                  (line.available_date + line.delay_days) as expected_warehouse_date,
                  (line.available_date + line.delay_days) as expected_available_date,
                  null::date as eta, 'planned'::text as status, null::text as remark,
                  snapshot.confirmed_at as updated_at
           from shipment_schedule_lines line
           join ${feishuShipmentSnapshotsSql()} snapshot
             on snapshot.id = line.snapshot_id and snapshot.is_current = true
           join products supply_product
             on supply_product.id = line.product_id and supply_product.status = 'active'
           join warehouses supply_warehouse
             on supply_warehouse.id = line.target_warehouse_id and supply_warehouse.status = 'active'
           left join (
             select warehouse_id, product_id, max(balance_date) as balance_date
             from ${feishuInventoriesSql()} inventories where status = 'normal'
             group by warehouse_id, product_id
           ) stock_balance
             on stock_balance.warehouse_id = line.target_warehouse_id
            and stock_balance.product_id = line.product_id
           where stock_balance.balance_date is null
              or (line.available_date + line.delay_days) > stock_balance.balance_date)`
}
