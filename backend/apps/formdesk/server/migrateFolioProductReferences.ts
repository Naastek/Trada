import type { DatabaseSync } from 'node:sqlite'

import { legacyProductBindingSchemaSql } from './folioSourceBindingStorage.js'

type ProductAlias = {
  id: string
  legacySkuRecordIds: string[]
}

type StoredReference = {
  sourceId: string
  identity?: string
  status?: string
  fieldRecords: string
}

export function readFolioProductAliases(input: unknown): ProductAlias[] {
  if (!input || typeof input !== 'object' || !('records' in input) || !Array.isArray(input.records)) {
    throw new Error('应提供 Folio 消费者目录响应')
  }
  const productIds = new Set<string>()
  return input.records.flatMap(record => {
    if (!record || record.kind !== 'products') return []
    if (typeof record.id !== 'string' || !record.id.trim() || productIds.has(record.id) ||
      !Array.isArray(record.legacySkuRecordIds) || record.legacySkuRecordIds.some((id: unknown) => typeof id !== 'string' || !id.trim())) {
      throw new Error('Folio 产品编号或历史规格身份无效')
    }
    productIds.add(record.id)
    return [{ id: record.id, legacySkuRecordIds: record.legacySkuRecordIds as string[] }]
  })
}

/** Repoint current bindings in the cutover window. Keep local product IDs and versioned document evidence intact. */
export function migrateFolioProductReferences(db: DatabaseSync, products: ProductAlias[], apply: boolean) {
  const aliases = new Map<string, string>()
  const productIds = new Set(products.map(product => product.id))
  for (const product of products) for (const sku of product.legacySkuRecordIds) {
    if (productIds.has(sku) || aliases.has(sku)) throw new Error('Folio 历史规格身份重复')
    aliases.set(sku, product.id)
  }

  db.exec('begin immediate')
  try {
    db.exec(legacyProductBindingSchemaSql)
    const bindings = db.prepare(`
      select source_id as sourceId, folio_record_id as identity, status, field_records_json as fieldRecords
      from folio_source_bindings where resource_type='products'
    `).all() as StoredReference[]
    const availability = db.prepare(`
      select source_id as sourceId, field_records_json as fieldRecords from folio_source_availability where resource_type='products'
    `).all() as StoredReference[]

    function canonical(row: StoredReference) {
      const parsed: unknown = JSON.parse(row.fieldRecords)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        !Object.keys(parsed).length || Object.entries(parsed).some(([field, id]) =>
          !['officialName', 'specification'].includes(field) || typeof id !== 'string' || !id.trim())) {
        throw new Error(`产品 ${row.sourceId} 的 Folio 字段关联无效`)
      }
      const prior = parsed as Record<string, string>
      const sku = prior.specification
      const product = sku ? aliases.get(sku) : undefined
      if (!product) {
        if ((sku && prior.officialName && sku !== prior.officialName) || row.identity && aliases.has(row.identity)) {
          throw new Error(`产品 ${row.sourceId} 的历史规格缺少有效 Folio 关联`)
        }
        if ([prior.officialName, sku, row.identity].some(id => id && !productIds.has(id))) {
          throw new Error(`产品 ${row.sourceId} 的当前 Folio 产品不在目录中`)
        }
        if (row.identity && row.identity !== prior.officialName) throw new Error(`产品 ${row.sourceId} 的 Folio 产品关联不一致`)
        return undefined
      }
      const incorrectProduct = (prior.officialName || row.identity) && prior.officialName !== product
      const incorrectIdentity = row.identity && row.identity !== sku && row.identity !== product
      if (incorrectProduct || incorrectIdentity) {
        throw new Error(`产品 ${row.sourceId} 的 Folio 产品与规格关联不一致`)
      }
      return { product, fields: JSON.stringify({ ...prior, specification: product }) }
    }

    const targets = new Map(bindings.map(row => [row.identity, row.sourceId]))
    const affectedBindings = bindings.flatMap(row => {
      const next = canonical(row)
      if (!next) return []
      const existing = targets.get(next.product)
      if (row.status !== 'active' || existing && existing !== row.sourceId) {
        throw new Error(`产品 ${row.sourceId} 有未完成或冲突的 Folio 关联`)
      }
      targets.set(next.product, row.sourceId)
      return [{ row, next }]
    })
    const affectedAvailability = availability.flatMap(row => {
      const next = canonical(row)
      return next ? [{ row, next }] : []
    })
    if (apply) {
      const history = db.prepare('insert into folio_legacy_product_bindings (source_id, legacy_field_records_json) values (?, ?)')
      const updateBinding = db.prepare(`
        update folio_source_bindings set folio_record_id=?, field_records_json=?, updated_at=?
        where resource_type='products' and source_id=?
      `)
      const updateAvailability = db.prepare(`
        update folio_source_availability set field_records_json=?, updated_at=? where resource_type='products' and source_id=?
      `)
      const timestamp = new Date().toISOString()
      for (const { row, next } of affectedBindings) {
        history.run(row.sourceId, row.fieldRecords)
        updateBinding.run(next.product, next.fields, timestamp, row.sourceId)
      }
      for (const { row, next } of affectedAvailability) updateAvailability.run(next.fields, timestamp, row.sourceId)
    }
    db.exec(apply ? 'commit' : 'rollback')
    return { bindings: affectedBindings.length, availability: affectedAvailability.length }
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}
