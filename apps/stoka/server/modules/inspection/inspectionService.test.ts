import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql'
import { getFullMatrix } from './inspectionService'

async function createTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()

  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-1', 'C001', '塔斯汀')`,
  )
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ('PROD-1', 'P001', '起酥油', '油脂', '10kg/箱', 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-SH', 'SH001', '上海仓', '上海', '华东', '星双耀港口大仓', 'active')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ('PCB-1', 'PROD-1', 'CUST-1')`,
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
     values ('INV-1', 'WH-SH', 'PROD-1', 50, 50, 0, 0, 0, 'normal')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
     values ('ORDER-1', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-16', 60, 6000, 'posted', 'manual')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
     values ('ORDER-HISTORY', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-10', 30, 3000, 'posted', 'manual')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
     values ('ORDER-2', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-17', 30, 3000, 'posted', 'manual')`,
  )
  await pool.query(
    `insert into shipments
       (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
        expected_warehouse_date, expected_available_date, status)
     values ('SHIP-1', 'SHIP-001', 'PROD-1', 80, '上海', 'WH-SH', '2026-06-18', '2026-06-18', 'planned')`,
  )
  await pool.query("insert into calculation_runs (id, created_at) values ('RUN-1', '2026-06-12T00:00:00Z')")

  return pool
}

describe('getFullMatrix', () => {
  it('marks a weekly cell missing when outbound demand causes stockout before later inbound arrives', async () => {
    const pool = await createTestPool()

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-15',
      to: '2026-06-21',
      grain: 'week',
      today: '2026-06-12',
      planModel: 'iso_week_linear',
    })

    expect(matrix.summary.earliestStockoutDate).toBe('2026-06-16')
    expect(matrix.summary.riskComboCount).toBe(1)
    expect(matrix.rows).toHaveLength(1)

    const row = matrix.rows[0]
    expect(row.rowKey).toBe('PROD-1::WH-SH')
    expect(row.productName).toBe('起酥油')
    expect(row.warehouseName).toBe('上海仓')
    expect(row.earliestRiskDate).toBe('2026-06-16')
    expect(row.hasRisk).toBe(true)

    const cell = row.cells['2026-06-15']
    expect(cell).toMatchObject({
      periodLabel: 'W25 06-15~06-21',
      openingBalanceQtyTon: '50.000',
      customerOrderQtyTon: '90.000',
      inboundQtyTon: '80.000',
      projectedBalanceQtyTon: '40.000',
      intraPeriodLowestBalanceQtyTon: '-40.000',
      intraPeriodStockoutDate: '2026-06-16',
      intraPeriodStockoutGapQtyTon: '10.000',
      runwayDays: 1,
      status: 'missing',
      riskLevel: 'P1',
    })
    expect(cell.inboundEvents).toEqual([{ date: '2026-06-18', qtyTon: '80.000' }])
  })
})
