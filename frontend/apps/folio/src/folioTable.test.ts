import { describe, expect, it } from 'vitest'
import {
  compareLocaleStrings,
  folioTableColumns,
  matchesSearchQuery,
  matchesStatusScope,
  nextFolioSort,
  parseStatusScope,
  sortFolioRows,
  sortIndicator,
} from './folioTable'
import type { Catalog } from './api'

const groups: Catalog = {
  key: 'groups',
  label: '往来集团',
  nameField: '集团名称',
  fields: [
    { name: '集团名称', type: 'text', required: true },
    { name: '往来角色', type: 'multiSelect' },
    { name: '资料状态', type: 'select' },
  ],
}

describe('folio table controls', () => {
  it('matches search against any provided field', () => {
    expect(matchesSearchQuery('  华东 ', 'GRP-001', '华东集团', '华东')).toBe(true)
    expect(matchesSearchQuery('grp-001', 'GRP-001')).toBe(true)
    expect(matchesSearchQuery('不存在', '华东集团')).toBe(false)
    expect(matchesSearchQuery('   ', '华东集团')).toBe(true)
  })

  it('filters active and inactive catalog status', () => {
    expect(matchesStatusScope({ 资料状态: '正常' }, 'all')).toBe(true)
    expect(matchesStatusScope({ 资料状态: '归档' }, 'active')).toBe(false)
    expect(matchesStatusScope({ 资料状态: '归档' }, 'inactive')).toBe(true)
    expect(matchesStatusScope({}, 'active')).toBe(true)
    expect(matchesStatusScope({ 资料状态: '正常' }, 'inactive', 'archived')).toBe(true)
    expect(matchesStatusScope({ 资料状态: '停用' }, 'active')).toBe(false)
  })

  it('toggles sort direction and compares Chinese identity labels', () => {
    expect(nextFolioSort(null, '集团名称')).toEqual({ field: '集团名称', direction: 'asc' })
    expect(nextFolioSort({ field: '集团名称', direction: 'asc' }, '集团名称')).toEqual({ field: '集团名称', direction: 'desc' })
    expect(compareLocaleStrings('星双耀集团', '华东集团')).toBeGreaterThan(0)
    expect(sortIndicator('asc')).toBe(' ↑')
    expect(sortIndicator(undefined)).toBe('')
    expect(parseStatusScope(['inactive'])).toBe('inactive')
    expect(parseStatusScope([])).toBe('all')
  })

  it('sorts rows with a stable locale order', () => {
    const rows = [{ name: '星双耀集团' }, { name: '华东集团' }, { name: '东海集团' }]
    expect(sortFolioRows(rows, { field: 'name', direction: 'asc' }, (row) => row.name).map((row) => row.name)).toEqual([
      '东海集团',
      '华东集团',
      '星双耀集团',
    ])
  })

  it('assigns semantic widths so identity columns stay one line', () => {
    const columns = folioTableColumns(groups)
    expect(columns.find((column) => column.key === '集团名称')?.width).toBe('wide-content')
    expect(columns.find((column) => column.key === '资料状态')?.width).toBe('content')
    expect(columns.at(-1)?.key).toBe('actions')
  })

  it('includes createdBy and createdAt columns for contracts', () => {
    const contracts: Catalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [{ name: '合同名称', type: 'text', required: true }],
    }
    const keys = folioTableColumns(contracts).map((column) => column.key)
    expect(keys).toContain('createdBy')
    expect(keys).toContain('createdAt')
  })
})
