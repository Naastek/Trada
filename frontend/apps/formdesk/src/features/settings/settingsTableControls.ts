export type SettingsTableSort = {
  column: string
  direction: 'ascending' | 'descending'
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase('zh-Hans-CN')
}

export function filterAndSortSettingsRecords<T>({
  records,
  query,
  sort,
  searchText,
  sortValue,
}: {
  records: readonly T[]
  query: string
  sort: SettingsTableSort | null
  searchText: (record: T) => string
  sortValue: (record: T, column: string) => string
}): T[] {
  const normalizedQuery = normalized(query)
  const filtered = normalizedQuery
    ? records.filter((record) => normalized(searchText(record)).includes(normalizedQuery))
    : [...records]

  if (!sort) return filtered

  const direction = sort.direction === 'ascending' ? 1 : -1
  return filtered.sort((left, right) => {
    const compared = sortValue(left, sort.column).localeCompare(
      sortValue(right, sort.column),
      'zh-Hans-CN',
      { numeric: true, sensitivity: 'base' },
    )
    return compared * direction
  })
}
