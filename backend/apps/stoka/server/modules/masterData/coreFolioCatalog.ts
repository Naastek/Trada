import type { Queryable } from '../../shared/types.js'
import { badRequest, HttpError } from '../../shared/errors.js'
import { folioProductPackaging } from './folioProduct.js'
import { createCustomer, createProduct, createWarehouse } from './masterDataService.js'

export interface CoreFolioCatalogItem {
  id: string
  kind: 'groups' | 'products' | 'locations'
  code: string | null
  name: string
  availability: string
  fields: Record<string, unknown>
}

let cachedHasFolioTable: WeakMap<object, boolean> = new WeakMap()

export async function hasCoreFolioRecordsTable(pool: Queryable): Promise<boolean> {
  const key = pool as object
  if (cachedHasFolioTable.get(key) === true) return true
  try {
    await pool.query('select 1 from folio.records limit 0')
    cachedHasFolioTable.set(key, true)
    return true
  } catch {
    return false
  }
}

export function resetCoreFolioTableCache() {
  cachedHasFolioTable = new WeakMap()
}

async function resolveBoundFolioIds(
  pool: Queryable,
  sourceTable: 'customers' | 'products' | 'warehouses',
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (!sourceIds.length) return map
  try {
    const placeholders = sourceIds.map((_, i) => `$${i + 2}`).join(', ')
    const result = await pool.query<{ source_id: string; folio_record_id: string }>(
      `select source_id, folio_record_id
       from folio_source_bindings
       where source_table = $1 and source_id in (${placeholders})`,
      [sourceTable, ...sourceIds],
    )
    for (const row of result.rows) {
      map.set(row.source_id, row.folio_record_id)
    }
  } catch {
    // Table may not exist in minimal unit-test fixtures
  }
  return map
}

