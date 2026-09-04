import { describe, expect, it } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import {
  mapOrderRecords,
  mapPlanRecords,
  parseFeishuDate,
  parsePlanMonthRange,
  unwrapFeishuText,
} from './feishuBitableMapping.js'

function manualMappingPool() {
  return {
    query: async (sql: string) => {
      if (sql.includes('from customers')) {
        return { rows: [{ id: 'CUST-001', code: 'CUSTOMER-01', name: '客户主数据' }] }
      }
      if (sql.includes('from products')) {
        return { rows: [{ id: 'PROD-001', code: 'PRODUCT-01', name: '产品主数据', box_weight_kg: '16' }] }
      }
      if (sql.includes('from warehouses')) {
        return { rows: [{ id: 'WH-001', code: 'WAREHOUSE-01', name: '仓库主数据' }] }
      }
      return { rows: [] }
    },
  } as unknown as Queryable
}

function barrelProductManualMappingPool() {
  return {
    query: async (sql: string) => {
      if (sql.includes('from customers')) return { rows: [{ id: 'CUST-001', code: 'CUSTOMER-01', name: '客户主数据' }] }
      if (sql.includes('from products')) return { rows: [{ id: 'PROD-BARREL', code: 'PRODUCT-BARREL', name: '桶装产品', box_weight_kg: '16', package_unit: '桶' }] }
      if (sql.includes('from warehouses')) return { rows: [{ id: 'WH-001', code: 'WAREHOUSE-01', name: '仓库主数据' }] }
      return { rows: [] }
    },
  } as unknown as Queryable
}

const manualPlanMapping = {
  customer: '客户',
  product: '产品',
  planDate: '月份',
  warehouse: '大仓',
  totalQtyTon: '',
  totalBoxQty: '',
  planStartDate: '',
  planEndDate: '',
  templateName: '',
  quantity: '数量',
  unit: '单位',
  customerMapping: { 飞书客户: 'CUST-001' },
  productMapping: { 飞书产品: 'PROD-001' },
  warehouseMapping: { 飞书大仓: 'WH-001' },
  unitMapping: { 箱: 'box', 千克: 'kilogram', 吨: 'ton' },
}

const manualOrderMapping = {
  customer: '客户',
  product: '产品',
  outboundDate: '出货日期',
  warehouse: '大仓',
  qtyTon: '',
  boxQty: '',
  remark: '',
  quantity: '数量',
  unit: '单位',
  customerMapping: { 飞书客户: 'CUST-001' },
  productMapping: { 飞书产品: 'PROD-001' },
  warehouseMapping: { 飞书大仓: 'WH-001' },
  unitMapping: { 箱: 'box', 千克: 'kilogram', 吨: 'ton' },
}

