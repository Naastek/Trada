import {
  folioGroupName,
  folioLinkedGroupIds,
  folioLocationName,
  folioLocationRegion,
  folioProductName,
  folioProductShortOrFullName,
  isFolioCustomerGroup,
  isFolioRecordActive,
} from '@trada/core-db/folio-read'
import type { Queryable } from '../../shared/types.js'
import { badRequest, HttpError } from '../../shared/errors.js'
import { folioProductPackaging, resolveFolioProductSpecOverlay } from './folioProduct.js'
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

export async function resolveBoundFolioIds(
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
    const liveName = folioGroupName(rec.fields ?? {}) || null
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
    const fields = rec.fields ?? {}
    const liveName = folioProductShortOrFullName(fields) || null
    const specOverlay = resolveFolioProductSpecOverlay(fields)
    const isPending = row.storage_state === 'pending'
    const liveSpecFields: Record<string, unknown> = {}
    if (specOverlay.specification && ('specification' in row || Object.keys(row).length > 0)) {
      if ('specification' in row) liveSpecFields.specification = specOverlay.specification
    }
    if (specOverlay.package_unit && 'package_unit' in row) {
      liveSpecFields.package_unit = specOverlay.package_unit
    }
    if (specOverlay.package_quantity && 'package_quantity' in row) {
      liveSpecFields.package_quantity = specOverlay.package_quantity
    }
    if (specOverlay.measure_unit && 'measure_unit' in row) {
      liveSpecFields.measure_unit = specOverlay.measure_unit
    }
    if (!isPending && specOverlay.box_weight_kg && 'box_weight_kg' in row) {
      liveSpecFields.box_weight_kg = specOverlay.box_weight_kg
    }
    if (!isPending && specOverlay.box_conversion_rate && 'box_conversion_rate' in row) {
      liveSpecFields.box_conversion_rate = specOverlay.box_conversion_rate
    }
    return {
      ...row,
      ...(liveName && 'product_name' in row ? { product_name: liveName } : liveName ? { product_name: liveName } : {}),
      ...liveSpecFields,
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
    const liveName = folioLocationName(rec.fields ?? {}) || null
    const liveRegion = folioLocationRegion(rec.fields ?? {}) || null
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
    if (isFolioCustomerGroup({ kind: 'groups', fields: row.fields ?? {} })) {
      customerGroupIds.add(row.id)
    }
  }
  return customerGroupIds
}

export async function deleteFolioSourceBinding(
  pool: Queryable,
  sourceTable: 'customers' | 'products' | 'warehouses',
  sourceId: string,
): Promise<void> {
  try {
    await pool.query(
      `delete from folio_source_bindings where source_table = $1 and source_id = $2`,
      [sourceTable, sourceId],
    )
  } catch {
    // Table may not exist in minimal unit-test fixtures
  }
}

