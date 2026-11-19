import { describe, expect, it } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { mapOrderRecords, mapPlanRecords, parseFeishuDate, parsePlanMonthRange, unwrapFeishuText } from './feishuBitableMapping.js'

function mappingPool(product: { package_unit?: string; box_weight_kg?: string | null } = {}, additionalProducts: { id: string; code: string; name: string; box_weight_kg: string; package_unit: string }[] = []) {
  return {
    query: async (sql: string) => {
      if (sql.includes('from customers')) return { rows: [{ id: 'CUST-001', code: 'CUSTOMER-01', name: '客户主数据' }] }
      if (sql.includes('from products')) return { rows: [{
        id: 'PROD-001', code: 'PRODUCT-01', name: '产品主数据', box_weight_kg: '16', ...product,
      }, ...additionalProducts] }
      if (sql.includes('from warehouses')) return { rows: [{ id: 'WH-001', code: 'WAREHOUSE-01', name: '仓库主数据' }] }
      return { rows: [] }
    },
  } as unknown as Queryable
}

const planMapping = {
  customer: '客户', product: '产品', planDate: '月份', warehouse: '大仓', quantity: '箱数',
  customerMapping: { 飞书客户: 'CUST-001' },
  productMapping: { 飞书产品: 'PROD-001' },
  warehouseMapping: { 飞书大仓: 'WH-001' },
}

const orderMapping = {
  customer: '客户', product: '产品', outboundDate: '出货日期', warehouse: '大仓', quantity: '箱数', remark: '备注',
  customerMapping: { 飞书客户: 'CUST-001' },
  productMapping: { 飞书产品: 'PROD-001' },
  warehouseMapping: { 飞书大仓: 'WH-001' },
}

