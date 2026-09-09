import type { Queryable } from '../../server/shared/types'

type WeeklyShipmentFixture = {
  snapshotId: string
  lineId: string
  productId: string
  warehouseId: string
  quantityTon: number
  scheduleYear: number
  scheduleWeek: number
  availableDate: string
  snapshotDate?: string
}

/** Inserts the current weekly-arrival forecast directly for pg-mem integration tests. */
export async function insertCurrentWeeklyShipmentFixture(pool: Queryable, fixture: WeeklyShipmentFixture) {
  const sourceRules = { id: 'FEISHU-WEEKLY-FIXTURE', name: '飞书周度到货示例' }

  await pool.query(
    `insert into shipment_schedule_snapshots
       (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, true, 'USER-ADMIN')`,
    [
      fixture.snapshotId,
      fixture.snapshotDate ?? fixture.availableDate,
      fixture.scheduleYear,
      sourceRules.id,
      sourceRules.name,
      JSON.stringify({ templateId: sourceRules.id, fixture: true }),
      `fixture-${fixture.snapshotId}`,
    ],
  )
  await pool.query(
    `insert into shipment_schedule_lines
       (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
        available_date, sheet_name, row_number, column_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, '土维艺', 3, 'D')`,
    [
      fixture.lineId,
      fixture.snapshotId,
      fixture.productId,
      fixture.warehouseId,
      fixture.quantityTon,
      fixture.scheduleYear,
      fixture.scheduleWeek,
      fixture.availableDate,
    ],
  )
}