async function recordFolioSourceBinding(
  pool: Queryable,
  sourceTable: 'customers' | 'products' | 'warehouses',
  sourceId: string,
  folioRecordId: string,
  userId?: string,
): Promise<void> {
  try {
    const localExistsSql = sourceTable === 'customers'
      ? 'exists (select 1 from customers t where t.id = folio_source_bindings.source_id)'
      : sourceTable === 'warehouses'
        ? 'exists (select 1 from warehouses t where t.id = folio_source_bindings.source_id)'
        : `(exists (select 1 from products t where t.id = folio_source_bindings.source_id)
            or exists (select 1 from pending_product_specifications p where p.id = folio_source_bindings.source_id and p.lifecycle = 'pending'))`
    await pool.query(
      `delete from folio_source_bindings
       where source_table = $1
         and folio_record_id = $2
         and source_id <> $3
         and not ${localExistsSql}`,
      [sourceTable, folioRecordId, sourceId],
    )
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

export interface StokaFolioBindingReconcileResult {
  skipped: boolean
  removedDangling: {
    customers: number
    products: number
    warehouses: number
  }
  createdBindings: {
    customers: number
    products: number
    warehouses: number
  }
}

function findUniqueCandidateByName<T extends { id: string }>(
  targetName: string,
  candidates: readonly T[],
  getName: (item: T) => string,
  usedFolioIds: ReadonlySet<string>,
): T | null {
  const normalizedTarget = targetName.trim()
  if (!normalizedTarget) return null
  let matched: T | null = null
  for (const candidate of candidates) {
    if (usedFolioIds.has(candidate.id)) continue
    if (getName(candidate).trim() !== normalizedTarget) continue
    if (matched) return null // Ambiguous: more than one Folio record shares this name
    matched = candidate
  }
  return matched
}

/**
 * Idempotently heals stoka.folio_source_bindings against folio.records:
 * 1. Removes dangling bindings whose local Stoka row or Folio record no longer exists.
 * 2. Backfills missing bindings for already-existing Stoka customers, warehouses, and products
 *    using exact ID or unambiguous 1-to-1 name match, while strictly respecting Stoka's
 *    explicit-adoption boundary (never creates new local rows and never binds customer locations
 *    as Stoka warehouses).
 */
export async function reconcileStokaFolioBindings(
  pool: Queryable,
): Promise<StokaFolioBindingReconcileResult> {
  const empty: StokaFolioBindingReconcileResult = {
    skipped: false,
    removedDangling: { customers: 0, products: 0, warehouses: 0 },
    createdBindings: { customers: 0, products: 0, warehouses: 0 },
  }
  if (!(await hasCoreFolioRecordsTable(pool))) {
    return { ...empty, skipped: true }
  }

  // 1. Clean dangling bindings (missing local row or missing folio.records row)
  const [delCustomers, delProducts, delWarehouses] = await Promise.all([
    pool.query(
      `delete from folio_source_bindings b
       where b.source_table = 'customers'
         and (
           not exists (select 1 from customers c where c.id = b.source_id)
           or not exists (select 1 from folio.records fr where fr.id = b.folio_record_id and fr.kind = 'groups')
         )`,
    ),
    pool.query(
      `delete from folio_source_bindings b
       where b.source_table = 'products'
         and (
           (
             not exists (select 1 from products p where p.id = b.source_id)
             and not exists (select 1 from pending_product_specifications ps where ps.id = b.source_id and ps.lifecycle = 'pending')
           )
           or not exists (select 1 from folio.records fr where fr.id = b.folio_record_id and fr.kind = 'products')
         )`,
    ),
    pool.query(
      `delete from folio_source_bindings b
       where b.source_table = 'warehouses'
         and (
           not exists (select 1 from warehouses w where w.id = b.source_id)
           or not exists (select 1 from folio.records fr where fr.id = b.folio_record_id and fr.kind = 'locations')
         )`,
    ),
  ])
  empty.removedDangling.customers = delCustomers.rowCount ?? 0
  empty.removedDangling.products = delProducts.rowCount ?? 0
  empty.removedDangling.warehouses = delWarehouses.rowCount ?? 0

  // 2. Load current valid bindings, local master data, and Folio records
  const [existingBindingsRes, localCustomersRes, localProductsRes, localWarehousesRes, folioRes] = await Promise.all([
    pool.query<{ source_table: string; source_id: string; folio_record_id: string }>(
      `select source_table, source_id, folio_record_id
       from folio_source_bindings
       where source_table in ('customers', 'products', 'warehouses')`,
    ),
    pool.query<{ id: string; customer_name: string }>(
      `select id, customer_name from customers order by id`,
    ),
    pool.query<{ id: string; product_name: string }>(
      `select id, product_name from products order by id`,
    ),
    pool.query<{ id: string; warehouse_name: string; warehouse_type: string }>(
      `select id, warehouse_name, warehouse_type from warehouses order by id`,
    ),
    pool.query<{ id: string; kind: 'groups' | 'products' | 'locations'; availability: string; fields: Record<string, unknown> }>(
      `select id, kind, availability, fields
       from folio.records
       where kind in ('groups', 'products', 'locations')
       order by code asc nulls last, id asc`,
    ),
  ])

  const boundSourceByTable = {
    customers: new Set<string>(),
    products: new Set<string>(),
    warehouses: new Set<string>(),
  }
  const boundFolioByTable = {
    customers: new Set<string>(),
    products: new Set<string>(),
    warehouses: new Set<string>(),
  }
  for (const row of existingBindingsRes.rows) {
    if (row.source_table === 'customers' || row.source_table === 'products' || row.source_table === 'warehouses') {
      boundSourceByTable[row.source_table].add(row.source_id)
      boundFolioByTable[row.source_table].add(row.folio_record_id)
    }
  }

  type FolioRec = { id: string; kind: 'groups' | 'products' | 'locations'; availability: string; fields: Record<string, unknown> }
  const customerGroupIds = new Set<string>()
  const xsyGroupIds = new Set<string>()
  const folioCustomerGroups: FolioRec[] = []
  const folioProducts: FolioRec[] = []
  const folioLocations: FolioRec[] = []

  for (const row of folioRes.rows) {
    const fields = row.fields ?? {}
    if (row.kind === 'groups') {
      if (isFolioCustomerGroup({ kind: 'groups', fields })) {
        customerGroupIds.add(row.id)
        folioCustomerGroups.push(row)
      } else if (isFolioXsyGroup({ kind: 'groups', fields })) {
        xsyGroupIds.add(row.id)
      }
    } else if (row.kind === 'products') {
      folioProducts.push(row)
    } else if (row.kind === 'locations') {
      folioLocations.push(row)
    }
  }

  const nonCustomerLocations = folioLocations.filter((loc) => {
    const linked = folioLinkedGroupIds(loc.fields ?? {})
    return !linked.some((gid) => customerGroupIds.has(gid))
  })
  const xsyLocations = nonCustomerLocations.filter((loc) => {
    const linked = folioLinkedGroupIds(loc.fields ?? {})
    return linked.some((gid) => xsyGroupIds.has(gid))
  })

  // 3. Reconcile unbound customers (only customer groups)
  const unboundCustomers = localCustomersRes.rows.filter((c) => !boundSourceByTable.customers.has(c.id))
  const customerNameCounts = new Map<string, number>()
  for (const c of unboundCustomers) {
    const key = c.customer_name.trim()
    if (key) customerNameCounts.set(key, (customerNameCounts.get(key) ?? 0) + 1)
  }
  const activeCustomerGroups = folioCustomerGroups.filter((r) => isFolioRecordActive({ availability: r.availability, fields: r.fields ?? {} }))
  const folioCustomerById = new Map(folioCustomerGroups.map((r) => [r.id, r]))

  for (const customer of unboundCustomers) {
    let matched: FolioRec | null = null
    const direct = folioCustomerById.get(customer.id)
    if (direct && !boundFolioByTable.customers.has(direct.id)) {
      matched = direct
    } else if (customerNameCounts.get(customer.customer_name.trim()) === 1) {
      matched =
        findUniqueCandidateByName(customer.customer_name, activeCustomerGroups, (r) => folioGroupName(r.fields ?? {}), boundFolioByTable.customers) ??
        findUniqueCandidateByName(customer.customer_name, folioCustomerGroups, (r) => folioGroupName(r.fields ?? {}), boundFolioByTable.customers)
    }
    if (matched) {
      await recordFolioSourceBinding(pool, 'customers', customer.id, matched.id)
      boundSourceByTable.customers.add(customer.id)
      boundFolioByTable.customers.add(matched.id)
      empty.createdBindings.customers += 1
    }
  }

  // 4. Reconcile unbound warehouses (strictly non-customer locations)
  const unboundWarehouses = localWarehousesRes.rows.filter((w) => !boundSourceByTable.warehouses.has(w.id))
  const warehouseNameCounts = new Map<string, number>()
  for (const w of unboundWarehouses) {
    const key = w.warehouse_name.trim()
    if (key) warehouseNameCounts.set(key, (warehouseNameCounts.get(key) ?? 0) + 1)
  }
  const activeXsyLocations = xsyLocations.filter((r) => isFolioRecordActive({ availability: r.availability, fields: r.fields ?? {} }))
  const activeNonCustomerLocations = nonCustomerLocations.filter((r) => isFolioRecordActive({ availability: r.availability, fields: r.fields ?? {} }))
  const folioLocationById = new Map(nonCustomerLocations.map((r) => [r.id, r]))

  for (const warehouse of unboundWarehouses) {
    let matched: FolioRec | null = null
    const direct = folioLocationById.get(warehouse.id)
    if (direct && !boundFolioByTable.warehouses.has(direct.id)) {
      matched = direct
    } else if (warehouseNameCounts.get(warehouse.warehouse_name.trim()) === 1) {
      if (warehouse.warehouse_type === XSY_PORT_WAREHOUSE_TYPE) {
        matched =
          findUniqueCandidateByName(warehouse.warehouse_name, activeXsyLocations, (r) => folioLocationName(r.fields ?? {}), boundFolioByTable.warehouses) ??
          findUniqueCandidateByName(warehouse.warehouse_name, xsyLocations, (r) => folioLocationName(r.fields ?? {}), boundFolioByTable.warehouses) ??
          findUniqueCandidateByName(warehouse.warehouse_name, activeNonCustomerLocations, (r) => folioLocationName(r.fields ?? {}), boundFolioByTable.warehouses)
      } else {
        matched =
          findUniqueCandidateByName(warehouse.warehouse_name, activeNonCustomerLocations, (r) => folioLocationName(r.fields ?? {}), boundFolioByTable.warehouses) ??
          findUniqueCandidateByName(warehouse.warehouse_name, nonCustomerLocations, (r) => folioLocationName(r.fields ?? {}), boundFolioByTable.warehouses)
      }
    }
    if (matched) {
      await recordFolioSourceBinding(pool, 'warehouses', warehouse.id, matched.id)
      boundSourceByTable.warehouses.add(warehouse.id)
      boundFolioByTable.warehouses.add(matched.id)
      empty.createdBindings.warehouses += 1
    }
  }

  // 5. Reconcile unbound products
  const unboundProducts = localProductsRes.rows.filter((p) => !boundSourceByTable.products.has(p.id))
  const productNameCounts = new Map<string, number>()
  for (const p of unboundProducts) {
    const key = p.product_name.trim()
    if (key) productNameCounts.set(key, (productNameCounts.get(key) ?? 0) + 1)
  }
  const activeFolioProducts = folioProducts.filter((r) => isFolioRecordActive({ availability: r.availability, fields: r.fields ?? {} }))
  const folioProductById = new Map(folioProducts.map((r) => [r.id, r]))

  for (const product of unboundProducts) {
    let matched: FolioRec | null = null
    const direct = folioProductById.get(product.id)
    if (direct && !boundFolioByTable.products.has(direct.id)) {
      matched = direct
    } else if (productNameCounts.get(product.product_name.trim()) === 1) {
      matched =
        findUniqueCandidateByName(product.product_name, activeFolioProducts, (r) => folioProductShortOrFullName(r.fields ?? {}), boundFolioByTable.products) ??
        findUniqueCandidateByName(product.product_name, activeFolioProducts, (r) => folioProductName(r.fields ?? {}), boundFolioByTable.products) ??
        findUniqueCandidateByName(product.product_name, folioProducts, (r) => folioProductShortOrFullName(r.fields ?? {}), boundFolioByTable.products) ??
        findUniqueCandidateByName(product.product_name, folioProducts, (r) => folioProductName(r.fields ?? {}), boundFolioByTable.products)
    }
    if (matched) {
      await recordFolioSourceBinding(pool, 'products', product.id, matched.id)
      boundSourceByTable.products.add(product.id)
      boundFolioByTable.products.add(matched.id)
      empty.createdBindings.products += 1
    }
  }

  return empty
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
    if (isFolioCustomerGroup({ kind: row.kind, fields: row.fields ?? {} })) customerGroupIds.add(row.id)
  }
  const customers: CoreFolioCatalogItem[] = []
  const products: CoreFolioCatalogItem[] = []
  const warehouses: CoreFolioCatalogItem[] = []
  for (const row of result.rows) {
    const fields = row.fields ?? {}
    if (!isFolioRecordActive({ availability: row.availability, fields })) continue
    if (row.kind === 'groups') {
      if (!isFolioCustomerGroup({ kind: row.kind, fields })) continue
      customers.push({
        id: row.id,
        kind: 'groups',
        code: row.code,
        name: folioGroupName(fields) || row.code || row.id,
        availability: row.availability,
        fields,
      })
    } else if (row.kind === 'products') {
      products.push({
        id: row.id,
        kind: 'products',
        code: row.code,
        name: folioProductShortOrFullName(fields) || row.code || row.id,
        availability: row.availability,
        fields,
      })
    } else if (row.kind === 'locations') {
      const linkedGroups = folioLinkedGroupIds(fields)
      if (linkedGroups.some((gid) => customerGroupIds.has(gid))) continue
      warehouses.push({
        id: row.id,
        kind: 'locations',
        code: row.code,
        name: folioLocationName(fields) || row.code || row.id,
        availability: row.availability,
        fields,
      })
    }
  }
  return { customers, products, warehouses }
}

export const XSY_PORT_WAREHOUSE_TYPE = '星双耀港口大仓'
export const ALL_WAREHOUSE_GROUPS_SCOPE = '__all__'
export const XSY_WAREHOUSE_GROUP_FALLBACK = '__xsy__'

export interface MatrixWarehouseGroup {
  id: string
  name: string
}

export interface XsyFolioWarehouseCandidate {
  warehouseId: string | null
  folioRecordId: string | null
  code: string
  name: string
  portName: string
  region: string
  adopted: boolean
}

export interface MatrixFolioWarehouseCandidate extends XsyFolioWarehouseCandidate {
  groupId: string | null
  groupName: string
  isXsy: boolean
}

export function isFolioXsyGroup(record: { kind: string; fields: Record<string, unknown> }): boolean {
  if (record.kind !== 'groups') return false
  if (isFolioCustomerGroup(record)) return false
  return folioGroupName(record.fields).includes('星双耀')
}

function defaultPortNameFromWarehouseName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ''
  return trimmed.endsWith('仓') && trimmed.length > 1 ? trimmed.slice(0, -1) : trimmed
}

