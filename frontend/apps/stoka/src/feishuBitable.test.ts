import { describe, expect, it } from 'vitest'
import {
  constrainMappingToFieldNames,
  displayFeishuCapability,
  fallbackUnconfiguredStatus,
  isFeishuBitablePublicStatus,
  mappingSummary,
  mappingWithDefaults,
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
})
