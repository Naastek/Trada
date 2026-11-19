import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

import { normalizeFields, PRODUCT_PACKAGING_FIELDS } from '../server/catalog.js'

type Row = Record<string, string | number | null>
type RecordRow = { id: string; kind: 'products' | 'skus'; code: string; external_id: string | null; version: number; availability: string; sync_status: string; sync_error: string | null; fields_json: string }
type Binding = { recordId: string; fieldName: string; publishAfterVersion?: number }
const encoded = JSON.stringify
const digest = (value: unknown) => createHash('sha256').update(encoded(value)).digest('hex')
const key = (row: Row) => [String(row.source_system), String(row.source_table), String(row.source_record_id)] as const
const requireInvariant: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message)
}

export function planUnifiedProducts(db: DatabaseSync) {
  requireInvariant(db.prepare('pragma user_version').get()?.user_version === 3, '统一产品迁移要求 Folio catalog v3')
  requireInvariant(db.prepare('select 1 from folio_primary_settings where id=1').get(), '统一产品迁移要求 Folio 正式资料库')
  requireInvariant(!db.prepare("select 1 from folio_projection_jobs where status='running'").get(), '应用投影尚未停止')
  requireInvariant(!db.prepare("select 1 from folio_sync_runs where status in ('queued','running')").get(), '资料同步尚未停止')
  requireInvariant(!db.prepare("select 1 from folio_projection_conflicts where source_table='products'").get(), '存在待处理产品投影冲突')
  const records = db.prepare("select id,kind,code,external_id,version,availability,sync_status,sync_error,fields_json from folio_records where kind in ('products','skus') order by id").all() as RecordRow[]
  const byId = new Map(records.map(item => [item.id, item]))
  const receipts = db.prepare("select p.record_id,p.external_id,p.version,p.create_attempted from folio_primary_receipts p join folio_records r on r.id=p.record_id where r.kind in ('products','skus') order by p.record_id").all() as Row[]
  const backupIds = new Map(receipts.map(row => [String(row.record_id), row.external_id as string | null]))
  const parents = new Map<string, string>()
  const pairedProductIds = new Set<string>()
  const pairs = records.filter(row => row.kind === 'skus').map(sku => {
    const skuFields = normalizeFields('skus', JSON.parse(sku.fields_json))
    const [productId] = skuFields['所属产品'] as string[]
    const product = byId.get(productId!)
    requireInvariant(product?.kind === 'products' && !pairedProductIds.has(product.id), `规格 ${sku.code} 没有唯一对应产品`)
    requireInvariant(product.code && sku.code, '产品和规格均须保留原编号')
    requireInvariant([product, sku].every(row => (!row.sync_error && (row.sync_status === 'synced' || row.sync_status === 'pending')) || (row.sync_status === 'missing' && row.availability === 'archived')), '存在待核对的产品或规格')
    parents.set(sku.id, product.id)
    pairedProductIds.add(product.id)
    const rawProduct = normalizeFields('products', JSON.parse(product.fields_json))
    const archived = [product, sku].some(row => row.availability === 'archived') || [rawProduct, skuFields].some(fields => fields['资料状态'] === '归档')
    const packaging = Object.fromEntries(PRODUCT_PACKAGING_FIELDS.map(name => [name, skuFields[name]]))
    const fields = normalizeFields('products', { ...rawProduct, ...packaging, '资料状态': archived ? '归档' : '正常' }, true)
    for (const name of PRODUCT_PACKAGING_FIELDS) requireInvariant(isDeepStrictEqual(fields[name], JSON.parse(sku.fields_json)[name] ?? null), `规格 ${sku.code} 的 ${name} 无法无损迁移`)
    return { product, sku, fields, archived, backupId: backupIds.get(product.id) ?? product.external_id, skuBackupId: backupIds.get(sku.id) ?? sku.external_id }
  })
  requireInvariant(pairs.length === records.filter(row => row.kind === 'products').length, '存在没有对应规格的产品，请先核对')
  requireInvariant(new Set(pairs.map(pair => pair.fields['产品全名'])).size === pairs.length, '迁移后的产品全名存在重复，请先核对')

  const mappings = db.prepare("select * from folio_source_mappings where kind in ('products','skus') or source_table='products' order by source_system,source_table,source_record_id,kind").all() as Row[]
  const mappingsBySource = new Map<string, Row[]>()
  for (const row of mappings) {
    const sourceKey = encoded(key(row))
    const group = mappingsBySource.get(sourceKey) ?? []
    group.push(row)
    mappingsBySource.set(sourceKey, group)
  }
  const mergedMappings = [...mappingsBySource.values()].map(group => {
    const source = group[0]!
    const productIds = new Set(group.map(row => row.kind === 'skus' ? parents.get(String(row.record_id)) : row.record_id))
    const [productId] = productIds
    requireInvariant(source.source_table === 'products' && productIds.size === 1 && typeof productId === 'string' && byId.get(productId)?.kind === 'products', '来源映射关联了不同的产品')
    const keep = group.find(row => row.kind === 'products')
    const sku = group.find(row => row.kind === 'skus')
    return { source, keep, sku, productId, externalId: backupIds.get(productId) ?? byId.get(productId)!.external_id }
  })
  const ownerBySource = new Map(mergedMappings.map(row => [encoded(key(row.source)), row.productId]))
  const projections = db.prepare('select * from folio_projection_baselines order by source_system,source_table,source_record_id').all() as Row[]
  const projectionChanges = projections.flatMap(row => {
    const bindings = JSON.parse(String(row.bindings_json)) as Record<string, Binding>
    if (row.source_table !== 'products') {
      requireInvariant(!Object.values(bindings).some(binding => byId.has(binding.recordId)), '非产品来源含有产品绑定')
      return []
    }
    const productId = ownerBySource.get(encoded(key(row)))
    requireInvariant(productId, '产品投影缺少来源映射')
    const version = byId.get(productId)!.version + 1
    const next = Object.fromEntries(Object.entries(bindings).map(([name, binding]) => {
      requireInvariant((parents.get(binding.recordId) ?? binding.recordId) === productId, '同一投影绑定了不同产品')
      return [name, { ...binding, recordId: productId, ...(binding.publishAfterVersion !== undefined ? { publishAfterVersion: version } : {}) }]
    }))
    return [{ row, bindings: next }]
  })
  const syncBaselines = db.prepare("select b.* from folio_sync_baselines b join folio_records r on r.id=b.record_id where r.kind in ('products','skus') order by b.record_id").all() as Row[]
  return { pairs, mergedMappings, projectionChanges, hash: digest({ records, receipts, mappings, projectionChanges, syncBaselines }) }
}

