import { expect, it } from 'vitest'
import { getCatalog, normalizeFields } from './catalog.js'

it('persists customer, supplier, and carrier entity tags independently from entity usage and retains group compatibility', () => {
  const fields = normalizeFields('entities', { 全名: '双角色往来主体', 主体用途: ['我方主体', '往来主体'], 往来角色: ['供应商', '客户', '物流商'] })
  expect(fields['往来角色']).toEqual(['客户', '供应商', '物流商'].sort((a, b) => a.localeCompare(b)))
  expect(fields['主体用途']).toEqual(['我方主体', '往来主体'].sort((a, b) => a.localeCompare(b)))
  expect(getCatalog('entities').fields.find(field => field.name === '往来角色')).toMatchObject({ type: 'multiSelect', options: ['客户', '供应商', '物流商'] })
  expect(normalizeFields('groups', { 集团名称: '兼容集团', 往来角色: ['客户'] })['往来角色']).toEqual(['客户'])
  expect(() => normalizeFields('entities', { 全名: '非法标签', 往来角色: ['其他'] })).toThrow('往来角色选项无效')
})

it('auto-adds 往来主体 when 往来角色 is selected and requires at least one 往来角色 when 往来主体 is selected', () => {
  const fromEmptyUsage = normalizeFields('entities', { 全名: '仅选供应商', 往来角色: ['供应商'] })
  expect(fromEmptyUsage['主体用途']).toEqual(['往来主体'])
  expect(fromEmptyUsage['往来角色']).toEqual(['供应商'])

  const fromOwnUsage = normalizeFields('entities', { 全名: '吉维尼', 主体用途: ['我方主体'], 往来角色: ['供应商'] })
  expect(fromOwnUsage['主体用途']).toEqual(['我方主体', '往来主体'].sort((a, b) => a.localeCompare(b)))
  expect(fromOwnUsage['往来角色']).toEqual(['供应商'])

  expect(() => normalizeFields('entities', { 全名: '缺少角色主体', 主体用途: ['往来主体'] })).toThrow(
    '已勾选往来主体，请至少选择一个往来角色（客户、供应商或物流商）',
  )
  expect(() => normalizeFields('entities', { 全名: '双用途缺角色', 主体用途: ['我方主体', '往来主体'], 往来角色: [] })).toThrow(
    '已勾选往来主体，请至少选择一个往来角色（客户、供应商或物流商）',
  )

  const ownOnly = normalizeFields('entities', { 全名: '纯我方主体', 主体用途: ['我方主体'] })
  expect(ownOnly['主体用途']).toEqual(['我方主体'])
  expect(ownOnly['往来角色']).toEqual([])
})
