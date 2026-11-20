import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ORDER_FIELD_MAPPING,
  DEFAULT_PLAN_FIELD_MAPPING,
  capabilityStatusForTable,
  feishuBitableSourceKey,
  maskSecret,
  overallCapabilityStatus,
  parseFeishuBitableLocator,
  parseFieldMapping,
  requiredOrderFieldLabels,
  requiredPlanFieldLabels,
  storedBitableToken,
  unmappedRequiredOrderFieldLabels,
  unmappedRequiredPlanFieldLabels,
} from './feishuBitableContract.js'

describe('Feishu Bitable box-count contract', () => {
  it('switches the old standard order date and recognizes the same warehouse link across its rename', () => {
    const mapping = parseFieldMapping({
      orders: { outboundDate: '出货日期', warehouse: 'Folio 发货仓', customer: '合同资料', product: 'Folio 产品', quantity: '订购箱数' },
    }).orders
    expect(mapping).toMatchObject({ arrivalDate: '到货日期', warehouse: '发货仓' })
    const fields = ['合同资料', 'Folio 产品', '到货日期', '订购箱数']
    expect(unmappedRequiredOrderFieldLabels(mapping, [...fields, 'Folio 发货仓'])).toEqual([])
    expect(unmappedRequiredOrderFieldLabels(mapping, [...fields, '发货仓'])).toEqual([])
    expect(unmappedRequiredOrderFieldLabels(mapping, [...fields.filter(name => name !== '到货日期'), '出货日期', '发货仓'])).toEqual(['到货日期'])
  })

  it('binds synchronized rows to the configured app, table and mapping without exposing the app token', () => {
    const mapping = { customer: '客户', productMapping: { 产品甲: 'SKU-1' } }
    const source = feishuBitableSourceKey('bascn-private-app-token', 'tbl-plans', mapping)
    expect(source).toMatch(/^feishu_bitable:[a-f0-9]{64}$/)
    expect(source).not.toContain('bascn-private-app-token')
    expect(source).toBe(feishuBitableSourceKey('bascn-private-app-token', 'tbl-plans', {
      productMapping: { 产品甲: 'SKU-1' }, customer: '客户',
    }))
    expect(source).not.toBe(feishuBitableSourceKey('bascn-private-app-token', 'tbl-plans', { ...mapping, customer: '客户名称' }))
    expect(source).not.toBe(feishuBitableSourceKey('bascn-private-app-token', 'tbl-orders', mapping))
    expect(source).not.toBe(feishuBitableSourceKey('another-app-token', 'tbl-plans', mapping))
    expect(feishuBitableSourceKey('', 'tbl-plans', mapping)).toBeNull()
  })

  it('keeps live capability honest and never marks mock mode connected', () => {
    expect(capabilityStatusForTable({
      mode: 'mock', credentialsConfigured: true, tableConfigured: true, mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z', lastError: null,
    })).toBe('pending_verification')
    expect(capabilityStatusForTable({
      mode: 'live', credentialsConfigured: true, tableConfigured: true, mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z', lastError: null,
    })).toBe('connected')
    expect(capabilityStatusForTable({
      mode: 'live', credentialsConfigured: true, tableConfigured: true, mappingComplete: false,
      lastReadAt: '2026-09-03T00:00:00.000Z', lastError: null,
    })).toBe('pending_verification')
  })

  it('keeps a configured plan connected when orders are not configured', () => {
    const plan = {
      configured: true, tableId: 'plans', tableName: '计划', fieldMappingComplete: true, missingFieldLabels: [],
      lastReadAt: '2026-09-03T00:00:00.000Z', lastReadRecordCount: 1, lastError: null, capabilityStatus: 'connected' as const,
    }
    const orders = {
      configured: false, tableId: null, tableName: null, fieldMappingComplete: false, missingFieldLabels: ['客户'],
      lastReadAt: null, lastReadRecordCount: null, lastError: null, capabilityStatus: 'unconfigured' as const,
    }
    expect(overallCapabilityStatus({ plans: plan, orders })).toBe('connected')
  })

  it('parses Feishu wiki locators without exposing their full token', () => {
    const locator = parseFeishuBitableLocator('https://ytbkvvs8wb.feishu.cn/wiki/NsbRwiSVRiMzAtkaJ89cO6USnCd?table=tbl8NOB3B3GXfIZP')
    expect(locator).toMatchObject({ kind: 'wiki', wikiNodeToken: 'NsbRwiSVRiMzAtkaJ89cO6USnCd', tableId: 'tbl8NOB3B3GXfIZP' })
    expect(storedBitableToken(locator)).toBe('NsbRwiSVRiMzAtkaJ89cO6USnCd')
    expect(maskSecret('cli_a1b2c3d4e5f6')).toBe('cl****f6')
  })

  it('has one required box-count field for each table and no ton or unit aliases', () => {
    expect(Object.keys(DEFAULT_PLAN_FIELD_MAPPING)).toEqual(['customer', 'product', 'planDate', 'warehouse', 'quantity'])
    expect(Object.keys(DEFAULT_ORDER_FIELD_MAPPING)).toEqual(['customer', 'warehouse', 'product', 'arrivalDate', 'quantity', 'remark'])
    expect(DEFAULT_PLAN_FIELD_MAPPING.quantity).toContain('箱')
    expect(DEFAULT_ORDER_FIELD_MAPPING.quantity).toContain('箱')
  })

  it('forces explicit reselection when a saved quantity column carries a retired unit mapping', () => {
    const mapping = parseFieldMapping({
      plans: { customer: '客户', quantity: '计划箱数', totalQtyTon: '数量（吨）', totalBoxQty: '旧箱数', unit: '单位', unitMapping: { 箱: 'box' } },
      orders: { customer: '客户', quantity: '订单箱数', qtyTon: '订单吨数', boxQty: '旧箱数', unit: '单位', unitMapping: { 吨: 'ton' } },
    })

    expect(mapping.plans).toEqual(expect.objectContaining({ customer: '客户', quantity: '' }))
    expect(mapping.orders).toEqual(expect.objectContaining({ customer: '客户', quantity: '' }))
    expect(mapping.plans).not.toHaveProperty('totalQtyTon')
    expect(mapping.plans).not.toHaveProperty('unit')
    expect(mapping.orders).not.toHaveProperty('qtyTon')
    expect(mapping.orders).not.toHaveProperty('unitMapping')
    const kilograms = parseFieldMapping({ orders: {
      customer: '客户', product: '产品', warehouse: '大仓', arrivalDate: '到货日期', quantity: '数量', unit: '千克', unitMapping: { 千克: 'kilogram' },
    } }).orders
    expect(kilograms.quantity).toBe('')
    expect(unmappedRequiredOrderFieldLabels(kilograms, null)).toEqual(['数量（箱）'])
  })

  it('requires the selected box-count column before a table is complete', () => {
    const plan = parseFieldMapping({ plans: { customer: '客户', product: '产品', planDate: '月份', warehouse: '大仓' } }).plans
    const order = parseFieldMapping({ orders: { customer: '客户', product: '产品', arrivalDate: '到货日期', warehouse: '大仓' } }).orders

    expect(unmappedRequiredPlanFieldLabels({ ...plan, customer: '客户', product: '产品', planDate: '月份', warehouse: '大仓' }, null)).toEqual(['数量（箱）'])
    expect(unmappedRequiredOrderFieldLabels({ ...order, customer: '客户', product: '产品', arrivalDate: '到货日期', warehouse: '大仓' }, null)).toEqual(['数量（箱）'])
    expect(requiredPlanFieldLabels({ ...plan, quantity: '计划箱数' })).toEqual(['客户', '产品', '月份', '大仓', '计划箱数'])
    expect(requiredOrderFieldLabels({ ...order, quantity: '订单箱数' })).toEqual(['客户', '大仓', '产品', '到货日期', '订单箱数'])
  })
})