describe('Feishu Bitable box-count mapping', () => {
  it.each([0, '0'])('accepts explicit zero plan boxes (%j) as no demand', async (boxes) => {
    const result = await mapPlanRecords(mappingPool(), [{
      recordId: 'rec-zero-plan',
      fields: { 客户: '飞书客户', 产品: '飞书产品', 月份: '2026-10', 大仓: '飞书大仓', 箱数: boxes },
    }], planMapping)
    expect(result.issues).toEqual([])
    expect(result.drafts[0]).toMatchObject({ totalBoxQty: 0, totalQtyTon: '0.000',
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 0 }] })
  })

  it('derives plan tons from the product master data and ignores an unselected ton column', async () => {
    const result = await mapPlanRecords(mappingPool(), [{
      recordId: 'rec-plan',
      fields: { 客户: '飞书客户', 产品: '飞书产品', 月份: '2026-10', 大仓: '飞书大仓', 箱数: 100, '数量（吨）': 999 },
    }], planMapping)

    expect(result.issues).toEqual([])
    expect(result.drafts[0]).toMatchObject({
      customerId: 'CUST-001', productId: 'PROD-001', totalBoxQty: 100, totalQtyTon: '1.600',
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
    })
  })

  it.each([
    { field: '同步产品', values: ['产品主数据 16KG/箱', '产品主数据 20KG/箱'] },
    { field: '同步产品编号', values: ['FP-000001', 'FP-000002'] },
  ])('uses $field to distinguish product packaging in plans and orders', async ({ field, values }) => {
    const pool = mappingPool({ package_unit: '箱' }, [{
      id: 'PROD-002', code: 'PRODUCT-02', name: '产品主数据', box_weight_kg: '20', package_unit: '箱',
    }])
    const productMapping = { [values[0]!]: 'PROD-001', [values[1]!]: 'PROD-002' }
    const records = values.map((value, index) => ({
      recordId: `rec-${index}`,
      fields: { 客户: '飞书客户', [field]: [{ text: value }], 月份: '2026-10', 出货日期: '2026-10-12', 大仓: '飞书大仓', 箱数: 100 },
    }))
    const multiple = { recordId: 'rec-multiple', fields: { ...records[0]!.fields, [field]: values } }

    const plans = await mapPlanRecords(pool, [...records, multiple], { ...planMapping, product: field, productMapping })
    const orders = await mapOrderRecords(pool, [...records, multiple], { ...orderMapping, product: field, productMapping })

    const multipleProductIssue = [{ recordId: 'rec-multiple', message: expect.stringContaining('产品必须选择一个选项') }]
    expect(plans.issues).toMatchObject(multipleProductIssue)
    expect(orders.issues).toMatchObject(multipleProductIssue)
    expect(plans.drafts.map(({ productId, totalQtyTon }) => [productId, totalQtyTon])).toEqual([
      ['PROD-001', '1.600'], ['PROD-002', '2.000'],
    ])
    expect(orders.drafts.map(({ productId, qtyTon }) => [productId, qtyTon])).toEqual([
      ['PROD-001', '1.600'], ['PROD-002', '2.000'],
    ])
  })

  it('requires explicit customer, product, and warehouse mappings', async () => {
    const result = await mapOrderRecords(mappingPool(), [{
      recordId: 'rec-unmapped',
      fields: { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-12', 箱数: 100 },
    }], { ...orderMapping, customerMapping: {} })

    expect(result.drafts).toEqual([])
    expect(result.issues[0]?.message).toContain('客户“飞书客户”尚未在设置中手动匹配')
  })

  it('fails closed when box count cannot truthfully become tonnage', async () => {
    const base = { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-12', 箱数: 100 }
    const nonBox = await mapOrderRecords(mappingPool({ package_unit: '桶' }), [{ recordId: 'rec-barrel', fields: base }], orderMapping)
    expect(nonBox.issues[0]?.message).toContain('当前飞书只支持以箱数同步')

    const missingWeight = await mapOrderRecords(mappingPool({ box_weight_kg: null }), [{ recordId: 'rec-weight', fields: base }], orderMapping)
    expect(missingWeight.issues[0]?.message).toContain('重量换算待配置')

    const invalidBoxCount = await mapOrderRecords(mappingPool(), [{ recordId: 'rec-fraction', fields: { ...base, 箱数: '100.5' } }], orderMapping)
    expect(invalidBoxCount.issues[0]?.message).toContain('必须是正整数')

    const missingBoxCount = await mapOrderRecords(mappingPool(), [{ recordId: 'rec-missing', fields: { ...base, 箱数: '' } }], orderMapping)
    expect(missingBoxCount.issues[0]?.message).toContain('箱数未填写')
  })

  it('accepts date-only text and millisecond timestamps', () => {
    expect(parseFeishuDate('2026-10-01')).toBe('2026-10-01')
    expect(parseFeishuDate(Date.UTC(2026, 9, 1))).toBe('2026-10-01')
    expect(parseFeishuDate({ text: '2026-09-10' })).toBe('2026-09-10')
    expect(parseFeishuDate('')).toBeNull()
    expect(parseFeishuDate('not-a-date')).toBeNull()
  })

  it('interprets Feishu timestamps as Asia/Shanghai calendar dates', () => {
    expect(parseFeishuDate(1788192000000)).toBe('2026-09-01')
    expect(parsePlanMonthRange(1788192000000)).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parseFeishuDate('2026-09-01')).toBe('2026-09-01')
  })

  it('unwraps feishu complex cell values', () => {
    expect(unwrapFeishuText('简单文本')).toBe('简单文本')
    expect(unwrapFeishuText({ text: '对象文本' })).toBe('对象文本')
    expect(unwrapFeishuText({ name: '选项文本' })).toBe('选项文本')
    expect(unwrapFeishuText([{ text: '数组' }, { text: '文本' }])).toBe('数组文本')
    expect(unwrapFeishuText(null)).toBe('')
    expect(unwrapFeishuText(undefined)).toBe('')
  })

  it('parses month range automatically from first day or year-month string', () => {
    expect(parsePlanMonthRange('2026-09-01')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('2026-10-15')).toEqual({
      start: '2026-10-01',
      end: '2026-10-31',
    })
    expect(parsePlanMonthRange('2026-02-01')).toEqual({
      start: '2026-02-01',
      end: '2026-02-28',
    })
    expect(parsePlanMonthRange('2024-02-10')).toEqual({
      start: '2024-02-01',
      end: '2024-02-29',
    })
    expect(parsePlanMonthRange('2026-09')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('2026年9月')).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    })
    expect(parsePlanMonthRange('')).toBeNull()
    expect(parsePlanMonthRange('invalid-date')).toBeNull()
  })

})
