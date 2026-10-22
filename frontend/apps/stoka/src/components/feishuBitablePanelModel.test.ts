import { describe, expect, it } from 'vitest'
import { fallbackUnconfiguredStatus } from '../feishuBitable'
import type { Product } from '../types'
import {
  displayFeishuTime,
  fieldSelectOptions,
  isMappingDetection,
  mappingDetectionMatchesCurrentConfig,
  mappingSelectValue,
  pendingProductMappingsForCurrentDraft,
  sourceProductsForCurrentMapping,
  stokaProductLabel,
  workspaceIssues,
  type MappingDetectionTable,
} from './feishuBitablePanelModel'

function product(id: string, overrides: Partial<Product> = {}): Product {
  return {
    id,
    product_code: id,
    product_name: `产品 ${id}`,
    product_family: '油脂',
    specification: '',
    package_unit: '箱',
    package_quantity: '16',
    measure_unit: 'kg',
    box_weight_kg: '16',
    box_conversion_rate: null,
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
    ...overrides,
  }
}

const detectionTable: MappingDetectionTable = {
  tableId: 'tbl-plans',
  productField: '产品',
  sourceProducts: ['A', 'B'],
  pendingProducts: [],
  recordsRead: 2,
  error: null,
}

describe('Feishu Bitable panel pure model', () => {
  it('accepts the returned detection shape and rejects missing table arrays', () => {
    expect(isMappingDetection({ tables: { plans: detectionTable, orders: { ...detectionTable, tableId: 'tbl-orders' } } })).toBe(true)
    expect(isMappingDetection({ tables: { plans: detectionTable, orders: { sourceProducts: [] } } })).toBe(false)
    expect(isMappingDetection({ tables: { plans: detectionTable } })).toBe(false)
    expect(isMappingDetection(null)).toBe(false)
  })

  it('uses source products only for the exact table and product column currently selected', () => {
    expect(mappingDetectionMatchesCurrentConfig(detectionTable, 'tbl-plans', '产品')).toBe(true)
    expect(sourceProductsForCurrentMapping(detectionTable, 'tbl-plans', '产品')).toEqual(['A', 'B'])
    expect(sourceProductsForCurrentMapping({ ...detectionTable, sourceProducts: ['A\r\n', 'A', 'A'] }, 'tbl-plans', '产品')).toEqual(['A\r\n', 'A', 'A'])
    expect(sourceProductsForCurrentMapping(detectionTable, 'tbl-orders', '产品')).toEqual([])
    expect(sourceProductsForCurrentMapping(detectionTable, 'tbl-plans', '旧产品列')).toEqual([])
    expect(mappingDetectionMatchesCurrentConfig({ ...detectionTable, tableId: null, productField: null }, '', '')).toBe(true)
  })

  it('distinguishes unmapped sources from inactive or pending target products without changing source order', () => {
    const products = [
      product('ready'),
      product('pending', { storage_state: 'pending' }),
      product('inactive', { status: 'inactive' }),
    ]
    expect(pendingProductMappingsForCurrentDraft(
      ['空白映射', '待配置映射', '停用映射', '有效映射'],
      { 空白映射: ' ', 待配置映射: 'pending', 停用映射: 'inactive', 有效映射: ' ready ' },
      products,
    )).toEqual([
      { sourceValue: '空白映射', reason: 'unmapped' },
      { sourceValue: '待配置映射', reason: 'target_unavailable' },
      { sourceValue: '停用映射', reason: 'target_unavailable' },
    ])
  })

  it('preserves Feishu column order and clears a stale saved column selection', () => {
    expect(fieldSelectOptions(['数量', '客户', '产品'])).toEqual([
      { value: '数量', label: '数量' },
      { value: '客户', label: '客户' },
      { value: '产品', label: '产品' },
    ])
    expect(mappingSelectValue(' 客户 ', ['数量', '客户', '产品'])).toBe('客户')
    expect(mappingSelectValue('旧列', ['数量', '客户', '产品'])).toBe('')
    expect(mappingSelectValue(undefined, [])).toBe('')
    expect(mappingSelectValue('\r\n客户\r\n', ['客户'])).toBe('客户')
    expect(fieldSelectOptions(['数量', '客户', '数量'])).toEqual([{ value: '数量', label: '数量' }, { value: '客户', label: '客户' }, { value: '数量', label: '数量' }])
  })

  it('formats only the supplied timestamp in Beijing time and keeps invalid time unlabeled', () => {
    expect(displayFeishuTime(null, '尚未同步')).toBe('尚未同步')
    expect(displayFeishuTime('invalid-date', '尚未同步')).toBe('时间未知')
    expect(displayFeishuTime('2026-09-04T12:00:00Z', '尚未同步')).toBe('2026/09/04 20:00 · 北京时间')
  })

  it('counts only configured-table issues and includes each independent connection fault once', () => {
    const status = fallbackUnconfiguredStatus()
    expect(workspaceIssues(status)).toEqual({ count: 0, label: '状态正常' })
    status.tables.plans = {
      ...status.tables.plans,
      configured: true,
      fieldMappingComplete: false,
      missingFieldLabels: ['产品', '数量'],
      lastError: '计划表读取失败',
    }
    status.tables.orders = {
      ...status.tables.orders,
      configured: false,
      fieldMappingComplete: false,
      missingFieldLabels: ['订单列'],
      lastError: '订单表读取失败',
    }
    status.lastSyncSummary = {
      plansRead: 1,
      plansUpserted: 0,
      plansRemoved: 0,
      ordersRead: 0,
      ordersUpserted: 0,
      ordersRemoved: 0,
      mappingIssues: [
        { table: 'plans', message: '产品未匹配' },
        { table: 'orders', message: '旧订单异常' },
      ],
    }
    status.lastSyncError = '同步失败'
    status.lastProbeError = '探测失败'
    expect(workspaceIssues(status)).toEqual({ count: 7, label: '需要处理' })
  })

  it('keeps Stoka product display semantics for configured package weight', () => {
    expect(stokaProductLabel(product('S-01', { product_name: '样品' })))
      .toBe('样品（S-01 · 16 kg/箱 · 16 kg/箱）')
  })
})
