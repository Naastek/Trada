import { describe, expect, it } from 'vitest'

import { CATALOGS, normalizeFields } from './catalog.js'

describe('Folio catalog normalization', () => {
  it('canonicalizes unordered multiple selections and attachment collections', () => {
    const fields = normalizeFields('entities', {
      '全名': 'QA 主体', '简称': null, '主体用途': ['往来主体', '我方主体'], '税号': null, '登记地址': null,
      '营业执照': [{ fileToken: 'token-b', name: 'B.pdf' }, { fileToken: 'token-a', name: 'A.pdf' }], '其他资质': [], '资料状态': null,
    })
    expect(fields['主体用途']).toEqual(['往来主体', '我方主体'].sort((left, right) => left.localeCompare(right)))
    expect(fields['营业执照']).toEqual([{ fileToken: 'token-a', name: 'A.pdf' }, { fileToken: 'token-b', name: 'B.pdf' }])
  })
  it('keeps optional blank text as null rather than an invented change', () => {
    expect(normalizeFields('groups', { '集团名称': 'QA 集团', '集团类型': null, '简称': '  ', '资料状态': null })['简称']).toBeNull()
  })
  it('allows an unassigned group and keeps retired relationships out of daily catalogs', () => {
    expect(CATALOGS.map((catalog) => catalog.key)).not.toContain('memberships')
    expect(normalizeFields('entities', { 全名: 'QA 主体', 所属集团: [] })['所属集团']).toEqual([])
    expect(normalizeFields('locations', { 仓库名称: 'QA 仓库', 所属集团: [] })['所属集团']).toEqual([])
    expect(() => normalizeFields('locations', { 仓库名称: 'QA 仓库', 所属集团: ['one', 'two'] })).toThrow('所属集团关联无效')
  })
  it('restricts SKU units to the Stoka built-in choices', () => {
    expect(normalizeFields('skus', { 所属产品: ['product-id'], 规格名称: 'QA 规格', 计量单位: 'kg', 包装单位: '箱' })['包装单位']).toBe('箱')
    expect(() => normalizeFields('skus', { 所属产品: ['product-id'], 规格名称: 'QA 规格', 计量单位: '未知单位', 包装单位: '箱' })).toThrow('计量单位选项无效')
  })
})