async function loadFolioRecordsByIds(
  pool: Queryable,
  ids: readonly string[],
): Promise<Map<string, { id: string; kind: string; code: string | null; availability: string; fields: Record<string, unknown> }>> {
  const map = new Map<string, { id: string; kind: string; code: string | null; availability: string; fields: Record<string, unknown> }>()
  if (!ids.length || !(await hasCoreFolioRecordsTable(pool))) return map
  const uniqueIds = [...new Set(ids)]
  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const result = await pool.query<{
    id: string
    kind: string
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where id in (${placeholders})`,
    uniqueIds,
  )
  for (const row of result.rows) {
    map.set(row.id, row)
  }
  return map
}

export async function isFolioRecordArchived(
  pool: Queryable,
  recordId: string,
  sourceTable?: 'customers' | 'products' | 'warehouses',
): Promise<boolean> {
  if (!(await hasCoreFolioRecordsTable(pool))) return false
  const lookupIds = [recordId]
  if (sourceTable) {
    const bound = await resolveBoundFolioIds(pool, sourceTable, [recordId])
    const folioId = bound.get(recordId)
    if (folioId && folioId !== recordId) lookupIds.push(folioId)
  }
  const placeholders = lookupIds.map((_, i) => `$${i + 1}`).join(', ')
  const result = await pool.query<{ availability: string }>(
    `select availability from folio.records where id in (${placeholders})`,
    lookupIds,
  )
  return result.rows.some((row) => row.availability === 'archived')
}

export async function enrichCustomersWithCoreFolio<T extends Record<string, unknown>>(
  pool: Queryable,
  rows: T[],
): Promise<T[]> {
  if (!rows.length || !(await hasCoreFolioRecordsTable(pool))) return rows
  const ids = rows.map((r) => String(r.id))
  const bindings = await resolveBoundFolioIds(pool, 'customers', ids)
  const folioRecords = await loadFolioRecordsByIds(pool, [...ids, ...bindings.values()])
  return rows.map((row) => {
    const id = String(row.id)
    const rec = folioRecords.get(bindings.get(id) ?? id) ?? folioRecords.get(id)
    if (!rec) return row
    const liveName = typeof rec.fields?.['集团名称'] === 'string' && rec.fields['集团名称'].trim()
      ? rec.fields['集团名称'].trim()
      : null
    return {
      ...row,
      ...(liveName ? { customer_name: liveName } : {}),
      folio_record_id: rec.id,
      folio_availability: rec.availability,
    }
  })
}

export async function enrichProductsWithCoreFolio<T extends Record<string, unknown>>(
  pool: Queryable,
  rows: T[],
): Promise<T[]> {
  if (!rows.length || !(await hasCoreFolioRecordsTable(pool))) return rows
  const ids = rows.map((r) => String(r.id))
  const bindings = await resolveBoundFolioIds(pool, 'products', ids)
  const folioRecords = await loadFolioRecordsByIds(pool, [...ids, ...bindings.values()])
  return rows.map((row) => {
    const id = String(row.id)
    const rec = folioRecords.get(bindings.get(id) ?? id) ?? folioRecords.get(id)
    if (!rec) return row
    const rawName = rec.fields?.['产品名称'] ?? rec.fields?.['产品全名']
    const liveName = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null
    return {
      ...row,
      ...(liveName ? { product_name: liveName } : {}),
      folio_record_id: rec.id,
      folio_availability: rec.availability,
    }
  })
}

export async function enrichWarehousesWithCoreFolio<T extends Record<string, unknown>>(
  pool: Queryable,
  rows: T[],
): Promise<T[]> {
  if (!rows.length || !(await hasCoreFolioRecordsTable(pool))) return rows
  const ids = rows.map((r) => String(r.id))
  const bindings = await resolveBoundFolioIds(pool, 'warehouses', ids)
  const folioRecords = await loadFolioRecordsByIds(pool, [...ids, ...bindings.values()])
  return rows.map((row) => {
    const id = String(row.id)
    const rec = folioRecords.get(bindings.get(id) ?? id) ?? folioRecords.get(id)
    if (!rec) return row
    const liveName = typeof rec.fields?.['仓库名称'] === 'string' && rec.fields['仓库名称'].trim()
      ? rec.fields['仓库名称'].trim()
      : null
    const liveRegion = typeof rec.fields?.['所在地区'] === 'string' && rec.fields['所在地区'].trim()
      ? rec.fields['所在地区'].trim()
      : null
    return {
      ...row,
      ...(liveName ? { warehouse_name: liveName } : {}),
      ...(liveRegion ? { region: liveRegion } : {}),
      folio_record_id: rec.id,
      folio_availability: rec.availability,
    }
  })
}

async function findCustomerGroupIds(
  pool: Queryable,
  groupIds: readonly string[],
): Promise<Set<string>> {
  const customerGroupIds = new Set<string>()
  const uniqueIds = [...new Set(groupIds.map((id) => id.trim()).filter(Boolean))]
  if (!uniqueIds.length || !(await hasCoreFolioRecordsTable(pool))) return customerGroupIds
  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const result = await pool.query<{ id: string; fields: Record<string, unknown> }>(
    `select id, fields from folio.records where kind = 'groups' and id in (${placeholders})`,
    uniqueIds,
  )
  for (const row of result.rows) {
    const roles = Array.isArray(row.fields?.['往来角色']) ? row.fields['往来角色'] : []
    if (roles.includes('客户')) {
      customerGroupIds.add(row.id)
    }
  }
  return customerGroupIds
}

async function recordFolioSourceBinding(
  pool: Queryable,
  sourceTable: 'customers' | 'products' | 'warehouses',
  sourceId: string,
  folioRecordId: string,
  userId?: string,
): Promise<void> {
  try {
    await pool.query(
      `insert into folio_source_bindings
        (id, source_table, source_id, folio_record_id, field_bindings, record_versions, created_by_auth_user_id, status)
       values ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb, $5, 'active')
       on conflict do nothing`,
      [`fsb-${sourceTable}-${sourceId}`, sourceTable, sourceId, folioRecordId, userId ?? null],
    )
  } catch {
    // Table may not exist in minimal unit-test fixtures
  }
}

export async function listCoreFolioCatalog(pool: Queryable): Promise<{
  customers: CoreFolioCatalogItem[]
  products: CoreFolioCatalogItem[]
  warehouses: CoreFolioCatalogItem[]
}> {
  if (!(await hasCoreFolioRecordsTable(pool))) {
    return { customers: [], products: [], warehouses: [] }
  }
  const result = await pool.query<{
    id: string
    kind: 'groups' | 'products' | 'locations'
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where kind in ('groups', 'products', 'locations')
       and availability = 'available'
     order by code asc nulls last, id asc`,
  )
  const customerGroupIds = new Set<string>()
  for (const row of result.rows) {
    if (row.kind !== 'groups') continue
    const roles = Array.isArray(row.fields?.['往来角色']) ? row.fields['往来角色'] : []
    if (roles.includes('客户')) customerGroupIds.add(row.id)
  }
  const customers: CoreFolioCatalogItem[] = []
  const products: CoreFolioCatalogItem[] = []
  const warehouses: CoreFolioCatalogItem[] = []
  for (const row of result.rows) {
    const fields = row.fields ?? {}
    if (String(fields['资料状态'] ?? '正常') !== '正常') continue
    if (row.kind === 'groups') {
      const roles = Array.isArray(fields['往来角色']) ? fields['往来角色'] : []
      if (!roles.includes('客户')) continue
      customers.push({
        id: row.id,
        kind: 'groups',
        code: row.code,
        name: String(fields['集团名称'] ?? row.code ?? row.id),
        availability: row.availability,
        fields,
      })
    } else if (row.kind === 'products') {
      products.push({
        id: row.id,
        kind: 'products',
        code: row.code,
        name: String(fields['产品名称'] ?? fields['产品全名'] ?? row.code ?? row.id),
        availability: row.availability,
        fields,
      })
    } else if (row.kind === 'locations') {
      const linkedGroups = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String) : []
      if (linkedGroups.some((gid) => customerGroupIds.has(gid))) continue
      warehouses.push({
        id: row.id,
        kind: 'locations',
        code: row.code,
        name: String(fields['仓库名称'] ?? row.code ?? row.id),
        availability: row.availability,
        fields,
      })
    }
  }
  return { customers, products, warehouses }
}

