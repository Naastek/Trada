import type { DataTableColumnSpec } from '@trada/ui/table'
import type { Catalog, CatalogField, FolioRecord } from './api'

export type FolioStatusScope = 'all' | 'active' | 'inactive' | 'deleted'
export type FolioSortDirection = 'asc' | 'desc'
export type FolioSort = { field: string; direction: FolioSortDirection }

export const FOLIO_STATUS_FILTER_OPTIONS = [
  { value: 'active', label: '正常' },
  { value: 'inactive', label: '归档' },
] as const

export function contractRemainingDays(purgeAt?: string | null): number | null {
  if (!purgeAt) return null
  const ms = new Date(purgeAt).getTime() - Date.now()
  if (!Number.isFinite(ms)) return null
  if (ms <= 0) return 0
  return Math.max(1, Math.ceil(ms / 86_400_000))
}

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

export function sameFillValue(field: CatalogField, left: unknown, right: unknown) {
  function comparable(value: unknown) {
    if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') {
      return Array.isArray(value) ? value : []
    }
    if (field.name === '资料状态') value = canonicalFolioStatus(value)
    const trimmed = typeof value === 'string' ? value.trim() || null : value ?? null
    if (field.type === 'number' && typeof trimmed === 'string' && /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
      const quantity = Number(trimmed)
      if (Number.isFinite(quantity)) return quantity
    }
    return trimmed
  }
  return JSON.stringify(comparable(left)) === JSON.stringify(comparable(right))
}

export function matchesStatusScope(fields: Record<string, unknown>, scope: FolioStatusScope, availability?: string) {
  const deleted = availability === 'deleted' || canonicalFolioStatus(fields['资料状态']) === '已删除'
  if (scope === 'deleted') return deleted
  if (deleted) return false
  if (scope === 'all') return true
  const archived = availability === 'archived' || canonicalFolioStatus(fields['资料状态']) === '归档'
  return scope === 'inactive' ? archived : !archived
}

export function folioRecordStatus(record: FolioRecord) {
  if (record.availability === 'deleted' || canonicalFolioStatus(record.fields['资料状态']) === '已删除') {
    const remaining = contractRemainingDays(record.purgeAt)
    return remaining !== null && remaining > 0 ? `已删除（剩 ${remaining} 天）` : '已删除'
  }
  return matchesStatusScope(record.fields, 'inactive', record.availability) ? '归档' : '正常'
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
  if (value === 'inactive' || value === 'active' || value === 'deleted') return value
  return 'all'
}

function fieldWidth(catalog: Catalog, fieldName: string): DataTableColumnSpec['width'] {
  const field = catalog.fields.find((item) => item.name === fieldName)
  if (fieldName === catalog.nameField || field?.type === 'link') return 'wide-content'
  return 'content'
}

const skuColumnFields: Record<string, string> = {
  product: '所属产品', name: '规格名称', net: '每包装净含量', pack: '包装单位', status: '资料状态',
}

export function catalogColumnField(catalog: Catalog, key: string) {
  const name = key === 'weight' ? '每包装净重' : catalog.key === 'skus' ? skuColumnFields[key] ?? key : key
  return catalog.fields.find(field => field.name === name)
}

export function usesDerivedNetWeight(catalog: Catalog, unit: unknown) {
  return catalog.key === 'products' && catalog.nameField === '产品全名' && ['kg', 'g', 'MT'].includes(String(unit))
}

export function folioTableColumns(catalog: Catalog): DataTableColumnSpec[] {
  if (catalog.key === 'skus') {
    return [
      { key: 'code', width: 'content' },
      { key: 'product', width: 'wide-content' },
      { key: 'name', width: 'wide-content' },
      { key: 'net', width: 'quantity' },
      { key: '计量单位', width: 'content' },
      { key: 'pack', width: 'status' },
      { key: 'weight', width: 'quantity' },
      { key: '净重单位', width: 'content' },
      { key: 'status', width: 'content' },
      { key: 'sync', width: 'status' },
      { key: 'actions', width: 'actions' },
    ]
  }
  if (catalog.key === 'products' && catalog.nameField === '产品全名') {
    return [
      { key: 'code', width: 'content' },
      { key: '产品全名', width: 'wide-content' },
      { key: '产品名称', width: 'wide-content' },
      { key: '品牌', width: 'content' },
      { key: '每包装净含量', width: 'quantity' },
      { key: '计量单位', width: 'content' },
      { key: '包装单位', width: 'content' },
      { key: 'weight', width: 'quantity' },
      { key: '净重单位', width: 'content' },
      { key: '资料状态', width: 'content' },
      { key: 'actions', width: 'actions' },
    ]
  }
  if (catalog.key === 'contracts') {
    return [
      { key: 'code', width: 'content' },
      { key: '合同名称', width: 'wide-content' },
      { key: '合同类型', width: 'content' },
      { key: '合同种类', width: 'content' },
      { key: '我方主体', width: 'wide-content' },
      { key: '签约相对方', width: 'wide-content' },
      { key: '合同到期日', width: 'content' },
      { key: '合同原件', width: 'status' },
      { key: '资料状态', width: 'content' },
      { key: 'createdBy', width: 'content' },
      { key: 'createdAt', width: 'content' },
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
      { key: '资料状态', width: 'content' },
      { key: 'sync', width: 'wide-content' },
      { key: 'actions', width: 'actions' },
    ]
  }
  return [
    { key: 'code', width: 'content' },
    ...catalog.fields.map((field) => ({ key: field.name, width: fieldWidth(catalog, field.name) })),
    { key: 'sync', width: 'status' },
    { key: 'actions', width: 'actions' },
  ]
}
