import { expect, it } from 'vitest'
import { getCatalog, normalizeFields } from './catalog.js'

it('persists unified two-layer 角色 and 供应商细分 for groups and entities and accepts custom subtypes', () => {
  const fields = normalizeFields(
    'entities',
    { 全名: '双角色主体', 角色: ['供应商', '客户', '我方'], 供应商细分: ['物流', '货品', '报关'] },
    true,
    false,
    { supplierSubtypes: ['货品', '物流', '仓储', '报关'] },
  )
  expect(fields['角色']).toEqual(['我方', '客户', '供应商'].sort((a, b) => a.localeCompare(b)))
  expect(fields['供应商细分']).toEqual(['货品', '物流', '报关'].sort((a, b) => a.localeCompare(b)))
  expect(getCatalog('entities').fields.find(field => field.name === '角色')).toMatchObject({ type: 'multiSelect', options: ['我方', '客户', '供应商'] })
  expect(getCatalog('entities').fields.find(field => field.name === '供应商细分')).toMatchObject({ type: 'multiSelect', options: ['货品', '物流', '仓储'] })
  expect(getCatalog('groups').fields.find(field => field.name === '角色')).toMatchObject({ type: 'multiSelect', options: ['我方', '客户', '供应商'] })

  expect(normalizeFields('groups', { 集团名称: '我方集团', 角色: ['我方', '供应商'] })['角色']).toEqual(['供应商', '我方'].sort((a, b) => a.localeCompare(b)))
  expect(() => normalizeFields('entities', { 全名: '非法角色', 角色: ['其他'] })).toThrow('角色选项无效')
  expect(() => normalizeFields('entities', { 全名: '非法细分', 角色: ['供应商'], 供应商细分: ['未注册细分'] })).toThrow('供应商细分选项无效')
})

it('enforces two-layer linkage between 供应商 role and 供应商细分', () => {
  // Selecting subtype auto-adds 供应商 to 角色
  const fromSubtypeOnly = normalizeFields('entities', { 全名: '仅选物流细分', 供应商细分: ['物流'] })
  expect(fromSubtypeOnly['角色']).toEqual(['供应商'])
  expect(fromSubtypeOnly['供应商细分']).toEqual(['物流'])

  const fromOwnAndSubtype = normalizeFields('entities', { 全名: '吉维尼', 角色: ['我方'], 供应商细分: ['货品'] })
  expect(fromOwnAndSubtype['角色']).toEqual(['供应商', '我方'].sort((a, b) => a.localeCompare(b)))
  expect(fromOwnAndSubtype['供应商细分']).toEqual(['货品'])

  // Selecting 供应商 without subtype fails
  expect(() => normalizeFields('entities', { 全名: '缺细分供应商', 角色: ['供应商'] })).toThrow(
    '已勾选供应商，请至少选择一个供应商细分（如货品、物流、仓储）',
  )
  expect(() => normalizeFields('entities', { 全名: '双角色缺细分', 角色: ['我方', '供应商'], 供应商细分: [] })).toThrow(
    '已勾选供应商，请至少选择一个供应商细分（如货品、物流、仓储）',
  )

  const ownOnly = normalizeFields('entities', { 全名: '纯我方主体', 角色: ['我方'] })
  expect(ownOnly['角色']).toEqual(['我方'])
  expect(ownOnly['供应商细分']).toEqual([])
})

it('remains write-compatible with legacy 主体用途 and 往来角色 payloads', () => {
  const legacyEntity = normalizeFields('entities', {
    全名: '旧客户端主体',
    主体用途: ['我方主体', '往来主体'],
    往来角色: ['供应商', '物流商'],
  })
  expect(legacyEntity['角色']).toEqual(['供应商', '我方'].sort((a, b) => a.localeCompare(b)))
  expect(legacyEntity['供应商细分']).toEqual(['物流', '货品'].sort((a, b) => a.localeCompare(b)))

  const legacyGroup = normalizeFields('groups', { 集团名称: '旧客户端集团', 往来角色: ['客户'] })
  expect(legacyGroup['角色']).toEqual(['客户'])
})