export async function isWarehouseCustomerLocation(
  pool: Queryable,
  warehouseId: string,
): Promise<boolean> {
  if (!(await hasCoreFolioRecordsTable(pool))) return false
  const bindings = await resolveBoundFolioIds(pool, 'warehouses', [warehouseId])
  const folioId = bindings.get(warehouseId) ?? warehouseId
  const locRes = await pool.query<{ fields: Record<string, unknown> }>(
    `select fields from folio.records where id = $1 and kind = 'locations' limit 1`,
    [folioId],
  )
  const record = locRes.rows[0]
  if (!record) return false
  const linkedGroups = folioLinkedGroupIds(record.fields ?? {})
  if (linkedGroups.length === 0) return false
  const customerGroupIds = await findCustomerGroupIds(pool, linkedGroups)
  return linkedGroups.some((gid) => customerGroupIds.has(gid))
}

export async function listMatrixFolioWarehouses(pool: Queryable): Promise<{
  warehouses: MatrixFolioWarehouseCandidate[]
  groups: MatrixWarehouseGroup[]
  xsyGroupId: string | null
}> {
  const stokaResult = await pool.query<{
    id: string
    warehouse_code: string
    warehouse_name: string
    port_name: string
    region: string
    warehouse_type: string
    status: string
  }>(
    `select id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status
     from warehouses
     where status = 'active'
     order by warehouse_code, id`,
  )

  if (!(await hasCoreFolioRecordsTable(pool))) {
    const hasXsy = stokaResult.rows.some((row) => row.warehouse_type === XSY_PORT_WAREHOUSE_TYPE)
    const warehouses: MatrixFolioWarehouseCandidate[] = stokaResult.rows.map((row) => {
      const isXsy = row.warehouse_type === XSY_PORT_WAREHOUSE_TYPE
      return {
        warehouseId: row.id,
        folioRecordId: null,
        code: row.warehouse_code,
        name: row.warehouse_name,
        portName: row.port_name,
        region: row.region,
        adopted: true,
        groupId: isXsy ? XSY_WAREHOUSE_GROUP_FALLBACK : null,
        groupName: isXsy ? '星双耀集团' : (row.warehouse_type || '未分组仓库'),
        isXsy,
      }
    })
    return {
      warehouses,
      groups: hasXsy ? [{ id: XSY_WAREHOUSE_GROUP_FALLBACK, name: '星双耀集团' }] : [],
      xsyGroupId: hasXsy ? XSY_WAREHOUSE_GROUP_FALLBACK : null,
    }
  }

  const bindings = await resolveBoundFolioIds(pool, 'warehouses', stokaResult.rows.map((row) => row.id))
  const stokaByFolioId = new Map<string, (typeof stokaResult.rows)[number]>()
  const stokaById = new Map<string, (typeof stokaResult.rows)[number]>()
  const stokaByName = new Map<string, (typeof stokaResult.rows)[number]>()
  for (const row of stokaResult.rows) {
    stokaById.set(row.id, row)
    const boundFolioId = bindings.get(row.id)
    if (boundFolioId) stokaByFolioId.set(boundFolioId, row)
    if (!stokaByName.has(row.warehouse_name.trim())) {
      stokaByName.set(row.warehouse_name.trim(), row)
    }
  }

  const folioResult = await pool.query<{
    id: string
    kind: 'groups' | 'locations'
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where kind in ('groups', 'locations')
       and availability = 'available'
     order by code asc nulls last, id asc`,
  )

  const customerGroupIds = new Set<string>()
  const nonCustomerGroupNames = new Map<string, string>()
  let xsyGroupId: string | null = null
  for (const row of folioResult.rows) {
    if (row.kind !== 'groups') continue
    const fields = row.fields ?? {}
    if (!isFolioRecordActive({ availability: row.availability, fields })) continue
    if (isFolioCustomerGroup({ kind: 'groups', fields })) {
      customerGroupIds.add(row.id)
    } else {
      const name = folioGroupName(fields) || row.code || row.id
      nonCustomerGroupNames.set(row.id, name)
      if (!xsyGroupId && isFolioXsyGroup({ kind: 'groups', fields })) {
        xsyGroupId = row.id
      }
    }
  }

  const candidates: MatrixFolioWarehouseCandidate[] = []
  const matchedStokaIds = new Set<string>()
  const customerFolioLocationIds = new Set<string>()

  for (const row of folioResult.rows) {
    if (row.kind !== 'locations') continue
    const fields = row.fields ?? {}
    if (!isFolioRecordActive({ availability: row.availability, fields })) continue
    const linkedGroups = folioLinkedGroupIds(fields)
    if (linkedGroups.some((gid) => customerGroupIds.has(gid))) {
      customerFolioLocationIds.add(row.id)
      continue
    }

    const primaryGroupId = linkedGroups.find((gid) => nonCustomerGroupNames.has(gid)) ?? null
    const isXsy = primaryGroupId !== null && primaryGroupId === xsyGroupId
    const groupName = primaryGroupId ? (nonCustomerGroupNames.get(primaryGroupId) ?? '') : '未分组仓库'
    const name = folioLocationName(fields) || row.code || row.id
    const region = folioLocationRegion(fields) || '未分区'
    const matched = stokaByFolioId.get(row.id) ?? stokaById.get(row.id) ?? stokaByName.get(name.trim())
    if (matched) matchedStokaIds.add(matched.id)
    candidates.push({
      warehouseId: matched?.id ?? null,
      folioRecordId: row.id,
      code: matched?.warehouse_code ?? row.code ?? row.id,
      name,
      portName: matched?.port_name || defaultPortNameFromWarehouseName(name),
      region: region || matched?.region || '未分区',
      adopted: Boolean(matched),
      groupId: primaryGroupId,
      groupName,
      isXsy,
    })
  }

  // Include active local Stoka warehouses not archived in Folio and not bound to a customer receiving location
  for (const row of stokaResult.rows) {
    if (matchedStokaIds.has(row.id)) continue
    const boundFolioId = bindings.get(row.id) ?? row.id
    if (customerFolioLocationIds.has(boundFolioId)) continue
    if (await isFolioRecordArchived(pool, row.id, 'warehouses')) continue
    const isXsy = row.warehouse_type === XSY_PORT_WAREHOUSE_TYPE
    candidates.push({
      warehouseId: row.id,
      folioRecordId: bindings.get(row.id) ?? null,
      code: row.warehouse_code,
      name: row.warehouse_name,
      portName: row.port_name,
      region: row.region,
      adopted: true,
      groupId: isXsy ? (xsyGroupId ?? XSY_WAREHOUSE_GROUP_FALLBACK) : null,
      groupName: isXsy ? (xsyGroupId ? (nonCustomerGroupNames.get(xsyGroupId) ?? '星双耀集团') : '星双耀集团') : (row.warehouse_type || '未分组仓库'),
      isXsy,
    })
  }

  const groups: MatrixWarehouseGroup[] = [...nonCustomerGroupNames.entries()].map(([id, name]) => ({ id, name }))
  if (!xsyGroupId && candidates.some((c) => c.isXsy)) {
    xsyGroupId = XSY_WAREHOUSE_GROUP_FALLBACK
    groups.unshift({ id: XSY_WAREHOUSE_GROUP_FALLBACK, name: '星双耀集团' })
  }

  return { warehouses: candidates, groups, xsyGroupId }
}

export async function adoptMatrixFolioWarehouse(
  pool: Queryable,
  userId: string | undefined,
  folioRecordId: string,
): Promise<MatrixFolioWarehouseCandidate> {
  if (!(await hasCoreFolioRecordsTable(pool))) {
    throw new HttpError(503, '核心数据库 Folio 主档表不可用')
  }
  const trimmedId = folioRecordId.trim()
  if (!trimmedId) badRequest('缺少 Folio 仓库 ID')

  const res = await pool.query<{
    id: string
    kind: string
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where id = $1 and kind = 'locations'`,
    [trimmedId],
  )
  const record = res.rows[0]
  if (!record || record.availability !== 'available') {
    badRequest('该 Folio 仓库不存在或已归档')
  }
  const fields = record.fields ?? {}
  if (!isFolioRecordActive({ availability: record.availability, fields })) {
    badRequest('该 Folio 仓库未处于正常状态，不能接入 Stoka')
  }

  const linkedGroups = folioLinkedGroupIds(fields)
  let primaryGroupId: string | null = null
  let groupName = '未分组仓库'
  let isXsy = false
  if (linkedGroups.length > 0) {
    const placeholders = linkedGroups.map((_, index) => `$${index + 1}`).join(', ')
    const groupRes = await pool.query<{ id: string; fields: Record<string, unknown> }>(
      `select id, fields from folio.records where kind = 'groups' and id in (${placeholders})`,
      linkedGroups,
    )
    const isCustomer = groupRes.rows.some((row) => isFolioCustomerGroup({ kind: 'groups', fields: row.fields ?? {} }))
    if (isCustomer) {
      badRequest('客户收货地点不能添加到库存与船期')
    }
    const xsyGroup = groupRes.rows.find((row) => isFolioXsyGroup({ kind: 'groups', fields: row.fields ?? {} }))
    const firstNonCustomer = xsyGroup ?? groupRes.rows[0]
    if (firstNonCustomer) {
      primaryGroupId = firstNonCustomer.id
      groupName = folioGroupName(firstNonCustomer.fields ?? {}) || firstNonCustomer.id
      isXsy = Boolean(xsyGroup)
    }
  }

  const warehouseName = folioLocationName(fields)
  if (!warehouseName) badRequest('Folio 仓库名称缺失')
  const region = folioLocationRegion(fields) || '未分区'

  const boundRes = await pool.query<{ source_id: string }>(
    `select source_id from folio_source_bindings where source_table = 'warehouses' and folio_record_id = $1 limit 1`,
    [record.id],
  ).catch(() => ({ rows: [] as Array<{ source_id: string }> }))
  type ExistingWarehouseRow = {
    id: string
    warehouse_code: string
    warehouse_name: string
    port_name: string
    region: string
    status: string
  }
  const boundSourceId = boundRes.rows[0]?.source_id
  let existing: ExistingWarehouseRow | undefined
  if (boundSourceId) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where id = $1 limit 1`,
      [boundSourceId],
    )).rows[0]
  }
  if (!existing) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where id = $1 limit 1`,
      [record.id],
    )).rows[0]
  }
  if (!existing) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status
       from warehouses
       where warehouse_name = $1
       limit 1`,
      [warehouseName],
    )).rows[0]
  }
  if (existing) {
    if (existing.status !== 'active') {
      await pool.query("update warehouses set status = 'active', updated_at = now() where id = $1", [existing.id])
    }
    await recordFolioSourceBinding(pool, 'warehouses', existing.id, record.id, userId)
    return {
      warehouseId: existing.id,
      folioRecordId: record.id,
      code: existing.warehouse_code,
      name: warehouseName,
      portName: existing.port_name || defaultPortNameFromWarehouseName(warehouseName),
      region: region || existing.region || '未分区',
      adopted: true,
      groupId: primaryGroupId,
      groupName,
      isXsy,
    }
  }

  const portName = defaultPortNameFromWarehouseName(warehouseName) || warehouseName
  const created = await createWarehouse(pool, userId, {
    id: record.id,
    warehouseCode: record.code ?? record.id,
    warehouseName,
    region,
    portName,
    warehouseType: isXsy ? XSY_PORT_WAREHOUSE_TYPE : (primaryGroupId ? groupName : '普通仓库'),
    status: 'active',
  })
  await recordFolioSourceBinding(pool, 'warehouses', created.id, record.id, userId)
  return {
    warehouseId: created.id,
    folioRecordId: record.id,
    code: created.warehouseCode,
    name: warehouseName,
    portName: created.portName,
    region: created.region,
    adopted: true,
    groupId: primaryGroupId,
    groupName,
    isXsy,
  }
}

export async function listXsyFolioWarehouses(pool: Queryable): Promise<XsyFolioWarehouseCandidate[]> {
  const stokaResult = await pool.query<{
    id: string
    warehouse_code: string
    warehouse_name: string
    port_name: string
    region: string
    warehouse_type: string
    status: string
  }>(
    `select id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status
     from warehouses
     where status = 'active'
     order by warehouse_code, id`,
  )
  const activeStokaXsy = stokaResult.rows.filter((row) => row.warehouse_type === XSY_PORT_WAREHOUSE_TYPE)

  if (!(await hasCoreFolioRecordsTable(pool))) {
    return activeStokaXsy.map((row) => ({
      warehouseId: row.id,
      folioRecordId: null,
      code: row.warehouse_code,
      name: row.warehouse_name,
      portName: row.port_name,
      region: row.region,
      adopted: true,
    }))
  }

  const bindings = await resolveBoundFolioIds(pool, 'warehouses', stokaResult.rows.map((row) => row.id))
  const stokaByFolioId = new Map<string, (typeof stokaResult.rows)[number]>()
  const stokaById = new Map<string, (typeof stokaResult.rows)[number]>()
  const stokaXsyByName = new Map<string, (typeof stokaResult.rows)[number]>()
  for (const row of stokaResult.rows) {
    stokaById.set(row.id, row)
    const boundFolioId = bindings.get(row.id)
    if (boundFolioId) stokaByFolioId.set(boundFolioId, row)
    if (row.warehouse_type === XSY_PORT_WAREHOUSE_TYPE) {
      stokaXsyByName.set(row.warehouse_name.trim(), row)
    }
  }

  const folioResult = await pool.query<{
    id: string
    kind: 'groups' | 'locations'
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where kind in ('groups', 'locations')
       and availability = 'available'
     order by code asc nulls last, id asc`,
  )

  const xsyGroupIds = new Set<string>()
  const customerGroupIds = new Set<string>()
  for (const row of folioResult.rows) {
    if (row.kind !== 'groups') continue
    const fields = row.fields ?? {}
    if (isFolioCustomerGroup({ kind: 'groups', fields })) customerGroupIds.add(row.id)
    else if (isFolioXsyGroup({ kind: 'groups', fields })) xsyGroupIds.add(row.id)
  }

  const candidates: XsyFolioWarehouseCandidate[] = []
  const matchedStokaIds = new Set<string>()

  for (const row of folioResult.rows) {
    if (row.kind !== 'locations') continue
    const fields = row.fields ?? {}
    if (!isFolioRecordActive({ availability: row.availability, fields })) continue
    const linkedGroups = folioLinkedGroupIds(fields)
    if (linkedGroups.some((gid) => customerGroupIds.has(gid))) continue
    if (!linkedGroups.some((gid) => xsyGroupIds.has(gid))) continue

    const name = folioLocationName(fields) || row.code || row.id
    const region = folioLocationRegion(fields) || '未分区'
    const matched = stokaByFolioId.get(row.id) ?? stokaById.get(row.id) ?? stokaXsyByName.get(name.trim())
    if (matched) matchedStokaIds.add(matched.id)
    candidates.push({
      warehouseId: matched?.id ?? null,
      folioRecordId: row.id,
      code: matched?.warehouse_code ?? row.code ?? row.id,
      name,
      portName: matched?.port_name || defaultPortNameFromWarehouseName(name),
      region: region || matched?.region || '未分区',
      adopted: Boolean(matched),
    })
  }

  // Also include any active local 星双耀港口大仓 not yet archived in Folio (e.g. legacy seeded warehouses)
  for (const row of activeStokaXsy) {
    if (matchedStokaIds.has(row.id)) continue
    if (await isFolioRecordArchived(pool, row.id, 'warehouses')) continue
    candidates.push({
      warehouseId: row.id,
      folioRecordId: bindings.get(row.id) ?? null,
      code: row.warehouse_code,
      name: row.warehouse_name,
      portName: row.port_name,
      region: row.region,
      adopted: true,
    })
  }

  return candidates
}

