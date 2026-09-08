import { installCurrentFeishuInventorySource } from '../../../tests/fixtures/feishuInventorySource'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql'
import { getSkuTrend } from '../inspection/inspectionService'
import { getWarehouseInventoryHistory } from '../warehouseInventory/warehouseInventoryService'

async function createTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported test date format')
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()

  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values
       ('PROD-SUPERSESSION', 'P-SUPERSESSION', '纠错测试产品', '纠错系列', '10kg/箱', 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
       (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values
       ('WH-SUPERSESSION', 'WH-SUPERSESSION', '纠错测试仓', '上海港', '华东', '港口大仓', 'active')`,
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
        allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, status)
     values
       ('INV-SUPERSESSION', 'WH-SUPERSESSION', 'PROD-SUPERSESSION', 50, 50,
        0, 0, 0, '2026-06-09', 'normal')`,
  )
  await pool.query(
    `insert into inventory_snapshots
       (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton,
        frozen_qty_ton, safety_stock_qty_ton, balance_date, snapshot_at, superseded_at, source)
     values
       ('SNAP-WRONG-DATE', 'WH-SUPERSESSION', 'PROD-SUPERSESSION', 120, 10,
        0, 0, '2026-06-10', '2026-06-12T08:00:00Z', '2026-06-13T08:00:00Z', 'inventory_xlsx'),
       ('SNAP-CORRECT-DATE', 'WH-SUPERSESSION', 'PROD-SUPERSESSION', 50, 0,
        0, 0, '2026-06-09', '2026-06-13T08:00:00Z', null, 'manual_date_correction')`,
  )

  // The replay assertion assumes confirmed zero inbound, not an unknown schedule.
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current)
    values ('SUPERSESSION-EMPTY-SCHEDULE', '2026-06-09', 2026, 'SUPERSESSION-TEMPLATE',
      'Confirmed empty schedule', '{}'::jsonb, 'fixture-supersession-empty', true)`)

  await installCurrentFeishuInventorySource(pool, {snapshotId: 'SUPERSESSION-EMPTY-SCHEDULE', inventoryIds: ['INV-SUPERSESSION'], historyIds: ['SNAP-CORRECT-DATE']})
  return pool
}

describe('superseded inventory snapshot reads', () => {
  it('preserves correction evidence without exposing the old date as an active history or opening point', async () => {
    const pool = await createTestPool()
    try {
      const history = await getWarehouseInventoryHistory(pool, 'WH-SUPERSESSION', {
        productId: 'PROD-SUPERSESSION',
      })
      expect(history.points.map((point) => point.id)).toEqual(['SNAP-CORRECT-DATE'])

      const trend = await getSkuTrend(pool, {
        productId: 'PROD-SUPERSESSION',
        warehouseId: 'WH-SUPERSESSION',
        from: '2026-06-10',
        to: '2026-06-10',
        today: '2026-06-17',
        planModel: 'iso_week_linear',
      })
      expect(trend.openingInventoryQtyTon).toBe('50.000')
      expect(trend.openingInventoryWarning).toContain('从 D+1 回放')

      const evidence = await pool.query<{
        balance_date: Date
        on_hand_qty_ton: string
        superseded_at: Date | null
      }>(
        `select balance_date, on_hand_qty_ton, superseded_at
         from inventory_snapshots
         where id = 'SNAP-WRONG-DATE'`,
      )
      expect(evidence.rows[0]?.balance_date.toISOString().slice(0, 10)).toBe('2026-06-10')
      expect(Number(evidence.rows[0]?.on_hand_qty_ton)).toBe(120)
      expect(evidence.rows[0]?.superseded_at).not.toBeNull()
    } finally {
      await pool.end()
    }
  })
})
