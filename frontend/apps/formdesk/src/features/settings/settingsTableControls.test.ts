import { describe, expect, it } from 'vitest'
import { filterAndSortSettingsRecords } from './settingsTableControls'

describe('filterAndSortSettingsRecords', () => {
  const records = [
    { name: '远海供应链', code: 'C-10', status: '使用中' },
    { name: '北方贸易', code: 'C-2', status: '停用' },
    { name: '华东物流', code: 'C-1', status: '使用中' },
  ]

  it('searches every supplied display value before sorting the matched records', () => {
    const result = filterAndSortSettingsRecords({
      records,
      query: '使用中',
      sort: { column: 'code', direction: 'ascending' },
      searchText: (record) => `${record.name} ${record.code} ${record.status}`,
      sortValue: (record, column) => record[column as keyof typeof record],
    })

    expect(result.map((record) => record.code)).toEqual(['C-1', 'C-10'])
  })

  it('keeps the supplied order when no sort is active', () => {
    const result = filterAndSortSettingsRecords({
      records,
      query: '',
      sort: null,
      searchText: (record) => record.name,
      sortValue: (record) => record.name,
    })

    expect(result.map((record) => record.name)).toEqual(['远海供应链', '北方贸易', '华东物流'])
  })
})
