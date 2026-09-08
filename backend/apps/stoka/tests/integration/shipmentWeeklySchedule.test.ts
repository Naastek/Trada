// @vitest-environment node
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import {
  confirmWeeklyShipmentSchedule,
  listWeeklyShipmentSchedule,
  listWeeklyShipmentSnapshots,
  previewWeeklyShipmentSchedule,
} from '../../server/modules/shipment/shipmentWeeklyScheduleService'

const templateId = 'INV-IMPORT-TPL-AASTAR'
const warehouseRows = ['CHONGQING', 'DALIAN', 'QINGDAO', 'SHANGHAI', 'WUHAN', 'XIAMEN', 'XINGANG', 'HUANGPU\nSHEKOU']

async function weeklyWorkbook(firstWeek: number, quantity: number, options: { includePurple?: boolean; cValue?: number } = {}) {
  const workbook = new ExcelJS.Workbook()
  for (const sheetName of options.includePurple === false ? ['土维艺'] : ['土维艺', '紫维艺']) {
    const sheet = workbook.addWorksheet(sheetName)
    sheet.addRow(['产品', '仓库', '库存（忽略）', '在途', '在途'])
    sheet.addRow(['产品', '仓库', '库存（忽略）', firstWeek, firstWeek + 1])
    warehouseRows.forEach((warehouse, index) => {
      sheet.addRow([null, warehouse, options.cValue ?? 999, index === 0 ? quantity : 0, 0])
    })
    sheet.addRow([null, '合计：', 9999, quantity, 0])
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('weekly shipment schedule snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-02T04:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('uses only D onward, makes Sunday available, and atomically replaces the current forecast', async () => {
    const { pool } = await createSeededTestApp()
    const first = await weeklyWorkbook(36, 12.345, { cValue: 999_999 })
    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', first, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })
    expect(preview.errors).toEqual([])
    expect(preview.summary).toMatchObject({ arrivalRows: 2, totalQuantityTon: '24.690', zeroCells: 30 })
    expect(preview.rows).toContainEqual(expect.objectContaining({ scheduleWeek: 36, availableDate: '2026-09-06', quantityTon: '12.345' }))
    const confirmed = await confirmWeeklyShipmentSchedule(pool, 'USER-ADMIN', first, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
      confirmationToken: preview.confirmationToken,
    })
    expect(confirmed).toMatchObject({ importedRows: 2, totalQuantityTon: '24.690' })
    const firstCurrentRows = await listWeeklyShipmentSchedule(pool)
    expect(firstCurrentRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ available_date: '2026-09-06', snapshot_date: '2026-09-01' }),
    ]))

    const second = await weeklyWorkbook(37, 20)
    const nextPreview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', second, {
      templateId,
      snapshotDate: '2026-09-02',
      scheduleYear: 2026,
    })
    expect(nextPreview.errors).toEqual([])
    await confirmWeeklyShipmentSchedule(pool, 'USER-ADMIN', second, {
      templateId,
      snapshotDate: '2026-09-02',
      scheduleYear: 2026,
      confirmationToken: nextPreview.confirmationToken,
    })
    const currentRows = await listWeeklyShipmentSchedule(pool)
    expect(currentRows).toHaveLength(2)
    expect(currentRows).toEqual(expect.arrayContaining([expect.objectContaining({ schedule_week: 37, quantity_ton: '20.000' })]))
    const snapshots = await listWeeklyShipmentSnapshots(pool)
    expect(snapshots).toHaveLength(2)
    expect(snapshots[0]).toMatchObject({ snapshot_date: '2026-09-02' })
    expect(snapshots.filter((row: { is_current: boolean }) => row.is_current)).toHaveLength(1)
  })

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

    expect(await listWeeklyShipmentSchedule(pool)).toEqual(expect.arrayContaining([
      expect.objectContaining({ product_id: 'SKU-001', snapshot_date: '2026-09-02' }),
      expect.objectContaining({ product_id: 'SKU-002', snapshot_date: '2026-09-04' }),
    ]))
    expect(await listWeeklyShipmentSnapshots(pool)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'MIXED-DATE-SNAPSHOT', snapshot_date: '2026-09-01', snapshot_date_start: '2026-09-02', snapshot_date_end: '2026-09-04', source_count: 2 }),
    ]))
  })

  it('fails closed for a missing template sheet and cannot reuse a preview receipt', async () => {
    const { pool } = await createSeededTestApp()
    const incomplete = await weeklyWorkbook(36, 10, { includePurple: false })
    const failed = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', incomplete, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })
    expect(failed.confirmationToken).toBeUndefined()
    expect(failed.errors).toEqual(expect.arrayContaining([expect.objectContaining({ sheetName: '紫维艺' })]))

    const complete = await weeklyWorkbook(36, 10)
    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', complete, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })
    await confirmWeeklyShipmentSchedule(pool, 'USER-ADMIN', complete, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
      confirmationToken: preview.confirmationToken,
    })
    await expect(confirmWeeklyShipmentSchedule(pool, 'USER-ADMIN', complete, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
      confirmationToken: preview.confirmationToken,
    })).rejects.toThrow('船期导入预检已失效')
  })

  it('does not silently drop cargo when B or the week header is blank', async () => {
    const { pool } = await createSeededTestApp()
    const buffer = await weeklyWorkbook(36, 10)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
    const soil = workbook.getWorksheet('土维艺')!
    soil.getRow(3).getCell(2).value = null
    soil.getRow(3).getCell(4).value = 8
    soil.getRow(2).getCell(5).value = null
    soil.getRow(4).getCell(5).value = 7
    const malformed = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', malformed, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })

    expect(preview.confirmationToken).toBeUndefined()
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 3, column: 'B' }),
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 4, column: 'E' }),
    ]))
    for (const error of preview.errors) {
      expect(error.message).not.toMatch(/Sheet|ISO|[A-Z] 列/)
    }
  })

  it('rejects an out-of-range week header without naming a spreadsheet column or ISO', async () => {
    const { pool } = await createSeededTestApp()
    const buffer = await weeklyWorkbook(36, 10)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
    workbook.getWorksheet('土维艺')!.getRow(2).getCell(4).value = 99
    workbook.getWorksheet('紫维艺')!.getRow(2).getCell(4).value = 99
    const outOfRange = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', outOfRange, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })

    expect(preview.confirmationToken).toBeUndefined()
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 2, column: 'D', message: expect.stringContaining('周数表头') }),
    ]))
    for (const error of preview.errors) {
      expect(error.message).not.toMatch(/Sheet|ISO|[A-Z] 列/)
    }
  })

  it('rolls a valid final ISO week into next year and rejects a future snapshot date', async () => {
    const { pool } = await createSeededTestApp()
    const buffer = await weeklyWorkbook(53, 10)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
    workbook.getWorksheet('土维艺')!.getRow(2).getCell(5).value = 1
    workbook.getWorksheet('紫维艺')!.getRow(2).getCell(5).value = 1
    workbook.getWorksheet('土维艺')!.getRow(3).getCell(5).value = 3
    const rollover = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', rollover, {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })
    expect(preview.errors).toEqual([])
    expect(preview.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ scheduleYear: 2027, scheduleWeek: 1, availableDate: '2027-01-10' }),
    ]))
    await expect(previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', rollover, {
      templateId,
      snapshotDate: '2026-09-03',
      scheduleYear: 2026,
    })).rejects.toThrow('快照日期不能晚于当前业务日期')
  })

  it('rejects a week-one header unless it follows that ISO year’s final week', async () => {
    const { pool } = await createSeededTestApp()
    const buffer = await weeklyWorkbook(36, 10)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
    workbook.getWorksheet('土维艺')!.getRow(2).getCell(5).value = 1
    workbook.getWorksheet('紫维艺')!.getRow(2).getCell(5).value = 1

    const preview = await previewWeeklyShipmentSchedule(pool, 'USER-ADMIN', Buffer.from(await workbook.xlsx.writeBuffer()), {
      templateId,
      snapshotDate: '2026-09-01',
      scheduleYear: 2026,
    })

    expect(preview.confirmationToken).toBeUndefined()
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 2, column: 'E', message: expect.stringContaining('连续递增') }),
    ]))
  })
})
