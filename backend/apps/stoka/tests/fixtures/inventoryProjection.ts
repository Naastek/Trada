import { installCurrentFeishuInventorySource } from './feishuInventorySource.js'
import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from './feishuSource.js'
import type { Queryable } from '../../server/shared/types.js'

/** Synthetic facts for comparing independent inventory forecast entry points.
 * Call only against an empty disposable test database; never an application seed. */
export async function insertInventoryProjectionFixture(pool: Queryable) {
  await pool.query(`insert into users (id, username, display_name, role, password_hash)
    values ('PROJECTION-ADMIN', 'projection-admin', 'PROJECTION 管理员', 'admin', 'test-only-unusable-hash')`)
  await pool.query(`insert into customers (id, customer_code, customer_name)
    values ('PROJECTION-CUSTOMER', 'PROJECTION-C', 'PROJECTION 客户')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, package_unit, package_quantity,
     measure_unit, box_weight_kg, box_conversion_rate, status)
    values ('PROJECTION-SKU', 'PROJECTION-SKU', 'PROJECTION 库存衔接产品', 'PROJECTION 系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active')`)
  await pool.query(`insert into warehouses
    (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
    values ('PROJECTION-EAST', 'PROJECTION-EAST', 'PROJECTION 华东仓', '上海', '华东', '港口大仓', 'active'),
           ('PROJECTION-SOUTH', 'PROJECTION-SOUTH', 'PROJECTION 华南仓', '深圳', '华南', '港口大仓', 'active')`)
  await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
    values ('PROJECTION-BINDING', 'PROJECTION-SKU', 'PROJECTION-CUSTOMER')`)
  await pool.query(`insert into inventories
    (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
     available_qty_ton, safety_stock_qty_ton, balance_date, update_source, status)
    values ('PROJECTION-INV-EAST', 'PROJECTION-EAST', 'PROJECTION-SKU', 100, 0, 0, 100, 0, '2026-09-01', 'PROJECTION 日终实盘', 'normal'),
           ('PROJECTION-INV-SOUTH', 'PROJECTION-SOUTH', 'PROJECTION-SKU', 50, 0, 0, 50, 0, '2026-09-06', 'PROJECTION 日终实盘', 'normal')`)
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
    values ('PROJECTION-ORDER-OLD', 'PROJECTION-CUSTOMER', 'PROJECTION-EAST', 'PROJECTION-SKU', '2026-08-31', 999, 99900, 'posted', 'feishu'),
           ('PROJECTION-ORDER-BASE', 'PROJECTION-CUSTOMER', 'PROJECTION-EAST', 'PROJECTION-SKU', '2026-09-01', 888, 88800, 'posted', 'feishu'),
           ('PROJECTION-ORDER-NEXT', 'PROJECTION-CUSTOMER', 'PROJECTION-EAST', 'PROJECTION-SKU', '2026-09-02', 20, 2000, 'posted', 'feishu')`)
  await pool.query(`insert into customer_plans
    (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
     planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, status)
    values ('PROJECTION-PLAN', 'PROJECTION-CUSTOMER', 'PROJECTION-SKU', '2026-09-01', '2026-09-30',
      600, 60000, 100, 100, 600, 0, 'active')`)
  await pool.query(`insert into customer_plan_splits
    (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
     buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
    values ('PROJECTION-SPLIT-EAST', 'PROJECTION-PLAN', 'PROJECTION-CUSTOMER', 'PROJECTION-EAST', 'PROJECTION-SKU', 300, 30000, 300, 30000, 0),
           ('PROJECTION-SPLIT-SOUTH', 'PROJECTION-PLAN', 'PROJECTION-CUSTOMER', 'PROJECTION-SOUTH', 'PROJECTION-SKU', 300, 30000, 300, 30000, 0)`)
  await pool.query(`insert into inventory_import_templates
    (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column, quantity_column,
     data_start_row, quantity_unit, warehouse_mappings)
    values ('PROJECTION-TEMPLATE', 'PROJECTION 模板', true, 'ignore', '{}'::jsonb, 'B', 'C', 3, 'ton', '{}'::jsonb)`)
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
    values ('PROJECTION-TRANSIT', '2026-09-01', 2026, 'PROJECTION-TEMPLATE', 'PROJECTION 模板', '{}'::jsonb,
      'synthetic-projection-fixture', true, 'PROJECTION-ADMIN')`)
  await pool.query(`insert into shipment_schedule_lines
    (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
     available_date, sheet_name, row_number, column_name)
    values ('PROJECTION-ARRIVAL-OLD', 'PROJECTION-TRANSIT', 'PROJECTION-SKU', 'PROJECTION-EAST', 777, 2026, 35, '2026-08-30', '示例', 3, 'D'),
           ('PROJECTION-ARRIVAL-NEXT', 'PROJECTION-TRANSIT', 'PROJECTION-SKU', 'PROJECTION-EAST', 40, 2026, 36, '2026-09-06', '示例', 3, 'E')`)
  await installCurrentFeishuInventorySource(pool, {
    snapshotId: 'PROJECTION-TRANSIT', inventoryIds: ['PROJECTION-INV-EAST', 'PROJECTION-INV-SOUTH'],
  })
  await markPlanOrderFixturesAsCurrentFeishu(pool, await installCurrentFeishuTestSource(pool), {
    planIds: ['PROJECTION-PLAN'], orderIds: ['PROJECTION-ORDER-OLD', 'PROJECTION-ORDER-BASE', 'PROJECTION-ORDER-NEXT'],
  })

}
