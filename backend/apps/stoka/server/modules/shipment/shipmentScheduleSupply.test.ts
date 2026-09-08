import { installCurrentFeishuInventorySource } from '../../../tests/fixtures/feishuInventorySource'
import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb'
import { calculateAllocationPlan } from '../calculation/calculationEngine'
import { weeklyShipmentSupplySql } from './shipmentScheduleSupply'

describe('weekly arrival supply', () => {
  it('reads only the current snapshot and excludes quantities already in a dated stock balance', async () => {
    const pool = await createTestPool()
    const template = await pool.query<{ id: string }>('select id from inventory_import_templates limit 1')
    await pool.query(
      `insert into shipment_schedule_snapshots
       (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current)
       values ('OLD-WEEKLY', '2026-08-25', 2026, $1, 'test', '{}', 'old', false),
              ('CURRENT-WEEKLY', '2026-09-01', 2026, $1, 'test', '{}', 'current', true)`,
      [template.rows[0].id],
    )
    await pool.query(
      `insert into shipment_schedule_lines
       (id, snapshot_id, product_id, target_warehouse_id, quantity_ton,
        schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
       values ('OLD-LINE', 'OLD-WEEKLY', 'SKU-001', 'WH-001', 1000, 2026, 36, '2026-09-06', '土维艺', 3, 'D'),
              ('CURRENT-LINE', 'CURRENT-WEEKLY', 'SKU-001', 'WH-001', 24, 2026, 36, '2026-09-06', '土维艺', 3, 'D'),
              ('NEXT-WEEK', 'CURRENT-WEEKLY', 'SKU-001', 'WH-001', 48, 2026, 37, '2026-09-13', '土维艺', 3, 'E')`,
    )
    await pool.query(
      `insert into shipments
       (id, shipment_code, product_id, target_warehouse_id, destination_port, quantity_ton, expected_available_date)
       values ('LEGACY-ONLY', 'LEGACY-ONLY', 'SKU-001', 'WH-001', '上海', 999, '2026-09-06')`,
    )
    await installCurrentFeishuInventorySource(pool, {snapshotId: 'CURRENT-WEEKLY'})
    const readSupply = async () => (await pool.query<{ id: string }>(
      `select id from ${weeklyShipmentSupplySql()} supply order by id`,
    )).rows.map((row) => row.id)
    expect(await readSupply()).toEqual(['CURRENT-LINE', 'NEXT-WEEK'])
    await pool.query(
      `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, balance_date)
       values ('WEEKLY-BALANCE', 'WH-001', 'SKU-001', 24, 24, '2026-09-06')`,
    )
    await installCurrentFeishuInventorySource(pool, {snapshotId: 'CURRENT-WEEKLY', inventoryIds: ['WEEKLY-BALANCE']})
    expect(await readSupply()).toEqual(['NEXT-WEEK'])
    await pool.query("update inventories set balance_date = '2026-09-13' where id = 'WEEKLY-BALANCE'")
    expect(await readSupply()).toEqual([])
    expect((await pool.query('select id from shipment_schedule_lines')).rowCount).toBe(3)
    expect((await pool.query("select id from shipments where id = 'LEGACY-ONLY'")).rowCount).toBe(1)
  })

  it('makes Sunday arrivals available on Sunday', () => {
    const forecast = (demandDate: string) => calculateAllocationPlan({
      today: '2026-09-01',
      demands: [{ id: 'DEMAND', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
        demandDate, quantityTon: 24, safetyStockRatio: 0 }],
      inventories: [],
      shipments: [{ id: 'WEEK-36', warehouseId: 'WH-001', productId: 'SKU-001', quantityTon: 24,
        expectedAvailableDate: '2026-09-06' }],
    })
    expect(forecast('2026-09-05').shortages[0].shortageQtyTon).toBe(24)
    expect(forecast('2026-09-06').shortages).toEqual([])
  })
})