export async function adoptXsyFolioWarehouse(
  pool: Queryable,
  userId: string | undefined,
  folioRecordId: string,
): Promise<XsyFolioWarehouseCandidate> {
  if (!(await hasCoreFolioRecordsTable(pool))) {
    throw new HttpError(503, '核心数据库 Folio 主档表不可用')
  }
  const trimmedId = folioRecordId.trim()
  if (!trimmedId) badRequest('缺少 Folio 仓库 ID')

  const res = await pool.query<{
    id: string
    kind: string
    code: string | null
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, availability, fields
     from folio.records
     where id = $1 and kind = 'locations'`,
    [trimmedId],
  )
  const record = res.rows[0]
  if (!record || record.availability !== 'available') {
    badRequest('该 Folio 仓库不存在或已归档')
  }
  const fields = record.fields ?? {}
  if (!isFolioRecordActive({ availability: record.availability, fields })) {
    badRequest('该 Folio 仓库未处于正常状态，不能接入 Stoka')
  }
  const linkedGroups = folioLinkedGroupIds(fields)
  if (linkedGroups.length === 0) {
    badRequest('仅星双耀港口大仓可添加到库存与船期')
  }
  const placeholders = linkedGroups.map((_, index) => `$${index + 1}`).join(', ')
  const groupRes = await pool.query<{ id: string; fields: Record<string, unknown> }>(
    `select id, fields from folio.records where kind = 'groups' and id in (${placeholders})`,
    linkedGroups,
  )
  const isCustomer = groupRes.rows.some((row) => isFolioCustomerGroup({ kind: 'groups', fields: row.fields ?? {} }))
  const isXsy = groupRes.rows.some((row) => isFolioXsyGroup({ kind: 'groups', fields: row.fields ?? {} }))
  if (isCustomer || !isXsy) {
    badRequest('仅星双耀港口大仓可添加到库存与船期，客户收货地点不可混入')
  }

  const warehouseName = folioLocationName(fields)
  if (!warehouseName) badRequest('Folio 仓库名称缺失')
  const region = folioLocationRegion(fields) || '未分区'

  // Check if already bound or matched by id or exact 星双耀港口大仓 name
  const boundRes = await pool.query<{ source_id: string }>(
    `select source_id from folio_source_bindings where source_table = 'warehouses' and folio_record_id = $1 limit 1`,
    [record.id],
  ).catch(() => ({ rows: [] as Array<{ source_id: string }> }))
  type ExistingWarehouseRow = {
    id: string
    warehouse_code: string
    warehouse_name: string
    port_name: string
    region: string
    status: string
  }
  const boundSourceId = boundRes.rows[0]?.source_id
  let existing: ExistingWarehouseRow | undefined
  if (boundSourceId) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where id = $1 limit 1`,
      [boundSourceId],
    )).rows[0]
  }
  if (!existing) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status from warehouses where id = $1 limit 1`,
      [record.id],
    )).rows[0]
  }
  if (!existing) {
    existing = (await pool.query<ExistingWarehouseRow>(
      `select id, warehouse_code, warehouse_name, port_name, region, status
       from warehouses
       where warehouse_name = $1 and warehouse_type = $2
       limit 1`,
      [warehouseName, XSY_PORT_WAREHOUSE_TYPE],
    )).rows[0]
  }
  if (existing) {
    if (existing.status !== 'active') {
      await pool.query("update warehouses set status = 'active', updated_at = now() where id = $1", [existing.id])
    }
    await recordFolioSourceBinding(pool, 'warehouses', existing.id, record.id, userId)
    return {
      warehouseId: existing.id,
      folioRecordId: record.id,
      code: existing.warehouse_code,
      name: warehouseName,
      portName: existing.port_name || defaultPortNameFromWarehouseName(warehouseName),
      region: region || existing.region || '未分区',
      adopted: true,
    }
  }

  const portName = defaultPortNameFromWarehouseName(warehouseName) || warehouseName
  const created = await createWarehouse(pool, userId, {
    id: record.id,
    warehouseCode: record.code ?? record.id,
    warehouseName,
    region,
    portName,
    warehouseType: XSY_PORT_WAREHOUSE_TYPE,
    status: 'active',
  })
  await recordFolioSourceBinding(pool, 'warehouses', created.id, record.id, userId)
  return {
    warehouseId: created.id,
    folioRecordId: record.id,
    code: created.warehouseCode,
    name: warehouseName,
    portName: created.portName,
    region: created.region,
    adopted: true,
  }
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
  if (!isFolioRecordActive({ availability: record.availability, fields })) {
    badRequest('Folio 共同资料未处于正常状态，不能接入 Stoka')
  }
  if (resource === 'customers') {
    if (!isFolioCustomerGroup({ kind: record.kind, fields })) {
      badRequest('仅带有“客户”角色的往来集团可接入 Stoka')
    }
    const customerName = folioGroupName(fields)
    if (!customerName) badRequest('Folio 集团名称缺失')
    const bound = await pool.query<{ source_id: string }>(
      `select source_id from folio_source_bindings where source_table = 'customers' and folio_record_id = $1 limit 1`,
      [record.id],
    ).catch(() => ({ rows: [] as Array<{ source_id: string }> }))
    const boundId = bound.rows[0]?.source_id
    const existing = boundId
      ? await pool.query<{ id: string; customer_code: string }>('select id, customer_code from customers where id = $1', [boundId])
      : await pool.query<{ id: string; customer_code: string }>('select id, customer_code from customers where id = $1', [record.id])
    const existingRow = existing.rows[0] ?? (boundId
      ? (await pool.query<{ id: string; customer_code: string }>('select id, customer_code from customers where id = $1', [record.id])).rows[0]
      : undefined)
    if (existingRow) {
      await recordFolioSourceBinding(pool, 'customers', existingRow.id, record.id, userId)
      return { id: existingRow.id, customerCode: existingRow.customer_code ?? record.code ?? record.id, customerName }
    }
    const created = await createCustomer(pool, userId, { id: record.id, customerCode: record.code ?? record.id, customerName })
    await recordFolioSourceBinding(pool, 'customers', record.id, record.id, userId)
    return created
  }
  if (resource === 'warehouses') {
    const linkedGroups = folioLinkedGroupIds(fields)
    if (linkedGroups.length > 0) {
      const customerGroupIds = await findCustomerGroupIds(pool, linkedGroups)
      if (linkedGroups.some((gid) => customerGroupIds.has(gid))) {
        badRequest('客户收货地点不能接入为 Stoka 库存仓库')
      }
    }
    const warehouseName = folioLocationName(fields)
    const region = folioLocationRegion(fields) || '未分区'
    if (!warehouseName) badRequest('Folio 仓库名称缺失')
    const bound = await pool.query<{ source_id: string }>(
      `select source_id from folio_source_bindings where source_table = 'warehouses' and folio_record_id = $1 limit 1`,
      [record.id],
    ).catch(() => ({ rows: [] as Array<{ source_id: string }> }))
    const boundId = bound.rows[0]?.source_id
    const existing = boundId
      ? await pool.query<{ id: string; warehouse_code: string }>('select id, warehouse_code from warehouses where id = $1', [boundId])
      : await pool.query<{ id: string; warehouse_code: string }>('select id, warehouse_code from warehouses where id = $1', [record.id])
    const existingRow = existing.rows[0] ?? (boundId
      ? (await pool.query<{ id: string; warehouse_code: string }>('select id, warehouse_code from warehouses where id = $1', [record.id])).rows[0]
      : undefined)
    if (existingRow) {
      await recordFolioSourceBinding(pool, 'warehouses', existingRow.id, record.id, userId)
      return { id: existingRow.id, warehouseCode: existingRow.warehouse_code ?? record.code ?? record.id, warehouseName, region }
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
  const productName = folioProductShortOrFullName(fields)
  if (!productName) badRequest('Folio 产品名称缺失')
  const packaging = folioProductPackaging(fields)
  const bound = await pool.query<{ source_id: string }>(
    `select source_id from folio_source_bindings where source_table = 'products' and folio_record_id = $1 limit 1`,
    [record.id],
  ).catch(() => ({ rows: [] as Array<{ source_id: string }> }))
  const boundId = bound.rows[0]?.source_id
  const existing = boundId
    ? await pool.query<{ id: string; product_code: string }>('select id, product_code from products where id = $1', [boundId])
    : await pool.query<{ id: string; product_code: string }>('select id, product_code from products where id = $1', [record.id])
  const existingRow = existing.rows[0] ?? (boundId
    ? (await pool.query<{ id: string; product_code: string }>('select id, product_code from products where id = $1', [record.id])).rows[0]
    : undefined)
  if (existingRow) {
    await recordFolioSourceBinding(pool, 'products', existingRow.id, record.id, userId)
    return { id: existingRow.id, productCode: existingRow.product_code ?? record.code ?? record.id, productName }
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
