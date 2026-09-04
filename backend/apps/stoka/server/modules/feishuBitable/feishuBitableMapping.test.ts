import { describe, expect, it } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import {
  mapOrderRecords,
  mapPlanRecords,
  parseFeishuDate,
  parsePlanMonthRange,
  unwrapFeishuText,
} from './feishuBitableMapping.js'

describe('feishu bitable field parsing', () => {
  it('accepts date-only text and millisecond timestamps', () => {
    expect(parseFeishuDate('2026-10-01')).toBe('2026-10-01')
    expect(parseFeishuDate(Date.UTC(2026, 9, 1))).toBe('2026-10-01')
    expect(parseFeishuDate({ text: '2026-09-10' })).toBe('2026-09-10')
    expect(parseFeishuDate('')).toBeNull()
    expect(parseFeishuDate('not-a-date')).toBeNull()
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
})
