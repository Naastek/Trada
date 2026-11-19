import { TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type { MasterDataResourceName } from '../../shared/types'

export type FolioViewResource = Exclude<MasterDataResourceName, 'contracts'>

export type FolioCatalogRecord = {
  id: string
  kind: string
  version: number
  availability: 'available' | 'archived' | string
  code?: string | null
  legacySkuRecordIds?: string[]
  fields: Record<string, unknown>
}

export type FolioCatalogBinding = {
  folioRecordId: string
  sourceRecordId: string
  legacyGroupId?: string
}

export type FolioCatalogPayload = {
  records: FolioCatalogRecord[]
  boundRecordIds: string[]
  bindings?: FolioCatalogBinding[]
  pendingBindings?: FolioCatalogBinding[]
  unmappedSourceIds?: string[]
}

export const folioCreateKind: Record<FolioViewResource, 'groups' | 'entities' | 'products' | 'locations'> = {
  customers: 'entities',
  serviceCompanies: 'entities',
  upstreamCompanies: 'entities',
  products: 'products',
  warehouses: 'locations',
}

export const folioViewLabels: Record<FolioViewResource, string> = {
  customers: '往来主体',
  serviceCompanies: '我方主体',
  upstreamCompanies: '上游主体',
  products: '产品',
  warehouses: '仓库',
}

export function folioPurposeMatches(resource: FolioViewResource, record: FolioCatalogRecord): boolean {
  if (!['customers', 'serviceCompanies', 'upstreamCompanies'].includes(resource)) return true
  if (record.kind !== 'entities' || !Array.isArray(record.fields['主体用途'])) return false
  if (!record.fields['主体用途'].includes(resource === 'serviceCompanies' ? '我方主体' : '往来主体')) return false
  return resource === 'serviceCompanies' || Array.isArray(record.fields['往来角色']) && record.fields['往来角色'].includes(resource === 'customers' ? '客户' : '供应商')
}

export function folioCreateSearch(resource: FolioViewResource): URLSearchParams {
  return new URLSearchParams({ view: folioCreateKind[resource], action: 'create',
    ...(resource === 'customers' ? { usage: '往来主体', role: '客户' } : resource === 'serviceCompanies' ? { usage: '我方主体' } : resource === 'upstreamCompanies' ? { usage: '往来主体', role: '供应商' } : {}) })
}

export function folioSourceTable(resource: FolioViewResource): string {
  if (resource === 'serviceCompanies') return 'service_companies'
  if (resource === 'upstreamCompanies') return 'upstream_companies'
  return resource
}

export function folioOrigin(): string {
  return import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || 'http://127.0.0.1:5182') : window.location.origin
}

export function folioWorkspaceHref(search: URLSearchParams): string {
  return `${folioOrigin()}${TRADA_DEPLOY_BASE_PATHS.folio}?${search}`
}

export function folioFieldText(record: FolioCatalogRecord | undefined, name: string): string {
  if (!record) return ''
  return folioValueText(record.fields[name])
}

export function folioValueText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('、')
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value.trim() : ''
}

export function folioDisplay(value: unknown, fallback = ''): string {
  return folioValueText(value) || fallback || '/'
}

export function folioCodeLabel(record: FolioCatalogRecord | undefined, unmapped = false): string {
  if (unmapped) return '待关联 Folio'
  if (!record) return '/'
  return record.code?.trim() || '编号异常'
}

export function folioGroupName(records: FolioCatalogRecord[], ids: unknown): string {
  if (!Array.isArray(ids) || ids.length === 0) return ''
  const names = ids.map((id) => {
    if (typeof id !== 'string') return ''
    const group = records.find((record) => record.id === id && record.kind === 'groups')
    return folioFieldText(group, '集团名称') || folioFieldText(group, '简称')
  }).filter(Boolean)
  return names.join('、')
}

export function folioRecordForLocalId(
  catalog: FolioCatalogPayload | null,
  localId: string,
  kind: string,
): FolioCatalogRecord | undefined {
  if (!catalog) return undefined
  const ids = new Set(catalog.bindings?.filter((item) => item.sourceRecordId === localId).map((item) => item.folioRecordId))
  const bound = catalog.records.filter((record) => ids.has(record.id))
  const unified = kind === 'products'
    ? bound.filter((record) => record.kind === 'products' && typeof record.fields['产品全名'] === 'string')
    : []
  const legacySkus = kind === 'products' ? bound.filter((record) => record.kind === 'skus') : []
  const candidates = unified.length ? unified : legacySkus.length ? legacySkus : bound.filter((record) => record.kind === kind)
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) return undefined
  if (bound.length === 1) return bound[0]

  return catalog.records.find((record) => record.id === localId && record.kind === kind)
}

export function emptyFolioCatalog(): FolioCatalogPayload {
  return { records: [], boundRecordIds: [], bindings: [], pendingBindings: [], unmappedSourceIds: [] }
}

export function parseFolioCatalog(value: unknown): FolioCatalogPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyFolioCatalog()
  const payload = value as Partial<FolioCatalogPayload>
  return {
    records: Array.isArray(payload.records) ? payload.records : [],
    boundRecordIds: Array.isArray(payload.boundRecordIds) ? payload.boundRecordIds : [],
    bindings: Array.isArray(payload.bindings) ? payload.bindings : [],
    pendingBindings: Array.isArray(payload.pendingBindings) ? payload.pendingBindings : [],
    unmappedSourceIds: Array.isArray(payload.unmappedSourceIds) ? payload.unmappedSourceIds : [],
  }
}