export function applyUnifiedProducts(db: DatabaseSync, expectedHash: string, timestamp = new Date().toISOString()) {
  db.exec('pragma foreign_keys=on; begin immediate')
  try {
    const plan = planUnifiedProducts(db)
    requireInvariant(plan.hash === expectedHash, '产品、规格或来源绑定在核对后已变化')
    db.exec(`create table folio_legacy_product_skus (
      sku_id text primary key references folio_records(id),
      product_id text not null references folio_records(id)
    ) strict`)
    for (const { product, sku, fields, archived } of plan.pairs) {
      const version = product.version + 1
      const availability = archived ? 'archived' : 'available'
      const fieldJson = encoded(fields)
      db.prepare('insert into folio_legacy_product_skus values (?,?)').run(sku.id, product.id)
      db.prepare('update folio_records set fields_json=?, version=?, availability=?, updated_at=? where id=?')
        .run(fieldJson, version, availability, timestamp, product.id)
      db.prepare(`insert into folio_record_revisions(record_id,version,fields_json,external_id,code,availability,source,actor_auth_user_id,created_at)
        values (?,?,?,?,?,?,'unified-product-migration','system:unified-products',?)`)
        .run(product.id, version, fieldJson, product.external_id, product.code, availability, timestamp)

    }
    for (const { source, keep, sku, productId, externalId } of plan.mergedMappings) {
      if (keep) {
        db.prepare("update folio_source_mappings set external_id=? where source_system=? and source_table=? and source_record_id=? and kind='products'")
          .run(externalId, ...key(source))
        if (sku) db.prepare("delete from folio_source_mappings where source_system=? and source_table=? and source_record_id=? and kind='skus'").run(...key(source))
      } else {
        db.prepare("update folio_source_mappings set kind='products', record_id=?, external_id=? where source_system=? and source_table=? and source_record_id=? and kind='skus'")
          .run(productId, externalId, ...key(source))
      }
    }
    for (const { row, bindings } of plan.projectionChanges) {
      db.prepare('update folio_projection_baselines set bindings_json=?,version=version+1,updated_at=? where source_system=? and source_table=? and source_record_id=?')
        .run(encoded(bindings), timestamp, ...key(row))
    }
    requireInvariant(!db.prepare('pragma foreign_key_check').get(), '迁移后存在无效资料引用')
    db.exec('pragma user_version=4; commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

function report(db: DatabaseSync) {
  const plan = planUnifiedProducts(db)
  return {
    hash: plan.hash,
    records: plan.pairs.map(({ product, sku, fields, archived, backupId, skuBackupId }) => ({
      kind: 'products', id: product.id, code: product.code, version: product.version + 1,
      legacySkuRecordIds: [sku.id], legacySkuCode: sku.code,
      backupId, skuBackupId, archived, fields,
    })),
    projectionSources: plan.projectionChanges.length,
  }
}

export function prepareUnifiedProductManagedSources(db: DatabaseSync, app: string, input: unknown) {
  requireInvariant(['formdesk', 'stoka', 'richer'].includes(app), '应用来源无效')
  requireInvariant(input && typeof input === 'object' && !Array.isArray(input), '应用受管资料配置无效')
  const config = structuredClone(input) as Record<string, Record<string, Record<string, string>>>
  if (config.products === undefined) return config
  requireInvariant(config.products && typeof config.products === 'object' && !Array.isArray(config.products), '应用产品配置无效')
  const plan = planUnifiedProducts(db)
  const bySource = new Map(plan.projectionChanges.filter(({ row }) => row.source_system === app)
    .map(({ row, bindings }) => [String(row.source_record_id), { previous: JSON.parse(String(row.bindings_json)) as Record<string, Binding>, bindings }]))
  for (const [id, fields] of Object.entries(config.products)) {
    const source = bySource.get(id)
    requireInvariant(source && fields && typeof fields === 'object' && !Array.isArray(fields), `产品来源 ${id} 没有对应投影`)
    const identities = (bindings: Record<string, Binding>) => Object.fromEntries(Object.entries(bindings).map(([name, binding]) => [name, binding.recordId]))
    requireInvariant(isDeepStrictEqual(fields, identities(source.previous)), `产品来源 ${id} 与现有投影身份不符`)
    config.products[id] = identities(source.bindings)
  }
  return config
}

async function main() {
  const [mode, sqlitePath, planPath, backupPath] = process.argv.slice(2)
  requireInvariant(sqlitePath && isAbsolute(sqlitePath), '请提供 Folio SQLite 绝对路径')
  requireInvariant(statSync(sqlitePath).isFile(), 'Folio SQLite 路径无效')
  requireInvariant(mode === '--plan' || mode === '--apply' || mode === '--managed', '用法：--plan /绝对路径/folio.sqlite，--apply /绝对路径/folio.sqlite /计划.json /备份.sqlite，或 --managed /绝对路径/folio.sqlite 应用 /受管配置.json')
  const db = new DatabaseSync(sqlitePath, { readOnly: mode !== '--apply' })
  try {
    if (mode === '--plan' || mode === '--managed') {
      db.exec('begin')
      if (mode === '--managed') {
        requireInvariant(planPath && backupPath && isAbsolute(backupPath), '请提供应用与受管配置的绝对路径')
        console.log(JSON.stringify(prepareUnifiedProductManagedSources(db, planPath, JSON.parse(readFileSync(backupPath, 'utf8'))), null, 2))
      } else {
        console.log(JSON.stringify(report(db), null, 2))
      }
      db.exec('rollback')
    } else {
      requireInvariant(planPath && backupPath && isAbsolute(planPath) && isAbsolute(backupPath), '应用迁移前须明确核对计划和备份路径')
      requireInvariant(!statSync(backupPath, { throwIfNoEntry: false }), '备份路径已存在，请保留原备份并提供新路径')
      const reviewed = JSON.parse(readFileSync(planPath, 'utf8'))
      requireInvariant(isDeepStrictEqual(report(db), reviewed), '迁移计划与当前资料不符')
      await backup(db, backupPath)
      const saved = new DatabaseSync(backupPath, { readOnly: true })
      try {
        requireInvariant(saved.prepare('pragma quick_check').get()?.quick_check === 'ok' && planUnifiedProducts(saved).hash === reviewed.hash, '迁移备份完整性或身份不符')
      } finally {
        saved.close()
      }
      applyUnifiedProducts(db, reviewed.hash)
      console.log(JSON.stringify({ version: 4, products: reviewed.records.length, projectionSources: reviewed.projectionSources }))
    }
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
