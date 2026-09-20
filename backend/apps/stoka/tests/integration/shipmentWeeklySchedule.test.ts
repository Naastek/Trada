import { installCurrentFeishuInventorySource } from '../fixtures/feishuInventorySource'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import {
  listWeeklyShipmentSchedule,
  listWeeklyShipmentSnapshots,
} from '../../server/modules/shipment/shipmentWeeklyScheduleService'

const templateId = 'INV-IMPORT-TPL-AASTAR'
describe('weekly shipment schedule snapshots', () => {
  it('returns each shipment line with its own sheet transit date and exposes the mixed-date range', async () => {
    const { pool } = await createSeededTestApp()
    await pool.query(
      `insert into shipment_schedule_snapshots
         (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, sheet_sources, is_current, confirmed_by)
       values ('MIXED-DATE-SNAPSHOT', '2026-09-01', 2026, $1, '混合日期快照', '{}'::jsonb, 'fixture-mixed-date', $2::jsonb, true, 'USER-ADMIN')`,
      [templateId, JSON.stringify([
        { sheetName: '土维艺', productId: 'SKU-001', inventoryDate: '2026-09-01', transitDate: '2026-09-02', scheduleYear: 2026 },
        { sheetName: '紫维艺', productId: 'SKU-002', inventoryDate: '2026-09-03', transitDate: '2026-09-04', scheduleYear: 2026 },
      ])],
    )
    await pool.query(
      `insert into shipment_schedule_lines
         (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
       values ('MIXED-DATE-1', 'MIXED-DATE-SNAPSHOT', 'SKU-001', 'WH-001', 8, 2026, 36, '2026-09-06', '土维艺', 3, 'D'),
              ('MIXED-DATE-2', 'MIXED-DATE-SNAPSHOT', 'SKU-002', 'WH-001', 12, 2026, 36, '2026-09-06', '紫维艺', 3, 'D')`,
    )

    await installCurrentFeishuInventorySource(pool, {snapshotId: 'MIXED-DATE-SNAPSHOT'})
    expect(await listWeeklyShipmentSchedule(pool)).toEqual(expect.arrayContaining([
      expect.objectContaining({ product_id: 'SKU-001', snapshot_date: '2026-09-02' }),
      expect.objectContaining({ product_id: 'SKU-002', snapshot_date: '2026-09-04' }),
    ]))
    expect(await listWeeklyShipmentSnapshots(pool)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'MIXED-DATE-SNAPSHOT', snapshot_date: '2026-09-01', snapshot_date_start: '2026-09-02', snapshot_date_end: '2026-09-04', source_count: 2 }),
    ]))
    await pool.query(`insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields)
      values ('PIN-1','shipment_schedule_lines','MIXED-DATE-1','[]'::jsonb,'{"productName":"当时的产品","warehouseName":"当时的仓库"}'::jsonb),
             ('PIN-2','shipment_schedule_lines','MIXED-DATE-2','[]'::jsonb,'{"productName":null,"warehouseName":null}'::jsonb)`)
    await pool.query("update products set product_name='当前产品名' where id in ('SKU-001','SKU-002')")
    await pool.query("update warehouses set warehouse_name='当前仓库名' where id='WH-001'")
    expect(await listWeeklyShipmentSchedule(pool)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'MIXED-DATE-1', product_name: '当时的产品', warehouse_name: '当时的仓库' }),
      expect.objectContaining({ id: 'MIXED-DATE-2', product_name: '当时名称未记录', warehouse_name: '当时名称未记录' }),
    ]))
  })

})
