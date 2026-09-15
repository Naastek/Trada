import type { FolioSortDirection, FolioSortState, FolioStatusScope } from './types'

export function normalizeSearchQuery(value: string): string {
  return value.trim().toLowerCase()
}

export function matchesSearchQuery(query: string, ...values: Array<string | null | undefined>): boolean {
  const normalized = normalizeSearchQuery(query)
  if (!normalized) return true
  return values.join(' ').toLowerCase().includes(normalized)
}

export function matchesStatusScope<T extends { status: 'active' | 'inactive' }>(row: T, scope: FolioStatusScope): boolean {
  if (scope === 'all') return true
  return scope === 'active' ? row.status === 'active' : row.status === 'inactive'
}

export function nextFolioSort<Field extends string>(
  current: FolioSortState<Field> | null,
  field: Field,
  defaultDirection: FolioSortDirection = 'asc',
): FolioSortState<Field> {
  if (!current || current.field !== field) return { field, direction: defaultDirection }
  return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export function compareLocaleStrings(left: string, right: string): number {
  return left.localeCompare(right, 'zh-Hans-CN')
}

export function sortIndicator(direction: FolioSortDirection | null): string {
  if (!direction) return ''
  return direction === 'asc' ? ' ↑' : ' ↓'
}
