import {
  folioGroupName,
  folioLinkedGroupIds,
  folioLocationName,
  folioLocationRegion,
  folioProductShortOrFullName,
  isFolioCustomerGroup,
  isFolioRecordActive,
} from '@trada/core-db'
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
    const liveName = folioProductShortOrFullName(rec.fields ?? {}) || null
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
    const existing = await pool.query<{ id: string }>('select id from customers where id = $1', [record.id])
    const customerName = folioGroupName(fields)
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
    const linkedGroups = folioLinkedGroupIds(fields)
    if (linkedGroups.length > 0) {
      const customerGroupIds = await findCustomerGroupIds(pool, linkedGroups)
      if (linkedGroups.some((gid) => customerGroupIds.has(gid))) {
        badRequest('客户收货地点不能接入为 Stoka 库存仓库')
      }
    }
    const existing = await pool.query<{ id: string }>('select id from warehouses where id = $1', [record.id])
    const warehouseName = folioLocationName(fields)
    const region = folioLocationRegion(fields) || '未分区'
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
  const productName = folioProductShortOrFullName(fields)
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
