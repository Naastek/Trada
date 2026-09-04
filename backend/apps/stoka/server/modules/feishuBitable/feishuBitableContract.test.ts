import { describe, expect, it } from 'vitest'
import {
  capabilityStatusForTable,
  DEFAULT_PLAN_FIELD_MAPPING,
  maskSecret,
  overallCapabilityStatus,
  parseFeishuBitableLocator,
  parseFieldMapping,
  storedBitableToken,
  unmappedRequiredFieldLabels,
  unmappedRequiredOrderFieldLabels,
} from './feishuBitableContract.js'

describe('feishu bitable contract honesty', () => {
  it('never marks mock mode as connected', () => {
    expect(capabilityStatusForTable({
      mode: 'mock',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('pending_verification')
  })

  it('keeps live tables unconfigured until credentials and table ids exist', () => {
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: false,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('unconfigured')
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: false,
      mappingComplete: true,
      lastReadAt: null,
      lastError: null,
    })).toBe('unconfigured')
  })

  it('marks live tables connected only after a successful read and complete mapping', () => {
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('connected')
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: false,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('pending_verification')
  })

  it('treats a plans-only live setup as connected when the configured table is connected', () => {
    const connectedPlan = {
      configured: true,
      tableId: 'tblPlans',
      tableName: '客户计划',
      fieldMappingComplete: true,
      missingFieldLabels: [],
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastReadRecordCount: 1,
      lastError: null,
      capabilityStatus: 'connected' as const,
    }
    const unconfiguredOrder = {
      configured: false,
      tableId: null,
      tableName: null,
      fieldMappingComplete: false,
      missingFieldLabels: ['客户'],
      lastReadAt: null,
      lastReadRecordCount: null,
      lastError: null,
      capabilityStatus: 'unconfigured' as const,
    }
    expect(overallCapabilityStatus({ plans: connectedPlan, orders: unconfiguredOrder })).toBe('connected')
    expect(overallCapabilityStatus({
      plans: { ...connectedPlan, configured: false, capabilityStatus: 'unconfigured' },
      orders: unconfiguredOrder,
    })).toBe('unconfigured')
  })

  it('does not invent Feishu column names until the user maps them', () => {
    expect(maskSecret('cli_a1b2c3d4e5f6')).toBe('cl****f6')
    expect(parseFieldMapping(null).plans.customer).toBe('')
    expect(parseFieldMapping({ plans: { customer: ' 客户名称 ' } }).plans.customer).toBe('客户名称')
    expect(parseFieldMapping({ plans: { customer: ' 客户名称 ' } }).plans.product).toBe('')
  })

  it('parses knowledge-base wiki URLs and standalone /base/ URLs', () => {
    const wiki = parseFeishuBitableLocator('https://ytbkvvs8wb.feishu.cn/wiki/NsbRwiSVRiMzAtkaJ89cO6USnCd?table=tbl8NOB3B3GXfIZP&view=vew2hxfvGF')
    expect(wiki).toMatchObject({
      kind: 'wiki',
      wikiNodeToken: 'NsbRwiSVRiMzAtkaJ89cO6USnCd',
      tableId: 'tbl8NOB3B3GXfIZP',
      appToken: null,
    })
    expect(storedBitableToken(wiki)).toBe('NsbRwiSVRiMzAtkaJ89cO6USnCd')

    const base = parseFeishuBitableLocator('https://example.feishu.cn/base/bascnAppToken123?table=tblPlans')
    expect(base).toMatchObject({
      kind: 'base',
      appToken: 'bascnAppToken123',
      tableId: 'tblPlans',
    })
    expect(storedBitableToken(base)).toBe('bascnAppToken123')
  })

  it('reports unmapped Stoka fields by title instead of inventing Feishu column names', () => {
    expect(unmappedRequiredFieldLabels(
      { customer: '', product: 'SKU' },
      ['customer', 'product'],
      DEFAULT_PLAN_FIELD_MAPPING,
      ['SKU', '开始日'],
    )).toEqual(['客户'])
  })

  it('supports productMapping and customerMapping in plans and orders', () => {
    const mapping = parseFieldMapping({
      plans: {
        customer: '客户',
        product: '产品',
        planDate: '月份',
        warehouse: '仓库',
        totalQtyTon: '数量（吨）',
        productMapping: {
          起酥油: 'SKU-001',
        },
        customerMapping: {
          正新: 'CUST-ZX',
        },
      },
      orders: {
        customer: '客户列',
        product: '产品列',
        productMapping: {
          起酥油: 'SKU-001',
        },
        customerMapping: {
          正新: 'CUST-ZX',
        },
      },
    })
    expect(mapping.plans.productMapping).toEqual({ 起酥油: 'SKU-001' })
    expect(mapping.plans.customerMapping).toEqual({ 正新: 'CUST-ZX' })
    expect(mapping.orders.productMapping).toEqual({ 起酥油: 'SKU-001' })
    expect(mapping.orders.customerMapping).toEqual({ 正新: 'CUST-ZX' })
  })

  it('requires manual quantity and unit fields for orders and verifies them after a probe', () => {
    const mapping = parseFieldMapping({
      orders: {
        customer: '客户', warehouse: '大仓', product: '产品', outboundDate: '出货日期',
        qtyTon: '', boxQty: '', remark: '', quantity: '数量', unit: '单位',
      },
    })
    expect(unmappedRequiredOrderFieldLabels(mapping.orders, ['客户', '大仓', '产品', '出货日期', '数量'])).toEqual(['单位'])
    expect(unmappedRequiredOrderFieldLabels(mapping.orders, null)).toEqual([])
    expect(unmappedRequiredOrderFieldLabels(parseFieldMapping({
      orders: { customer: '客户', warehouse: '大仓', product: '产品', outboundDate: '出货日期', qtyTon: '', boxQty: '', remark: '', quantity: '数量' },
    }).orders, null)).toEqual(['单位'])
  })
})
