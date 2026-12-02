import { describe, expect, it } from 'vitest'

import { CATALOGS, normalizeFields } from './catalog.js'

describe('Folio catalog normalization', () => {
  it('canonicalizes unordered multiple selections and attachment collections', () => {
    const fields = normalizeFields('entities', {
      '全名': 'QA 主体', '简称': null, '角色': ['客户', '我方'], '税号': null, '登记地址': null,
      '营业执照': [{ fileToken: 'token-b', name: 'B.pdf' }, { fileToken: 'token-a', name: 'A.pdf' }], '其他资质': [], '资料状态': null,
    })
    expect(fields['角色']).toEqual(['客户', '我方'].sort((left, right) => left.localeCompare(right)))
    expect(fields['供应商细分']).toEqual([])
    expect(fields['营业执照']).toEqual([{ fileToken: 'token-a', name: 'A.pdf' }, { fileToken: 'token-b', name: 'B.pdf' }])
  })
  it('keeps optional blank text as null rather than an invented change', () => {
    expect(normalizeFields('groups', { '集团名称': 'QA 集团', '集团类型': null, '简称': '  ', '资料状态': null })['简称']).toBeNull()
  })
  it.each([
    ['groups', { 集团名称: 'QA 集团', 集团类型: '集团' }],
    ['entities', { 全名: 'QA 主体' }],
    ['products', { 产品名称: 'QA 产品' }],
    ['locations', { 仓库名称: 'QA 地点' }],
  ] as const)('defaults %s to normal and preserves explicit and legacy archives', (kind, fields) => {
    for (const [stored, expected] of [[undefined, '正常'], [null, '正常'], ['', '正常'], ['使用中', '正常'], ['归档', '归档'], ['停用', '归档']]) {
      const normalized = normalizeFields(kind, { ...fields, 资料状态: stored }, true)
      expect(normalized['资料状态']).toBe(expected)
      expect(normalized).not.toHaveProperty('集团类型')
    }
  })
  it('allows an unassigned group and keeps retired relationships out of daily catalogs', () => {
    expect(CATALOGS.map((catalog) => catalog.key)).not.toContain('memberships')
    expect(normalizeFields('entities', { 全名: 'QA 主体', 所属集团: [] })['所属集团']).toEqual([])
    expect(normalizeFields('locations', { 仓库名称: 'QA 仓库', 所属集团: [] })['所属集团']).toEqual([])
    expect(() => normalizeFields('locations', { 仓库名称: 'QA 仓库', 所属集团: ['one', 'two'] })).toThrow('所属集团关联无效')
  })
  it('generates SKU specification metadata and accepts the legacy tonne alias as canonical MT', () => {
    const fields = normalizeFields('skus', {
      所属产品: ['product-id'], 规格名称: 'ignored generated value', 每包装净含量: 0.5, 计量单位: '吨', 包装单位: '箱', 每包装净重: null, 净重单位: null,
    })
    expect(fields).toMatchObject({ 规格名称: '0.5 MT/箱', 计量单位: 'MT', 每包装净重: 0.5, 净重单位: 'MT' })
    expect(() => normalizeFields('skus', { 所属产品: ['product-id'], 每包装净含量: 10, 计量单位: '未知单位', 包装单位: '箱' })).toThrow('计量单位选项无效')
  })
  it('accepts the Feishu package unit 件 without changing mass facts or accepting unknown options', () => {
    const fields = normalizeFields('skus', { 所属产品: ['product-id'], 每包装净含量: 16, 计量单位: 'kg', 包装单位: '件' })
    expect(fields).toMatchObject({ 每包装净含量: 16, 计量单位: 'kg', 包装单位: '件', 每包装净重: 16, 净重单位: 'kg', 规格名称: '16 kg/件' })
    expect(CATALOGS.find(catalog => catalog.key === 'skus')!.fields.find(field => field.name === '包装单位')!.options).toEqual(['箱', '桶', '瓶', '袋', '罐', '托盘', '车', '件'])
    expect(() => normalizeFields('skus', { 所属产品: ['product-id'], 每包装净含量: 16, 计量单位: 'kg', 包装单位: '未知包装' })).toThrow('包装单位选项无效')
  })
  it('does not require an unknown legacy package unit and keeps incomplete specs explicit', () => {
    expect(normalizeFields('skus', { 所属产品: ['product-id'], 每包装净含量: 12, 计量单位: 'kg', 包装单位: null })['规格名称']).toBe('12 kg')
    expect(normalizeFields('skus', { 所属产品: ['product-id'] })['规格名称']).toBe('待完善规格')
  })
})
