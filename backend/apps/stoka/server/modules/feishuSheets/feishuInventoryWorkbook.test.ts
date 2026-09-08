import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import type { InventoryImportTemplate } from '../inventory/inventoryImportTemplateService.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'
import {
  feishuWorkbookDigest,
  inspectFeishuInventoryWorkbook,
  prepareFeishuInventoryWorkbook,
} from './feishuInventoryWorkbook.js'

const template: InventoryImportTemplate = {
  id: 'TPL-1', name: '飞书库存模板', isDefault: true, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
  totalRowPolicy: 'ignore',
  sheetProductMappings: { '产品 A': 'product-a', '产品 B': 'product-b' },
  ignoredSheetNames: ['说明页'],
  warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton',
  warehouseMappings: { '上海仓': 'warehouse-sh', 'HUANGPU\nSHEKOU': 'warehouse-hp-sk' },
}

function sheet(
  sheetId: string,
  title: string,
  values: unknown[][],
  index = 0,
): FeishuSheetsWorkbook['sheets'][number] {
  return { sheetId, title, index, hidden: false, rowCount: values.length, columnCount: 5, values }
}

function validWorkbook(): FeishuSheetsWorkbook {
  return {
    spreadsheetToken: 'sht-demo', title: '库存与在途', sourceUrl: 'https://tenant.feishu.cn/sheets/sht-demo', revision: 9,
    sheets: [
      sheet('sheet-a', '产品 A', [
        ['产品 A', '仓库', '库存', '36', '37'],
        [null, null, null, 36, 37],
        [null, '上海仓', null, null, 5],
        [' 总计：', '上海仓', 1, 2, 3],
        [' 库 存 日期 ： ', 46266],
        ['船期 更新日期:', '2026年9月2日'],
        ['说明保留'],
      ]),
      sheet('sheet-b', '产品 B', [
        ['产品 B', '仓库', '库存', '36'],
        [null, null, null, 36],
        [null, '  SHEKOU\nHUANGPU ', 0, null],
        ['库存日期', '2026/8/31'],
        ['船期更新日期', '2026-09-03'],
      ], 1),
      sheet('sheet-note', '说明页', [[{ ignored: 'object is allowed here' }]], 2),
    ],
  }
}

