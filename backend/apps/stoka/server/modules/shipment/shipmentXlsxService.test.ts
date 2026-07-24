import ExcelJS from 'exceljs'
import { describe, expect, it, vi } from 'vitest'

import type { Queryable } from '../../shared/types.js'
import { previewShipmentImport } from './shipmentXlsxService.js'

async function workbookWithEtaPodOverride() {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('船期安排')
  sheet.addRow([
    '船期编号',
    '到港港口',
    '目标仓库',
    '产品名称',
    '数量吨',
    '预计到港日期',
    '预计到港周数',
    'ETA POD',
    '可能延迟到港天数',
    '海关抽检查验天数',
    '清关时间天数',
    'CIQ 发证过程天数',
    '港口运输入仓天数',
    '备注',
  ])
  sheet.addRow([
    'SHIP-IMPORT-1',
    '上海',
    '上海仓',
    '土维艺起酥油',
    40,
    new Date('2026-08-01T00:00:00Z'),
    '2026W32',
    new Date('2026-08-18T00:00:00Z'),
    0,
    1,
    7,
    0,
    3,
    '',
  ])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function workbookWithEtaPodOnly() {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('船期安排')
  sheet.addRow([
    '船期编号',
    '到港港口',
    '目标仓库',
    '产品名称',
    '数量吨',
    'ETA POD',
    '可能延迟到港天数',
    '海关抽检查验天数',
    '清关时间天数',
    'CIQ 发证过程天数',
    '港口运输入仓天数',
    '备注',
  ])
  sheet.addRow([
    'SHIP-IMPORT-2',
    '上海',
    '上海仓',
    '土维艺起酥油',
    40,
    new Date('2026-08-22T00:00:00Z'),
    0,
    1,
    7,
    0,
    3,
    '',
  ])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function previewPool(): Queryable {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('from products')) {
        return {
          rows: [{ id: 'SKU-001', product_name: '土维艺起酥油', product_code: 'SKU-001' }],
          rowCount: 1,
        }
      }
      if (sql.includes('from warehouses')) {
        return {
          rows: [{
            id: 'WH-001',
            warehouse_name: '上海仓',
            warehouse_code: 'WH-001',
            port_name: '上海',
          }],
          rowCount: 1,
        }
      }
      if (sql.includes('from shipments')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    }),
  } as unknown as Queryable
}

describe('shipment workbook import', () => {
  it('prioritizes ETA POD when the uploaded workbook also contains planned date fields', async () => {
    const result = await previewShipmentImport(previewPool(), await workbookWithEtaPodOverride())

    expect(result).toMatchObject({
      summary: { importRows: 1, errorRows: 0 },
      rows: [{ shipmentCode: 'SHIP-IMPORT-1', eta: '2026-08-18' }],
    })
  })

  it('accepts ETA POD as the only arrival date column', async () => {
    const result = await previewShipmentImport(previewPool(), await workbookWithEtaPodOnly())

    expect(result).toMatchObject({
      summary: { importRows: 1, errorRows: 0 },
      rows: [{ shipmentCode: 'SHIP-IMPORT-2', eta: '2026-08-22' }],
    })
  })
})
