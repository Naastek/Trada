import type { FolioManagedMasterDataResource } from '../shared/types.js'

export function folioPreferenceFieldText(record: { fields: Record<string, unknown> }, field: string): string {
  const value = record.fields[field]
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('、')
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value.trim() : ''
}

export function folioPreferenceLabel(
  resource: FolioManagedMasterDataResource,
  record: { fields: Record<string, unknown> },
): string {
  const name = resource === 'customers'
    ? folioPreferenceFieldText(record, '全名') || folioPreferenceFieldText(record, '简称')
    : resource === 'products'
      ? folioPreferenceFieldText(record, '产品全名') || folioPreferenceFieldText(record, '产品名称')
      : resource === 'warehouses'
        ? folioPreferenceFieldText(record, '仓库名称')
        : folioPreferenceFieldText(record, '简称') || folioPreferenceFieldText(record, '全名')
  return `${name || '未命名资料'}（共同资料）`
}
