import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../fixtures/feishuSource'
// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { getConsumptionRate, getConsumptionRates } from '../../server/modules/inventory/inventoryService'
import { createTestPool } from '../fixtures/testDb'

describe('inventory consumption rates', () => {
  it('loads warehouse SKU rates in batch and preserves single-rate semantics', async () => {
    const pool = await createTestPool()

    await pool.query('delete from actual_pickups')
    await pool.query('delete from allocations')
    await pool.query('delete from calculation_runs')
    await pool.query(
      `insert into calculation_runs (id)
       values ('RUN-CONSUMPTION-RATES')`,
    )
    await pool.query(
      `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status)
       values ('PICK-CONSUMPTION-ACTUAL', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-05', '20.000', 20, 'posted')`,
    )
    await pool.query(
      `insert into allocations
       (id, calculation_run_id, demand_id, customer_id, product_id, source_type, source_id,
        source_warehouse_id, required_date, available_date, allocated_qty_ton)
       values
        ('ALLOC-CONSUMPTION-IGNORED', 'RUN-CONSUMPTION-RATES', 'DEMAND-1', 'CUST-001', 'SKU-001',
         'inventory', 'INV-1', 'WH-001', '2026-06-05', '2026-06-05', '50.000'),
        ('ALLOC-CONSUMPTION-FALLBACK', 'RUN-CONSUMPTION-RATES', 'DEMAND-2', 'CUST-001', 'SKU-001',
         'inventory', 'INV-2', 'WH-002', '2026-06-05', '2026-06-05', '40.000')`,
    )

    await markPlanOrderFixturesAsCurrentFeishu(pool, await installCurrentFeishuTestSource(pool), {
      orderIds: (await pool.query('select id from actual_pickups')).rows.map((row) => String(row.id)),
    })
    const rates = await getConsumptionRates(
      pool,
      [
        { warehouseId: 'WH-001', productId: 'SKU-001' },
        { warehouseId: 'WH-002', productId: 'SKU-001' },
        { warehouseId: 'WH-002', productId: 'SKU-001' },
      ],
      10,
      '2026-06-10',
    )

    expect(rates.get('WH-001::SKU-001')).toBe(2)
    expect(rates.get('WH-002::SKU-001')).toBe(0)
    await expect(getConsumptionRate(pool, 'WH-001', 'SKU-001', 10, '2026-06-10')).resolves.toBe(2)
    await expect(getConsumptionRate(pool, 'WH-002', 'SKU-001', 10, '2026-06-10')).resolves.toBe(0)
  })

  it('uses an inclusive N-day window for source orders and never falls back to old allocation data', async () => {
    const pool = await createTestPool()

    await pool.query('delete from actual_pickups')
    await pool.query('delete from allocations')
    await pool.query('delete from calculation_runs')
    await pool.query("insert into calculation_runs (id) values ('RUN-CONSUMPTION-BOUNDARY')")
    await pool.query(
      `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status)
       values
        ('PICK-BEFORE', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-07', 100, 100, 'posted'),
        ('PICK-FIRST', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-08', 10, 10, 'posted'),
        ('PICK-AS-OF', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-10', 20, 20, 'posted'),
        ('PICK-AFTER', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-11', 200, 200, 'posted')`,
    )
    await pool.query(
      `insert into allocations
       (id, calculation_run_id, demand_id, customer_id, product_id, source_type, source_id,
        source_warehouse_id, required_date, available_date, allocated_qty_ton)
       values
        ('ALLOC-BEFORE', 'RUN-CONSUMPTION-BOUNDARY', 'DEMAND-1', 'CUST-001', 'SKU-001',
         'inventory', 'INV-1', 'WH-002', '2026-06-07', '2026-06-07', 100),
        ('ALLOC-FIRST', 'RUN-CONSUMPTION-BOUNDARY', 'DEMAND-2', 'CUST-001', 'SKU-001',
         'inventory', 'INV-2', 'WH-002', '2026-06-08', '2026-06-08', 12),
        ('ALLOC-AS-OF', 'RUN-CONSUMPTION-BOUNDARY', 'DEMAND-3', 'CUST-001', 'SKU-001',
         'inventory', 'INV-3', 'WH-002', '2026-06-10', '2026-06-10', 18),
        ('ALLOC-AFTER', 'RUN-CONSUMPTION-BOUNDARY', 'DEMAND-4', 'CUST-001', 'SKU-001',
         'inventory', 'INV-4', 'WH-002', '2026-06-11', '2026-06-11', 200)`,
    )
    const sourceDataBefore = await pool.query<{ pickups: string; allocations: string }>(
      `select
         (select sum(qty_ton)::text from actual_pickups) as pickups,
         (select sum(allocated_qty_ton)::text from allocations) as allocations`,
    )

    await markPlanOrderFixturesAsCurrentFeishu(pool, await installCurrentFeishuTestSource(pool), {
      orderIds: (await pool.query('select id from actual_pickups')).rows.map((row) => String(row.id)),
    })
    const rates = await getConsumptionRates(
      pool,
      [
        { warehouseId: 'WH-001', productId: 'SKU-001' },
        { warehouseId: 'WH-002', productId: 'SKU-001' },
      ],
      3,
      '2026-06-10',
    )

    expect(rates.get('WH-001::SKU-001')).toBe(10)
    expect(rates.get('WH-002::SKU-001')).toBe(0)
    await expect(getConsumptionRate(pool, 'WH-001', 'SKU-001', 1, '2026-06-10')).resolves.toBe(20)
    await expect(getConsumptionRate(pool, 'WH-002', 'SKU-001', 1, '2026-06-10')).resolves.toBe(0)
    expect(await pool.query(
      `select
         (select sum(qty_ton)::text from actual_pickups) as pickups,
         (select sum(allocated_qty_ton)::text from allocations) as allocations`,
    )).toEqual(sourceDataBefore)
  })
})
