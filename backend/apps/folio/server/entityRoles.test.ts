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
