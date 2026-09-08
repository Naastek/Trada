import { expect, it } from 'vitest'
import { createTestPool } from '../fixtures/testDb'
import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../fixtures/feishuSource'
import { loadCurrentFeishuSourceKeys } from '../../server/modules/feishuBitable/feishuBitableSettings'

it('marks explicitly selected legacy fixtures as current Feishu records', async () => {
  const pool = await createTestPool()
  await pool.query(`insert into actual_pickups
    (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status)
    values ('ORDER-FIXTURE-MARK', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-05', 20, 20, 'posted')`)
  const source = await installCurrentFeishuTestSource(pool)
  await markPlanOrderFixturesAsCurrentFeishu(pool, source, { orderIds: ['ORDER-FIXTURE-MARK'] })
  const keys = await loadCurrentFeishuSourceKeys(pool)

  expect(keys.orders).toBe(source.orderSource)
  expect((await pool.query(
    'select id, source, feishu_record_id from actual_pickups where id = $1',
    ['ORDER-FIXTURE-MARK'],
  )).rows).toEqual([{
    id: 'ORDER-FIXTURE-MARK', source: source.orderSource, feishu_record_id: 'ORDER-FIXTURE-MARK',
  }])
  expect((await pool.query(
    'select id from actual_pickups where source = $1 and feishu_record_id is not null',
    [keys.orders],
  )).rows).toEqual([{ id: 'ORDER-FIXTURE-MARK' }])
})
