import { daysBetween, dateOnly } from '../../shared/dates.js'
import { badRequest, HttpError } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { lockWeeklySnapshot } from './shipmentWeeklyScheduleService.js'

export async function saveShipmentDelay(client: Queryable, actorId: string, id: string, input: Record<string, unknown>) {
  const { delayDays, expectedDelayDays } = input
  if (Object.keys(input).some((key) => !['delayDays', 'expectedDelayDays'].includes(key))
    || typeof delayDays !== 'number' || !Number.isSafeInteger(delayDays) || delayDays < 0
    || typeof expectedDelayDays !== 'number' || !Number.isSafeInteger(expectedDelayDays) || expectedDelayDays < 0) {
    badRequest('延迟天数必须是非负整数，请刷新后重试')
  }
  await lockWeeklySnapshot(client)
  await client.query('select id from feishu_inventory_settings for update')
  const result = await client.query<{ id: string; delay_days: number; available_date: unknown }>(
    `select line.id, line.delay_days, line.available_date from shipment_schedule_lines line
     join ${feishuShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id
     where line.id = $1 for update`, [id],
  )
  const row = result.rows[0]
  if (!row || row.delay_days !== expectedDelayDays) {
    throw new HttpError(409, '到港记录或延迟天数已更新，请刷新后重新调整')
  }
  if (delayDays > daysBetween(dateOnly(row.available_date), '9999-12-31')) badRequest('调整后的到货日期超出支持范围')
  if (delayDays === row.delay_days) return { updatedCount: 0 }
  await client.query('update shipment_schedule_lines set delay_days = $1 where id = $2', [delayDays, id])
  await logOperation(client, {
    userId: actorId, actionType: 'update', objectType: 'shipment_schedule_line', objectId: id,
    oldValue: { delayDays: row.delay_days }, newValue: { delayDays },
  })
  return { updatedCount: 1 }
}
