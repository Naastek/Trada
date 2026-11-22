import type { Catalog, FolioRecord, HistoryChange } from './api'
import { locationStatusLabel } from './folioTable'

export function valueText(value: unknown, known: boolean, fieldName: string, catalog: Catalog, catalogs: Catalog[], records: FolioRecord[]): string {
  if (!known) return '未取得'
  if (value === null || value === '' || Array.isArray(value) && value.length === 0) return '空'
  if (catalog.key === 'locations' && fieldName === '资料状态') {
    const label = locationStatusLabel(value)
    if (label) return label
  }
  const field = catalog.fields.find(item => item.name === fieldName)
  if (Array.isArray(value)) {
    if (field?.type === 'link') return value.map(id => {
      const record = records.find(item => item.id === id && item.kind === field.target)
      const target = catalogs.find(item => item.key === field.target)
      return record ? `当前名称：${String(record.fields[target?.nameField ?? ''] ?? record.code ?? '未命名资料')}（当时名称未记录）` : '关联资料当时名称未记录'
    }).join('；')
    if (field?.type === 'attachment') return value.map(item => item && typeof item === 'object' && 'name' in item ? String(item.name) : '附件名称未取得').join('；')
    return value.map(item => typeof item === 'string' || typeof item === 'number' ? String(item) : '内容待核对').join('；')
  }
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return '内容待核对'
}

export const historyModules = new Map([
  ['groups', '往来集团'], ['entities', '主体'], ['products', '产品'], ['locations', '地点'],
])

export function historyModule(change: HistoryChange, records: FolioRecord[]) {
  const kind = change.record.kind === 'skus' ? 'products' : change.record.kind
  if (historyModules.has(kind)) return kind
  const matches = new Set(records
    .filter(record => record.id === change.record.id || record.legacySkuRecordIds?.includes(change.record.id))
    .map(record => record.kind)
    .filter(key => historyModules.has(key)))
  return matches.size === 1 ? [...matches][0] : ''
}
