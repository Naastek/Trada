import { formatCustomerName } from '../workspaceModel'
import type { CustomerRecord } from '../../shared/types'
import { folioRecordForLocalId, folioPurposeMatches, folioFieldText, type FolioCatalogPayload, type FolioCatalogRecord, type FolioViewResource } from "./folioCatalog"

const DIRECT_FOLIO_PREFIX = '__folio__:'
export function directFolioValue(resource: FolioViewResource, id: string): string {
  return `${DIRECT_FOLIO_PREFIX}${resource}:${id}`
}
export function directFolioId(resource: FolioViewResource, value: string): string | null {
  const prefix = `${DIRECT_FOLIO_PREFIX}${resource}:`
  return value.startsWith(prefix) ? value.slice(prefix.length) || null : null
}

export function directFolioKind(resource: FolioViewResource): string {
  if (resource === 'customers') return 'entities'
  if (resource === 'products') return 'products'
  if (resource === 'warehouses') return 'locations'
  return 'entities'
}

export function isDirectFolioRecord(resource: FolioViewResource, record: FolioCatalogRecord): boolean {
  return record.availability === 'available' && !['停用', '归档'].includes(String(record.fields['资料状态'])) && folioPurposeMatches(resource, record) && (record.kind === directFolioKind(resource) || (resource === 'products' && record.kind === 'skus'))
}

export function directFolioLabel(resource: FolioViewResource, record: FolioCatalogRecord): string {
  const name = resource === 'customers'
    ? folioFieldText(record, '全名') || folioFieldText(record, '简称')
    : resource === 'products'
      ? folioFieldText(record, '产品全名') || folioFieldText(record, '产品名称')
      : resource === 'warehouses'
        ? folioFieldText(record, '仓库名称')
        : folioFieldText(record, '简称') || folioFieldText(record, '全名')
  return `${name || '未命名资料'}（共同资料）`
}

export function directFolioProductOptions(catalog: FolioCatalogPayload) {
  const boundIds = new Set(catalog.boundRecordIds)
  return catalog.records
    .filter((record) => record.kind === 'products' && record.availability === 'available' && !['停用', '归档'].includes(String(record.fields['资料状态'])))
    .flatMap((product) => {
      if (typeof product.fields['产品全名'] === 'string') {
        return boundIds.has(product.id) ? []
          : [{ value: directFolioValue('products', product.id), label: directFolioLabel('products', product) }]
      }
      const skus = catalog.records.filter((record) => (
        record.kind === 'skus' &&
        Array.isArray(record.fields['所属产品']) &&
        record.fields['所属产品'].length === 1 &&
        record.fields['所属产品'][0] === product.id
      ))
      if (skus.length === 0) {
        return boundIds.has(product.id)
          ? []
          : [{ value: directFolioValue('products', product.id), label: directFolioLabel('products', product) }]
      }
      return skus
        .filter((sku) => !boundIds.has(sku.id) && sku.availability === 'available' && !['停用', '归档'].includes(String(sku.fields['资料状态'])))
        .map((sku) => {
          const productName = folioFieldText(product, '产品名称') || '未命名产品'
          const specification = folioFieldText(sku, '规格名称') || '规格未填写'
          return { value: directFolioValue('products', sku.id), label: `${productName}（${specification}，共同资料）` }
        })
    })
}

export function isLegacyGroupCustomer(catalog: FolioCatalogPayload | null, sourceId: string): boolean {
  return folioRecordForLocalId(catalog, sourceId, 'entities')?.kind === 'groups'
}

export function localFolioCustomerOptions(customers: CustomerRecord[], catalog: FolioCatalogPayload | null) {
  if (!catalog) return []
  return customers.flatMap(customer => {
    const legacy = isLegacyGroupCustomer(catalog, customer.id)
    const mapped = catalog.bindings?.some(binding => binding.sourceRecordId === customer.id)
    if (legacy || (mapped && folioRecordForLocalId(catalog, customer.id, 'entities')?.kind !== 'entities')) return []
    const name = formatCustomerName(customer)
    return [{ value: customer.id, label: name }]
  })
}
