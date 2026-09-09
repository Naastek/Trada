import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { newDb } from 'pg-mem'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import { getConsumptionRate, getConsumptionRateDetails, getConsumptionRates } from './inventoryService.js'

async function createTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query(`insert into customers (id, customer_code, customer_name) values ('CUST-1', 'C001', '测试客户')`)
  await pool.query(`insert into warehouses
    (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
    values ('WH-1', 'W001', '测试仓', '测试港', '华东', '星双耀港口大仓', 'active')`)
  await pool.query(`insert into products
    (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
    values
      ('PROD-ACTUAL', 'P001', '实际消耗产品', '测试', '10kg/箱', 0.01, 'active'),
      ('PROD-ALLOCATED', 'P002', '分配量产品', '测试', '10kg/箱', 0.01, 'active'),
      ('PROD-NONE', 'P003', '无消耗产品', '测试', '10kg/箱', 0.01, 'active')`)
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
    values ('ORDER-1', 'CUST-1', 'WH-1', 'PROD-ACTUAL', '2026-06-14', 30, 3000, 'posted', 'test')`)
  await pool.query(`insert into calculation_runs (id) values ('RUN-1')`)
  await pool.query(`insert into allocations
    (id, calculation_run_id, plan_model, demand_id, customer_id, product_id, source_type,
     source_id, source_warehouse_id, required_date, available_date, allocated_qty_ton)
    values
      ('ALLOC-ACTUAL', 'RUN-1', 'iso_week_linear', 'D-1', 'CUST-1', 'PROD-ACTUAL',
       'inventory', 'I-1', 'WH-1', '2026-06-14', '2026-06-14', 300),
      ('ALLOC-FALLBACK', 'RUN-1', 'iso_week_linear', 'D-2', 'CUST-1', 'PROD-ALLOCATED',
       'inventory', 'I-2', 'WH-1', '2026-06-14', '2026-06-14', 12)`)
  await pool.query(`insert into feishu_bitable_settings (id, bitable_app_token, plan_table_id, order_table_id)
    values ('default', 'test-current-app', 'test-current-plans', 'test-current-orders')`)
  const sources = await loadCurrentFeishuSourceKeys(pool)
  await pool.query("update actual_pickups set source = $1, feishu_record_id = 'current-record' where id = 'ORDER-1'", [sources.orders])
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
    values ('LEGACY-ORDER', 'CUST-1', 'WH-1', 'PROD-ACTUAL', '2026-06-14', 900, 90000, 'posted', 'manual')`)
  return pool
}

describe('getConsumptionRateDetails', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses only current Feishu orders and never falls back to legacy orders or allocations', async () => {
    const pool = await createTestPool()
    const keys = [
      { warehouseId: 'WH-1', productId: 'PROD-ACTUAL' },
      { warehouseId: 'WH-1', productId: 'PROD-ALLOCATED' },
      { warehouseId: 'WH-1', productId: 'PROD-NONE' },
    ]

    const details = await getConsumptionRateDetails(pool, keys, 3, '2026-06-15')

    expect(details.get('WH-1::PROD-ACTUAL')).toEqual({ dailyRate: 10, source: 'actual_pickups' })
    expect(details.get('WH-1::PROD-ALLOCATED')).toEqual({ dailyRate: 0, source: 'none' })
    expect(details.get('WH-1::PROD-NONE')).toEqual({ dailyRate: 0, source: 'none' })

    const compatibleRates = await getConsumptionRates(pool, keys, 3, '2026-06-15')
    expect(Object.fromEntries(compatibleRates)).toEqual({
      'WH-1::PROD-ACTUAL': 10,
      'WH-1::PROD-ALLOCATED': 0,
      'WH-1::PROD-NONE': 0,
    })
  })

  it('uses the Asia/Shanghai date for the default consumption-rate window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-06-15T16:00:00.000Z')
    const pool = await createTestPool()
    const sources = await loadCurrentFeishuSourceKeys(pool)
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-SHANGHAI-MIDNIGHT', 'CUST-1', 'WH-1', 'PROD-ACTUAL', '2026-06-16', 12, 1200,
         'posted', $1, 'current-record-midnight')`,
      [sources.orders],
    )

    const details = await getConsumptionRateDetails(
      pool,
      [{ warehouseId: 'WH-1', productId: 'PROD-ACTUAL' }],
      1,
    )

    expect(details.get('WH-1::PROD-ACTUAL')).toEqual({ dailyRate: 12, source: 'actual_pickups' })
    expect(await getConsumptionRate(pool, 'WH-1', 'PROD-ACTUAL', 1)).toBe(12)
    expect(await getConsumptionRate(pool, 'WH-1', 'PROD-ACTUAL', 1, '2026-06-15')).toBe(0)
  })
})
