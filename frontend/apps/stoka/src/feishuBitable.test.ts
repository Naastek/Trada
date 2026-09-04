import { describe, expect, it } from 'vitest'
import {
  constrainMappingToFieldNames,
  displayFeishuCapability,
  fallbackUnconfiguredStatus,
  isFeishuBitablePublicStatus,
  mappingSummary,
  mappingWithDefaults,
  mappingSelectionComplete,
  parseFeishuBitableLocator,
  PLAN_MAPPING_FIELDS,
} from './feishuBitable'

describe('feishu bitable UI contract', () => {
  it('never displays mock mode as connected', () => {
    const status = fallbackUnconfiguredStatus()
    expect(displayFeishuCapability({ ...status, mode: 'mock', capabilityStatus: 'unconfigured' })).toBe('unconfigured')
    expect(displayFeishuCapability({ ...status, mode: 'mock', capabilityStatus: 'connected' })).toBe('pending_verification')
    expect(displayFeishuCapability({ ...status, mode: 'live', capabilityStatus: 'connected' })).toBe('connected')
  })

  it('rejects incomplete payloads so the UI cannot treat them as connected', () => {
    expect(isFeishuBitablePublicStatus({ ok: true })).toBe(false)
    expect(isFeishuBitablePublicStatus({ rows: [] })).toBe(false)
    expect(isFeishuBitablePublicStatus({ capabilityStatus: 'connected', mode: 'live', tables: {}, mapping: {} })).toBe(false)
    expect(isFeishuBitablePublicStatus({ ...fallbackUnconfiguredStatus(), mapping: { plans: { customer: {} }, orders: {} } })).toBe(false)
    expect(isFeishuBitablePublicStatus({ ...fallbackUnconfiguredStatus(), notes: null })).toBe(false)
    expect(isFeishuBitablePublicStatus({
      ...fallbackUnconfiguredStatus(),
      capabilityStatus: 'connected',
      mode: 'live',
    })).toBe(true)
  })

  it('extracts table id from a knowledge-base wiki URL', () => {
    expect(parseFeishuBitableLocator(
      'https://ytbkvvs8wb.feishu.cn/wiki/NsbRwiSVRiMzAtkaJ89cO6USnCd?table=tbl8NOB3B3GXfIZP&view=vew2hxfvGF',
    )).toMatchObject({
      kind: 'wiki',
      wikiNodeToken: 'NsbRwiSVRiMzAtkaJ89cO6USnCd',
      tableId: 'tbl8NOB3B3GXfIZP',
    })
  })

  it('does not invent Feishu column names before the user picks from discovered fields', () => {
    expect(mappingWithDefaults({}, PLAN_MAPPING_FIELDS).customer).toBe('')
    expect(mappingWithDefaults({ customer: '客户名称' }, PLAN_MAPPING_FIELDS).customer).toBe('客户名称')
    expect(mappingSummary({}, PLAN_MAPPING_FIELDS)).toContain('未选择')
    expect(constrainMappingToFieldNames(
      { customer: '客户名称', product: '产品' },
      ['客户名称', 'SKU'],
      PLAN_MAPPING_FIELDS,
    )).toMatchObject({
      customer: '客户名称',
      product: '',
    })
  })

  it('requires box quantity without a source unit or legacy tonnes mapping', () => {
    expect(PLAN_MAPPING_FIELDS.map((field) => field.key)).toEqual(['customer', 'product', 'planDate', 'warehouse', 'quantity'])
    const fields = ['客户', '产品', '月份', '仓库', '数量', '单位', '吨数']
    expect(mappingSelectionComplete({
      customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', totalQtyTon: '吨数',
    }, PLAN_MAPPING_FIELDS, fields)).toBe(false)
    expect(mappingSelectionComplete({
      customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量',
    }, PLAN_MAPPING_FIELDS, fields)).toBe(true)
    expect(mappingSelectionComplete({
      customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位',
    }, PLAN_MAPPING_FIELDS, fields)).toBe(true)
  })
})