describe('feishu bitable field parsing', () => {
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

  it('maps plan and order records using customerMapping when direct match fails', async () => {
    const mockPool = {
      query: async (sql: string) => {
        if (sql.includes('from customers')) {
          return {
            rows: [
              { id: 'CUST-001', code: 'ZX-OFFICIAL', name: '上海正新食品有限公司' },
            ],
          }
        }
        if (sql.includes('from products')) {
          return {
            rows: [
              { id: 'PROD-001', code: 'OIL-001', name: '特制起酥油', box_weight_kg: '20' },
            ],
          }
        }
        if (sql.includes('from warehouses')) {
          return {
            rows: [
              { id: 'WH-001', code: 'SH-WH', name: '上海港口仓' },
            ],
          }
        }
        return { rows: [] }
      },
    } as unknown as Queryable

    const planRecords = [
      {
        recordId: 'rec-001',
        fields: {
          客户: '正新',
          产品: '起酥油简称',
          月份: '2026-10',
          大仓: '上海港口仓',
          吨数: 20,
        },
      },
    ]

    // Without customerMapping, '正新' fails
    const unmapped = await mapPlanRecords(mockPool, planRecords, {
      customer: '客户',
      product: '产品',
      planDate: '月份',
      warehouse: '大仓',
      totalQtyTon: '吨数',
      productMapping: { 起酥油简称: 'PROD-001' },
    })
    expect(unmapped.issues.length).toBe(1)
    expect(unmapped.issues[0].message).toContain('客户“正新”无法匹配 Stoka 主数据')

    // With customerMapping, '正新' -> CUST-001 succeeds
    const mapped = await mapPlanRecords(mockPool, planRecords, {
      customer: '客户',
      product: '产品',
      planDate: '月份',
      warehouse: '大仓',
      totalQtyTon: '吨数',
      customerMapping: { 正新: 'CUST-001' },
      productMapping: { 起酥油简称: 'PROD-001' },
    })
    expect(mapped.issues).toEqual([])
    expect(mapped.drafts[0].customerId).toBe('CUST-001')
    expect(mapped.drafts[0].productId).toBe('PROD-001')

    // Test order mapping with customerMapping
    const orderRecords = [
      {
        recordId: 'rec-ord-001',
        fields: {
          客户: '正新',
          产品: '起酥油简称',
          出货日期: '2026-10-15',
          大仓: '上海港口仓',
          吨数: 10,
        },
      },
    ]
    const mappedOrder = await mapOrderRecords(mockPool, orderRecords, {
      customer: '客户',
      product: '产品',
      outboundDate: '出货日期',
      warehouse: '大仓',
      qtyTon: '吨数',
      customerMapping: { 正新: 'CUST-001' },
      productMapping: { 起酥油简称: 'PROD-001' },
    })
    expect(mappedOrder.issues).toEqual([])
    expect(mappedOrder.drafts[0].customerId).toBe('CUST-001')
    expect(mappedOrder.drafts[0].productId).toBe('PROD-001')
  })

  it('automatically matches master data by prefix when unique', async () => {
    const mockPool = {
      query: async (sql: string) => {
        if (sql.includes('from customers')) {
          return {
            rows: [
              { id: 'CUST-002', code: 'ZX-CHICKEN', name: '正新鸡排' },
            ],
          }
        }
        if (sql.includes('from products')) {
          return {
            rows: [
              { id: 'PROD-001', code: 'OIL-001', name: '土维艺起酥油', box_weight_kg: '20' },
            ],
          }
        }
        if (sql.includes('from warehouses')) {
          return {
            rows: [
              { id: 'WH-002', code: '03-cq', name: '重庆仓' },
            ],
          }
        }
        return { rows: [] }
      },
    } as unknown as Queryable

    const planRecords = [
      {
        recordId: 'rec-prefix-001',
        fields: {
          '计划 ID': 'PLAN20260903009',
          '客户': '正新',
          '产品': '土维艺起酥油',
          '月份': '2026-09',
          '仓库': 'CHONGQING',
          '数量（吨）': 15,
        },
      },
    ]

    const mapped = await mapPlanRecords(mockPool, planRecords, {
      customer: '客户',
      product: '产品',
      planDate: '月份',
      warehouse: '仓库',
      totalQtyTon: '数量（吨）',
    })

    expect(mapped.issues).toEqual([])
    expect(mapped.drafts.length).toBe(1)
    expect(mapped.drafts[0].customerId).toBe('CUST-002')
    expect(mapped.drafts[0].splits[0].warehouseId).toBe('WH-002')
  })

  it('uses explicit manual mappings and converts 100 boxes at 16kg to 1.600 tons', async () => {
    const mapped = await mapPlanRecords(manualMappingPool(), [{
      recordId: 'rec-manual-plan',
      fields: {
        客户: [{ text: '飞书客户' }],
        产品: [{ text: '飞书产品' }],
        月份: '2026-10',
        大仓: [{ name: '飞书大仓' }],
        数量: 100,
        单位: [{ text: '箱' }],
      },
    }], manualPlanMapping)

    expect(mapped.issues).toEqual([])
    expect(mapped.drafts).toEqual([expect.objectContaining({
      customerId: 'CUST-001',
      productId: 'PROD-001',
      totalQtyTon: '1.600',
      totalBoxQty: 100,
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
    })])
  })

  it('converts a custom Feishu package unit only when it exactly matches the selected SKU package unit', async () => {
    const mapping = {
      ...manualOrderMapping,
      productMapping: { 飞书产品: 'PROD-BARREL' },
      unitMapping: { 桶: 'package:桶', 箱: 'box' },
    }
    const fields = { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-12', 数量: 100, 单位: '桶' }
    const mapped = await mapOrderRecords(barrelProductManualMappingPool(), [{ recordId: 'rec-barrel', fields }], mapping)
    expect(mapped.issues).toEqual([])
    expect(mapped.drafts[0]).toMatchObject({ qtyTon: '1.600', boxQty: 100, packageUnit: '桶', packageWeightKg: '16' })

    const wrongSourceUnit = await mapOrderRecords(barrelProductManualMappingPool(), [{
      recordId: 'rec-barrel-box', fields: { ...fields, 单位: '箱' },
    }], mapping)
    expect(wrongSourceUnit.issues[0]?.message).toContain('只适用于包装单位为“箱”')

    const wrongPackageTarget = await mapOrderRecords(barrelProductManualMappingPool(), [{
      recordId: 'rec-wrong-package', fields,
    }], { ...mapping, unitMapping: { 桶: 'package:车' } })
    expect(wrongPackageTarget.issues[0]?.message).toContain('与产品包装单位“桶”不一致')
  })

  it('keeps legacy box columns box-only while allowing legacy ton-only rows for another package unit', async () => {
    const mapping = {
      customer: '客户', product: '产品', warehouse: '大仓', outboundDate: '出货日期',
      qtyTon: '吨数', boxQty: '箱数', remark: '',
    }
    const base = { 客户: '客户主数据', 产品: '桶装产品', 大仓: '仓库主数据', 出货日期: '2026-10-12' }
    const legacyBoxes = await mapOrderRecords(barrelProductManualMappingPool(), [{
      recordId: 'rec-legacy-box', fields: { ...base, 箱数: 100 },
    }], mapping)
    expect(legacyBoxes.issues[0]?.message).toContain('旧订单箱数字段只适用于包装单位为“箱”')

    const legacyTon = await mapOrderRecords(barrelProductManualMappingPool(), [{
      recordId: 'rec-legacy-ton', fields: { ...base, 吨数: '1.600' },
    }], mapping)
    expect(legacyTon.issues).toEqual([])
    expect(legacyTon.drafts[0]).toMatchObject({ qtyTon: '1.600', boxQty: 100, packageUnit: '桶' })
  })

  it('converts mapped kilograms and tons without float rounding', async () => {
    const mapped = await mapOrderRecords(manualMappingPool(), [
      {
        recordId: 'rec-manual-kg',
        fields: { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-12', 数量: '1600', 单位: '千克' },
      },
      {
        recordId: 'rec-manual-ton',
        fields: { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-13', 数量: '1.600', 单位: '吨' },
      },
    ], manualOrderMapping)

    expect(mapped.issues).toEqual([])
    expect(mapped.drafts.map((draft) => [draft.qtyTon, draft.boxQty])).toEqual([
      ['1.600', 100],
      ['1.600', 100],
    ])

    const fractionalKilogram = await mapOrderRecords(manualMappingPool(), [{
      recordId: 'rec-fractional-kg',
      fields: { 客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-13', 数量: '1600.5', 单位: '千克' },
    }], manualOrderMapping)
    expect(fractionalKilogram.issues[0]?.message).toMatch(/无损换算/)
  })

  it('fails closed for missing, invalid, or unsupported manual mappings and quantities', async () => {
    const baseFields = {
      客户: '飞书客户', 产品: '飞书产品', 大仓: '飞书大仓', 出货日期: '2026-10-12', 数量: 100, 单位: '箱',
    }
    const missingCustomer = await mapOrderRecords(manualMappingPool(), [{ recordId: 'rec-missing-customer', fields: baseFields }], {
      ...manualOrderMapping,
      customerMapping: {},
    })
    expect(missingCustomer.issues[0]?.message).toMatch(/客户.*尚未.*手动匹配/)

    const invalidProductTarget = await mapOrderRecords(manualMappingPool(), [{ recordId: 'rec-invalid-product', fields: baseFields }], {
      ...manualOrderMapping,
      productMapping: { 飞书产品: 'NO-LONGER-EXISTS' },
    })
    expect(invalidProductTarget.issues[0]?.message).toMatch(/产品映射目标.*已失效/)

    const missingWarehouse = await mapOrderRecords(manualMappingPool(), [{ recordId: 'rec-missing-warehouse', fields: baseFields }], {
      ...manualOrderMapping,
      warehouseMapping: {},
    })
    expect(missingWarehouse.issues[0]?.message).toMatch(/港口大仓.*尚未.*手动匹配/)

    const planWithoutWarehouse = await mapPlanRecords(manualMappingPool(), [{
      recordId: 'rec-plan-no-warehouse',
      fields: { 客户: '飞书客户', 产品: '飞书产品', 月份: '2026-10', 大仓: '', 数量: 100, 单位: '箱' },
    }], manualPlanMapping)
    expect(planWithoutWarehouse.issues[0]?.message).toContain('缺少港口大仓')

    const unsupportedUnit = await mapOrderRecords(manualMappingPool(), [{
      recordId: 'rec-barrel', fields: { ...baseFields, 单位: '桶' },
    }], {
      ...manualOrderMapping,
      unitMapping: { ...manualOrderMapping.unitMapping, 桶: 'barrel', 车: 'truck' },
    })
    expect(unsupportedUnit.issues[0]?.message).toMatch(/不支持的单位/)

    const missingQuantity = await mapOrderRecords(manualMappingPool(), [{
      recordId: 'rec-no-quantity', fields: { ...baseFields, 数量: '' },
    }], manualOrderMapping)
    expect(missingQuantity.issues[0]?.message).toContain('数量未填写')

    const invalidQuantity = await mapOrderRecords(manualMappingPool(), [{
      recordId: 'rec-fractional-box', fields: { ...baseFields, 数量: '100.5' },
    }], manualOrderMapping)
    expect(invalidQuantity.issues[0]?.message).toContain('必须是正整数')

    const multiUnit = await mapOrderRecords(manualMappingPool(), [{
      recordId: 'rec-many-units', fields: { ...baseFields, 单位: [{ text: '箱' }, { text: '吨' }] },
    }], manualOrderMapping)
    expect(multiUnit.issues[0]?.message).toContain('单位必须选择一个选项')
  })
})
