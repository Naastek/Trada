import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../fixtures/feishuSource'
// @vitest-environment node
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { createApp } from '../../server/createApp'
import { stokaBusinessDate } from '../../server/shared/dates'
import { getConsumptionRate, getConsumptionRates } from '../../server/modules/inventory/inventoryService'
import { createListeningTestServer } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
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
       (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty, status)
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
       (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty, status)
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

  it('batches consumption-rate lookup in GET /api/inventories in one query while preserving row ordering and decimal formatting', async () => {
    const pool = await createTestPool(true)
    const today = stokaBusinessDate()
    await pool.query("update shipment_schedule_snapshots set is_current = false where is_current = true")
    await pool.query(
      `insert into shipment_schedule_snapshots
        (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, source_document, is_current)
       values ('SNAP-INV-BATCH', $1, 2026, 'web-matrix', 'web-matrix', '{}'::jsonb, 'sha-inv-batch', '{"kind":"web_matrix"}'::jsonb, true)`,
      [today],
    )
    await pool.query('delete from inventories')
    await pool.query(
      `insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, status, source_snapshot_id)
       values
        ('INV-BATCH-1', 'WH-001', 'SKU-001', '45.000', $1, 'web_matrix', 'normal', 'SNAP-INV-BATCH'),
        ('INV-BATCH-2', 'WH-002', 'SKU-001', '18.500', $1, 'web_matrix', 'normal', 'SNAP-INV-BATCH')`,
      [today],
    )
    await pool.query('delete from actual_pickups')
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty, status, source)
       values ('PICK-INV-BATCH-1', 'CUST-001', 'WH-001', 'SKU-001', $1, '30.000', 30, 'posted', 'manual')`,
      [today],
    )

    const app = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      runtimeEnvironment: 'test',
    }))
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)

    const executedSql: string[] = []
    const origQuery = pool.query.bind(pool)
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(((text: unknown, ...args: unknown[]) => {
      if (typeof text === 'string') executedSql.push(text)
      return (origQuery as (...params: unknown[]) => unknown)(text, ...args)
    }) as typeof pool.query)

    try {
      const response = await admin.get('/api/inventories').expect(200)
      const rows = response.body.rows as Array<{
        warehouse_id: string
        product_id: string
        on_hand_qty_ton: string | number
        daily_consumption_ton: string
        runway_days: string | null
      }>
      expect(rows).toHaveLength(2)
      const consumptionQueries = executedSql.filter((sql) => sql.includes('with requested as'))
      expect(consumptionQueries).toHaveLength(1)

      querySpy.mockRestore()
      for (const row of rows) {
        const expectedRate = await getConsumptionRate(pool, row.warehouse_id, row.product_id, 30)
        expect(row.daily_consumption_ton).toBe(expectedRate.toFixed(3))
        const expectedRunway = expectedRate > 0 ? (Number(row.on_hand_qty_ton ?? 0) / expectedRate).toFixed(1) : null
        expect(row.runway_days).toBe(expectedRunway)
      }
      expect(rows[0]!.daily_consumption_ton).toBe('1.000')
      expect(rows[0]!.runway_days).toBe('45.0')
      expect(rows[1]!.daily_consumption_ton).toBe('0.000')
      expect(rows[1]!.runway_days).toBeNull()
    } finally {
      querySpy.mockRestore()
    }
  })
})
