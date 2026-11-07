import { describe, expect, it } from 'vitest'
import { contractTypeLabel, recordActionLabel, settingsTableColumns, tableCellClassName, tableColumnClassName } from './settingsTablePresentation'

describe('settings table presentation', () => {
  it('omits empty cell classes and preserves supplied classes before presentation flags', () => {
    expect(tableCellClassName({ label: '名称', kind: 'name' })).toBeUndefined()
    expect(tableCellClassName({ label: '操作', kind: 'actions', nowrap: true }, 'selected')).toBe('selected data-table__cell--nowrap data-table__cell--actions')
    expect(tableCellClassName({ label: '操作', kind: 'actions' })).toBe('data-table__cell--actions')
    expect(tableColumnClassName('settings-data-table', { label: '编号', kind: 'code' })).toBe('settings-data-table__col settings-data-table__col--code')
  })

  it('retains separate duplicate-kind customer columns in their original order', () => {
    const companies = settingsTableColumns.customers.filter((column) => column.kind === 'company')
    expect(companies).toEqual([])
    expect(settingsTableColumns.customers.some(column => column.label === '合同及业务操作范围')).toBe(true)
    expect(settingsTableColumns.customers.at(-1)).toEqual({ label: '操作', kind: 'actions', nowrap: true })
  })

  it('keeps contract and action labels distinct', () => {
    expect(['upstream', 'downstream', 'general'].map((type) => contractTypeLabel(type as Parameters<typeof contractTypeLabel>[0]))).toEqual(['上游采购', '下游销售', '通用'])
    expect(Object.keys(settingsTableColumns).map((panel) => recordActionLabel(panel as Parameters<typeof recordActionLabel>[0]))).toEqual(['往来主体', '我方主体', '上游主体', '产品', '合同', '仓库'])
  })
})
