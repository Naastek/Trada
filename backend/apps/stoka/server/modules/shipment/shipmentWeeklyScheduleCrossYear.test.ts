// @vitest-environment node
import ExcelJS from 'exceljs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { parseShipmentWorkbook } from './shipmentWeeklyScheduleService.js'
import type { InventoryImportTemplate } from '../inventory/inventoryImportTemplateService.js'

const template: InventoryImportTemplate = {
  id: 'feishu-source:test',
  name: '飞书库存与在途',
  isDefault: false,
  totalRowPolicy: 'ignore',
  sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
  ignoredSheetNames: [],
  warehouseColumn: 'B',
  quantityColumn: 'C',
  dataStartRow: 3,
  quantityUnit: 'ton',
  warehouseMappings: { SHANGHAI: 'WH-001' },
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
}

async function workbookStartingAtWeekOne() {
  const workbook = new ExcelJS.Workbook()
  for (const sheetName of ['土维艺', '紫维艺']) {
    const sheet = workbook.addWorksheet(sheetName)
    sheet.addRow(['产品', '仓库', '库存（忽略）', '在途', '在途'])
    sheet.addRow(['产品', '仓库', '库存（忽略）', 1, 2])
    sheet.addRow([null, 'SHANGHAI', null, 8, 12])
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function sources(transitDate: string) {
  return [
    { sheetName: '土维艺', productId: 'SKU-001', inventoryDate: transitDate, transitDate, scheduleYear: 2026 },
    { sheetName: '紫维艺', productId: 'SKU-002', inventoryDate: transitDate, transitDate, scheduleYear: 2026 },
  ]
}

describe('weekly shipment sheet source dates across ISO years', () => {
  afterEach(() => vi.useRealTimers())

  it('reads a final-ISO-week source that starts at W1 as next ISO year W1 and W2', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T04:00:00Z'))
    const pool = await createTestPool()

    const parsed = await parseShipmentWorkbook(pool, await workbookStartingAtWeekOne(), {
      snapshotDate: '2026-12-30', scheduleYear: 2026,
    }, sources('2026-12-30'), template)

    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'SKU-001', scheduleYear: 2027, scheduleWeek: 1, availableDate: '2027-01-10', quantityTon: '8.000' }),
      expect.objectContaining({ productId: 'SKU-001', scheduleYear: 2027, scheduleWeek: 2, availableDate: '2027-01-17', quantityTon: '12.000' }),
      expect.objectContaining({ productId: 'SKU-002', scheduleYear: 2027, scheduleWeek: 1, availableDate: '2027-01-10', quantityTon: '8.000' }),
      expect.objectContaining({ productId: 'SKU-002', scheduleYear: 2027, scheduleWeek: 2, availableDate: '2027-01-17', quantityTon: '12.000' }),
    ]))
  })

  it('does not reinterpret an ordinary W1 source as next year to bypass the stale-arrival guard', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-08T04:00:00Z'))
    const pool = await createTestPool()

    const parsed = await parseShipmentWorkbook(pool, await workbookStartingAtWeekOne(), {
      snapshotDate: '2026-09-08', scheduleYear: 2026,
    }, sources('2026-09-08'), template)

    expect(parsed.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 3, message: '非零到港量不能早于本次快照日期' }),
      expect.objectContaining({ sheetName: '紫维艺', rowNumber: 3, message: '非零到港量不能早于本次快照日期' }),
    ]))
    expect(parsed.rows).toEqual([])
  })
})