describe('Feishu inventory workbook adapter', () => {
  it.each(['ignore', 'include'] as const)('keeps a terminal D-only control separate from business data under %s policy', async (totalRowPolicy) => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[0][3] = '在途'
    workbook.sheets[0].values.splice(4, 0, [null, null, null, 5])
    const original = structuredClone(workbook)
    const originalDigest = feishuWorkbookDigest(workbook)
    const prepared = await prepareFeishuInventoryWorkbook(workbook, { ...template, totalRowPolicy }, '2026-09-10')
    expect(prepared.transitControls).toEqual([{ sheetName: '产品 A', rowNumber: 5, sourceTotalTon: '5.000' }])
    const excel = new ExcelJS.Workbook()
    await excel.xlsx.load(prepared.buffer as unknown as Parameters<typeof excel.xlsx.load>[0])
    expect(excel.getWorksheet('产品 A')?.getCell('D5').value).toBeNull()
    expect(workbook).toEqual(original)
    expect(feishuWorkbookDigest(workbook)).toBe(originalDigest)
    workbook.sheets[0].values[4][3] = 5.001
    expect(feishuWorkbookDigest(workbook)).not.toBe(originalDigest)
  })

  it.each(['non-tail', 'extra-cell', 'wrong-heading'] as const)('preserves %s incomplete rows for domain validation', async (shape) => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[0][3] = shape === 'wrong-heading' ? '36' : '在途'
    const index = shape === 'non-tail' ? 2 : 4
    workbook.sheets[0].values.splice(index, 0, [null, null, null, 5, shape === 'extra-cell' ? 1 : null])
    const prepared = await prepareFeishuInventoryWorkbook(workbook, template, '2026-09-10')
    expect(prepared.transitControls).toEqual([])
    const excel = new ExcelJS.Workbook()
    await excel.xlsx.load(prepared.buffer as unknown as Parameters<typeof excel.xlsx.load>[0])
    expect(excel.getWorksheet('产品 A')?.getRow(index + 1).getCell(4).value).toBe(5)
  })

  it.each([-1, '#VALUE!', 1.0001, true, Infinity])('rejects invalid control value %s', async (value) => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[0][3] = '在途'
    workbook.sheets[0].values.splice(4, 0, [null, null, null, value])
    const prepared = await prepareFeishuInventoryWorkbook(workbook, template, '2026-09-10')
    expect(prepared.transitControls[0].sourceTotalTon).toBeNull()
    expect(prepared.errors.some((error) => error.rowNumber === 5)).toBe(true)
  })

  it('blocks duplicate controls instead of selecting one', async () => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[0][3] = '在途'
    workbook.sheets[0].values.splice(4, 0, [null, null, null, 5], [null, null, null, 5])
    const prepared = await prepareFeishuInventoryWorkbook(workbook, template, '2026-09-10')
    expect(prepared.errors.some((error) => error.message.includes('在途复核量只能有一行'))).toBe(true)
  })

  it('recognizes per-product dates, including the 2026-09-01 Feishu serial, without treating metadata or totals as warehouses', () => {
    const inspection = inspectFeishuInventoryWorkbook(validWorkbook(), '2026-09-10')
    const productA = inspection.sheets[0]
    const productB = inspection.sheets[1]

    expect(productA).toMatchObject({
      sheetName: '产品 A', rowCount: 7, sourceWarehouses: ['上海仓'], inventoryDate: '2026-09-01', transitDate: '2026-09-02', scheduleYear: 2026,
    })
    expect(productB).toMatchObject({
      sheetName: '产品 B', sourceWarehouses: ['HUANGPU\nSHEKOU'], inventoryDate: '2026-08-31', transitDate: '2026-09-03', scheduleYear: 2026,
    })
    expect(productA.errors).toEqual([])
    expect(productB.errors).toEqual([])
    expect(inspection.readAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('clears metadata and ignored totals while preserving row indexes, blank values, and per-sheet sources', async () => {
    const prepared = await prepareFeishuInventoryWorkbook(validWorkbook(), template, '2026-09-10')
    const excel = new ExcelJS.Workbook()
    await excel.xlsx.load(prepared.buffer as unknown as Parameters<typeof excel.xlsx.load>[0])
    const productA = excel.getWorksheet('产品 A')
    const productB = excel.getWorksheet('产品 B')

    expect(prepared.errors).toEqual([])
    expect(prepared.sheetSources).toEqual([
      { sheetId: 'sheet-a', sheetName: '产品 A', productId: 'product-a', inventoryDate: '2026-09-01', transitDate: '2026-09-02', scheduleYear: 2026 },
      { sheetId: 'sheet-b', sheetName: '产品 B', productId: 'product-b', inventoryDate: '2026-08-31', transitDate: '2026-09-03', scheduleYear: 2026 },
    ])
    expect(productA?.getRow(3).getCell(3).value).toBeNull()
    expect(productA?.getRow(3).getCell(4).value).toBeNull()
    expect(productA?.getRow(4).getCell(2).value).toBeNull()
    expect(productA?.getRow(5).getCell(1).value).toBeNull()
    expect(productA?.getRow(5).getCell(2).value).toBeNull()
    expect(productA?.getRow(7).getCell(1).value).toBe('说明保留')
    expect(productB?.getRow(3).getCell(3).value).toBe(0)
  })

  it('includes total labels in warehouse matching only when the source rule includes totals', async () => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[3] = [null, '合计', 6, 0, 3]
    expect(inspectFeishuInventoryWorkbook(workbook, '2026-09-10').sheets[0].sourceWarehouses).toEqual(['上海仓'])
    expect(inspectFeishuInventoryWorkbook(workbook, '2026-09-10', 'include').sheets[0].sourceWarehouses).toEqual(expect.arrayContaining(['上海仓', '合计']))
    const prepared = await prepareFeishuInventoryWorkbook(workbook, { ...template, totalRowPolicy: 'include' }, '2026-09-10')
    expect(prepared.inspection.sheets[0].sourceWarehouses).toContain('合计')
    const excel = new ExcelJS.Workbook()
    await excel.xlsx.load(prepared.buffer as unknown as Parameters<typeof excel.xlsx.load>[0])
    expect(excel.getWorksheet('产品 A')?.getRow(4).getCell(3).value).toBe(6)
  })

  it('reports duplicate, missing, invalid, future, and non-tail date metadata in place', () => {
    const workbook = validWorkbook()
    workbook.sheets[0].values = [
      ['产品', '仓库', '库存', '36'],
      [null, null, null, 36],
      ['库存日期', '2026-09-01', 1],
      ['库存日期', '2026/9/2'],
      ['船期更新日期', '#VALUE!'],
      [null, '上海仓', 3, 4],
    ]
    workbook.sheets[1].values = [
      ['产品', '仓库', '库存'], [null, null, null], ['库存日期', '2026-09-11'],
    ]

    const inspection = inspectFeishuInventoryWorkbook(workbook, '2026-09-10')
    expect(inspection.sheets[0].errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ rowNumber: 3, column: 'C', message: expect.stringMatching(/只能在 B 列/) }),
      expect.objectContaining({ rowNumber: 4, column: 'A', message: expect.stringMatching(/只能出现一次/) }),
      expect.objectContaining({ rowNumber: 5, column: 'B', message: expect.stringMatching(/公式返回错误/) }),
      expect.objectContaining({ rowNumber: 6, column: 'B', message: expect.stringMatching(/数据尾部/) }),
    ]))
    expect(inspection.sheets[1].errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ rowNumber: 3, column: 'B', message: expect.stringMatching(/不能晚于今天/) }),
      expect.objectContaining({ column: 'A', message: expect.stringMatching(/缺少船期更新日期/) }),
    ]))
  })

  it('does not require metadata for ignored sheets, but blocks unknown or missing sheets and duplicate product mappings', async () => {
    const workbook = validWorkbook()
    workbook.sheets.push(sheet('unknown', '未配置页', [['库存事实']], 3))
    const duplicateTemplate: InventoryImportTemplate = {
      ...template,
      sheetProductMappings: { '产品 A': 'product-a', '产品 B': 'product-a', 缺失产品页: 'product-c' },
    }

    const prepared = await prepareFeishuInventoryWorkbook(workbook, duplicateTemplate, '2026-09-10')
    expect(prepared.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '产品 A', dataType: 'mapping', message: expect.stringMatching(/多个工作表/) }),
      expect.objectContaining({ sheetName: '产品 B', dataType: 'mapping', message: expect.stringMatching(/多个工作表/) }),
      expect.objectContaining({ sheetName: '缺失产品页', dataType: 'mapping', message: expect.stringMatching(/缺少模板/) }),
      expect.objectContaining({ sheetName: '未配置页', dataType: 'source', message: expect.stringMatching(/未配置且未忽略/) }),
    ]))
    expect(prepared.errors.some((error) => error.sheetName === '说明页')).toBe(false)
    const excel = new ExcelJS.Workbook()
    await excel.xlsx.load(prepared.buffer as unknown as Parameters<typeof excel.xlsx.load>[0])
    expect(excel.getWorksheet('未配置页')?.getRow(1).getCell(1).value).toBe('库存事实')
    expect(prepared.sheetSources).toEqual([])
  })

  it('uses the transit date ISO year as the weekly schedule start year across New Year', () => {
    const workbook = validWorkbook()
    workbook.sheets[1].values[3] = ['库存日期', '2026-12-31']
    workbook.sheets[1].values[4] = ['船期更新日期', '2027/1/1']
    const inspection = inspectFeishuInventoryWorkbook(workbook, '2027-01-10')
    expect(inspection.sheets[1]).toMatchObject({ transitDate: '2027-01-01', scheduleYear: 2026 })
  })

  it('never turns unsupported cell objects into text and derives a stable digest from source content rather than generated bytes', async () => {
    const workbook = validWorkbook()
    workbook.sheets[0].values[2][2] = { formula: '1+1' }
    const prepared = await prepareFeishuInventoryWorkbook(workbook, template, '2026-09-10')
    expect(prepared.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '产品 A', rowNumber: 3, dataType: 'source', message: expect.stringMatching(/对象或数组/) }),
    ]))

    const first = validWorkbook()
    const reordered: FeishuSheetsWorkbook = {
      ...validWorkbook(),
      sheets: [...validWorkbook().sheets].reverse().map((item) => item.sheetId === 'sheet-note'
        ? { ...item, values: [[{ ignored: 'object is allowed here' }]] }
        : item),
    }
    expect(feishuWorkbookDigest(first)).toBe(feishuWorkbookDigest(reordered))
    reordered.sheets.find((item) => item.sheetId === 'sheet-a')!.values[2][1] = '变更仓库'
    expect(feishuWorkbookDigest(first)).not.toBe(feishuWorkbookDigest(reordered))
  })
})