export async function adoptCoreFolioRecord(
  pool: Queryable,
  userId: string | undefined,
  resource: 'customers' | 'products' | 'warehouses',
  folioRecordId: string,
  configuration: Record<string, unknown> = {},
) {
  if (!(await hasCoreFolioRecordsTable(pool))) {
    throw new HttpError(503, '核心数据库 Folio 主档表不可用')
  }
  const kind = resource === 'customers' ? 'groups' : resource === 'products' ? 'products' : 'locations'
  const res = await pool.query<{
    id: string
    kind: string
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where id = $1 and kind = $2`,
    [folioRecordId, kind],
  )
  const record = res.rows[0]
  if (!record || record.availability !== 'available') {
    badRequest('Folio 共同资料不存在或已归档')
  }
  const fields = record.fields ?? {}
  if (String(fields['资料状态'] ?? '正常') !== '正常') {
    badRequest('Folio 共同资料未处于正常状态，不能接入 Stoka')
  }
  if (resource === 'customers') {
    const roles = Array.isArray(fields['往来角色']) ? fields['往来角色'] : []
    if (!roles.includes('客户')) {
      badRequest('仅带有“客户”角色的往来集团可接入 Stoka')
    }
    const existing = await pool.query<{ id: string }>('select id from customers where id = $1', [record.id])
    const customerName = String(fields['集团名称'] ?? '').trim()
    if (!customerName) badRequest('Folio 集团名称缺失')
    if (existing.rows[0]) {
      await recordFolioSourceBinding(pool, 'customers', record.id, record.id, userId)
      return { id: record.id, customerCode: record.code ?? record.id, customerName }
    }
    const created = await createCustomer(pool, userId, { id: record.id, customerCode: record.code ?? record.id, customerName })
    await recordFolioSourceBinding(pool, 'customers', record.id, record.id, userId)
    return created
  }
  if (resource === 'warehouses') {
    const linkedGroups = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String).filter(Boolean) : []
    if (linkedGroups.length > 0) {
      const customerGroupIds = await findCustomerGroupIds(pool, linkedGroups)
      if (linkedGroups.some((gid) => customerGroupIds.has(gid))) {
        badRequest('客户收货地点不能接入为 Stoka 库存仓库')
      }
    }
    const existing = await pool.query<{ id: string }>('select id from warehouses where id = $1', [record.id])
    const warehouseName = String(fields['仓库名称'] ?? '').trim()
    const region = String(fields['所在地区'] ?? '未分区').trim() || '未分区'
    if (!warehouseName) badRequest('Folio 仓库名称缺失')
    if (existing.rows[0]) {
      await recordFolioSourceBinding(pool, 'warehouses', record.id, record.id, userId)
      return { id: record.id, warehouseCode: record.code ?? record.id, warehouseName, region }
    }
    const portName = typeof configuration.portName === 'string' ? configuration.portName.trim() : ''
    const warehouseType = typeof configuration.warehouseType === 'string' ? configuration.warehouseType.trim() : ''
    if (!portName) badRequest('接入库存仓库前请填写港口')
    if (!warehouseType) badRequest('接入库存仓库前请填写仓库类型')
    const created = await createWarehouse(pool, userId, {
      id: record.id,
      warehouseCode: record.code ?? record.id,
      warehouseName,
      region,
      portName,
      warehouseType,
      status: 'active',
    })
    await recordFolioSourceBinding(pool, 'warehouses', record.id, record.id, userId)
    return created
  }
  const existing = await pool.query<{ id: string }>('select id from products where id = $1', [record.id])
  const productName = String(fields['产品名称'] ?? fields['产品全名'] ?? '').trim()
  if (!productName) badRequest('Folio 产品名称缺失')
  const packaging = folioProductPackaging(fields)
  if (existing.rows[0]) {
    await recordFolioSourceBinding(pool, 'products', record.id, record.id, userId)
    return { id: record.id, productCode: record.code ?? record.id, productName }
  }
  const created = await createProduct(pool, userId, {
    id: record.id,
    productCode: record.code ?? record.id,
    productName,
    productFamily: String(configuration.productFamily ?? ''),
    specificationNotes: String(configuration.specificationNotes ?? ''),
    ...packaging.configuration,
    status: 'active',
  })
  await recordFolioSourceBinding(pool, 'products', record.id, record.id, userId)
  return created
}
