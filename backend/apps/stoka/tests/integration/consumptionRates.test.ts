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
    expect(rates.get('WH-002::SKU-001')).toBe(4)
    await expect(getConsumptionRate(pool, 'WH-001', 'SKU-001', 10, '2026-06-10')).resolves.toBe(2)
    await expect(getConsumptionRate(pool, 'WH-002', 'SKU-001', 10, '2026-06-10')).resolves.toBe(4)
  })
})
