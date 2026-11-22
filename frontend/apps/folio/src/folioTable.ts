import type { DataTableColumnSpec } from '@trada/ui/table'
import type { Catalog } from './api'

export type FolioStatusScope = 'all' | 'active' | 'inactive'
export type FolioSortDirection = 'asc' | 'desc'
export type FolioSort = { field: string; direction: FolioSortDirection }

export const FOLIO_STATUS_FILTER_OPTIONS = [
  { value: 'active', label: '正常' },
  { value: 'inactive', label: '归档' },
] as const

export function normalizeSearchQuery(value: string) {
  return value.trim().toLocaleLowerCase()
}

export function matchesSearchQuery(query: string, ...fields: unknown[]) {
  const needle = normalizeSearchQuery(query)
  if (!needle) return true
  return fields.some((value) => String(value ?? '').toLocaleLowerCase().includes(needle))
}

export function canonicalFolioStatus(value: unknown) {
  return value === '使用中' ? '正常' : value === '停用' ? '归档' : value
}

export function locationStatusLabel(value: unknown) {
  const status = canonicalFolioStatus(value)
  if (status === '正常') return '使用中'
  if (status === '归档') return '停用'
  return undefined
}

export function matchesStatusScope(fields: Record<string, unknown>, scope: FolioStatusScope, availability?: string) {
  if (scope === 'all') return true
  const archived = availability === 'archived' || canonicalFolioStatus(fields['资料状态']) === '归档'
  return scope === 'inactive' ? archived : !archived
}

export function nextFolioSort(current: FolioSort | null, field: string): FolioSort {
  if (current?.field === field) return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { field, direction: 'asc' }
}

export function compareLocaleStrings(a: string, b: string) {
  return a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
}

export function sortFolioRows<T>(rows: readonly T[], sort: FolioSort | null, valueOf: (row: T, field: string) => unknown) {
  if (!sort) return [...rows]
  return [...rows].sort((left, right) => {
    const delta = compareLocaleStrings(String(valueOf(left, sort.field) ?? ''), String(valueOf(right, sort.field) ?? ''))
    return sort.direction === 'asc' ? delta : -delta
  })
}

export function sortIndicator(direction: FolioSortDirection | undefined) {
  if (direction === 'asc') return ' ↑'
  if (direction === 'desc') return ' ↓'
  return ''
}

export function parseStatusScope(values: string[]): FolioStatusScope {
  const value = values[0]
  if (value === 'inactive' || value === 'active') return value
  return 'all'
}

function fieldWidth(catalog: Catalog, fieldName: string): DataTableColumnSpec['width'] {
  if (fieldName === '资料状态') return 'status'
  const field = catalog.fields.find((item) => item.name === fieldName)
  if (fieldName === catalog.nameField || field?.type === 'link') return 'wide-content'
  return 'content'
}

export function folioTableColumns(catalog: Catalog): DataTableColumnSpec[] {
  if (catalog.key === 'skus') {
    return [
      { key: 'code', width: 'content' },
      { key: 'product', width: 'wide-content' },
      { key: 'name', width: 'wide-content' },
      { key: 'net', width: 'quantity' },
      { key: 'pack', width: 'status' },
      { key: 'weight', width: 'quantity' },
      { key: 'status', width: 'status' },
      { key: 'sync', width: 'status' },
      { key: 'actions', width: 'actions' },
    ]
  }
  if (catalog.key === 'products' && catalog.nameField === '产品全名') {
    return [
      { key: 'code', width: 'content' },
      { key: '产品全名', width: 'wide-content' },
      { key: '品牌', width: 'content' },
      { key: 'weight', width: 'quantity' },
      { key: '资料状态', width: 'status' },
      { key: 'actions', width: 'actions' },
    ]
  }
  if (catalog.key === 'locations') {
    return [
      { key: 'code', width: 'content' },
      { key: catalog.nameField, width: 'wide-content' },
      { key: '所属集团', width: 'wide-content' },
      { key: '详细地址', width: 'wide-content' },
      ...['所在地区', '联系人', '联系电话'].filter(name => catalog.fields.some(field => field.name === name))
        .map(key => ({ key, width: 'content' as const })),
      { key: '资料状态', width: 'status' },
      { key: 'sync', width: 'wide-content' },
      { key: 'actions', width: 'actions' },
    ]
  }
  const fields = catalog.fields.filter((field) => field.type !== 'attachment').slice(0, 6)
  return [
    { key: 'code', width: 'content' },
    ...fields.map((field) => ({ key: field.name, width: fieldWidth(catalog, field.name) })),
    { key: 'sync', width: 'status' },
    { key: 'actions', width: 'actions' },
  ]
}
