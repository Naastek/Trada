import { describe, expect, it } from 'vitest'

import { folioPreferenceFieldText, folioPreferenceLabel } from './folioPreferencePresentation.js'

describe('Folio preference option presentation', () => {
  it('keeps nonempty text array order and the original item text', () => {
    expect(folioPreferenceFieldText({ fields: { names: [' 首项 ', '', 7, '次项', '  ', '\r\n', '次项'] } }, 'names'))
      .toBe(' 首项 、次项、次项')
  })

  it('preserves missing, finite-number and trimmed-string semantics', () => {
    expect(folioPreferenceFieldText({ fields: { count: 0, invalid: Infinity, title: '  标题  ' } }, 'count')).toBe('0')
    expect(folioPreferenceFieldText({ fields: { count: 0, invalid: Infinity, title: '  标题  ' } }, 'invalid')).toBe('')
    expect(folioPreferenceFieldText({ fields: { count: 0, invalid: Infinity, title: '  标题  ' } }, 'title')).toBe('标题')
    expect(folioPreferenceFieldText({ fields: {} }, 'missing')).toBe('')
    expect(folioPreferenceFieldText({ fields: { title: '\r\n标题\r\n' } }, 'title')).toBe('标题')
    expect(folioPreferenceFieldText({ fields: { value: null } }, 'value')).toBe('')
    expect(folioPreferenceFieldText({ fields: { value: [] } }, 'value')).toBe('')
    expect(folioPreferenceFieldText({ fields: { value: NaN } }, 'value')).toBe('')
  })

  it('chooses the resource-specific name and exact fallback', () => {
    expect(folioPreferenceLabel('customers', { fields: { 全名: '  主体  ', 集团名称: '不可采用', 简称: '简称' } })).toBe('主体（共同资料）')
    expect(folioPreferenceLabel('customers', { fields: { 全名: '', 简称: '客户简称' } })).toBe('客户简称（共同资料）')
    expect(folioPreferenceLabel('products', { fields: { 产品名称: ' 产品 ' } })).toBe('产品（共同资料）')
    expect(folioPreferenceLabel('warehouses', { fields: { 仓库名称: ' 仓库 ' } })).toBe('仓库（共同资料）')
    expect(folioPreferenceLabel('serviceCompanies', { fields: { 简称: '', 全名: '主体全名' } })).toBe('主体全名（共同资料）')
    expect(folioPreferenceLabel('upstreamCompanies', { fields: {} })).toBe('未命名资料（共同资料）')
  })
})
