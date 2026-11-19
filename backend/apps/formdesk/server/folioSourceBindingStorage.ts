import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import type { FolioManagedMasterDataResource } from '../shared/types.js'
import { HttpError } from './httpError.js'

export const legacyProductBindingSchemaSql = `
  create table if not exists folio_legacy_product_bindings (
    source_id text primary key references products(id),
    legacy_field_records_json text not null check(json_valid(legacy_field_records_json))
  );
`

export const folioSourceBindingSchemaSql = `
  create table if not exists folio_customer_identity_reviews (
    source_id text primary key references customers(id),
    legacy_group_id text not null,
    legacy_field_records_json text not null check(json_valid(legacy_field_records_json)),
    entity_id text not null unique,
    actor_user_id text not null,
    created_at text not null
  );
  create table if not exists folio_source_bindings (
    resource_type text not null,
    source_id text not null,
    folio_record_id text not null,
    creator_user_id text not null default '',
    field_records_json text not null check(json_valid(field_records_json)),
    status text not null check(status in ('pending', 'active')),
    created_at text not null,
    activated_at text,
    updated_at text not null,
    primary key (resource_type, source_id),
    unique (resource_type, folio_record_id)
  );

  create table if not exists folio_source_binding_audit_logs (
    id text primary key,
    resource_type text not null,
    source_id text not null,
    folio_record_id text not null,
    actor_user_id text not null default '',
    action_type text not null check(action_type in ('provisioned', 'activated')),
    field_records_json text not null check(json_valid(field_records_json)),
    created_at text not null
  );

  ${legacyProductBindingSchemaSql}

  create table if not exists folio_source_availability (
    resource_type text not null,
    source_id text not null,
    availability text not null check(availability in ('active', 'archived')),
    field_records_json text not null check(json_valid(field_records_json)),
    updated_at text not null,
    primary key (resource_type, source_id)
  );
`

export interface FolioBindingMetadata {
  automatic?: true
  status: 'pending' | 'active'
  folioRecordId: string
  fieldRecords: Record<string, string>
  bindingOrigin: 'new' | 'existing'
  pendingValues: Record<string, string>
  legacyGroupId?: string
  legacyFieldRecords?: Record<string, string>
  legacyProductFieldRecords?: Record<string, string>
}

interface StoredBindingRow {
  folioRecordId: string
  creatorUserId: string
  bindingOrigin: 'new' | 'existing'
  fieldRecords: string
  pendingValues: string
  status: 'pending' | 'active'
}

function parseStringRecord(value: string, message: string): Record<string, string> {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid object')
    const entries = Object.entries(parsed)
    if (entries.some(([key, item]) => !key.trim() || typeof item !== 'string')) throw new Error('invalid entry')
    return Object.fromEntries(entries)
  } catch {
    throw new HttpError(409, message)
  }
}

function sameStringRecord(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  return leftEntries.length === rightEntries.length && leftEntries.every(
    ([key, value], index) => rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
  )
}

export function ensureFolioSourceBindingStorage(db: DatabaseSync) {
  const bindingColumns = (
    db.prepare('pragma table_info(folio_source_bindings)').all() as Array<{ name: string }>
  ).map((row) => row.name)
  if (!bindingColumns.includes('creator_user_id')) {
    db.exec("alter table folio_source_bindings add column creator_user_id text not null default ''")
  }
  if (!bindingColumns.includes('binding_origin')) {
    db.exec("alter table folio_source_bindings add column binding_origin text not null default 'new' check(binding_origin in ('new', 'existing'))")
  }
  if (!bindingColumns.includes('pending_values_json')) {
    db.exec("alter table folio_source_bindings add column pending_values_json text not null default '{}' check(json_valid(pending_values_json))")
  }

  const auditColumns = (
    db.prepare('pragma table_info(folio_source_binding_audit_logs)').all() as Array<{ name: string }>
  ).map((row) => row.name)
  if (!auditColumns.includes('actor_user_id')) {
    db.exec("alter table folio_source_binding_audit_logs add column actor_user_id text not null default ''")
  }
  if (!auditColumns.includes('pending_values_json')) {
    db.exec("alter table folio_source_binding_audit_logs add column pending_values_json text not null default '{}' check(json_valid(pending_values_json))")
  }
}

export function readFolioBindingMetadata(
  db: DatabaseSync,
  resource: FolioManagedMasterDataResource,
  sourceId: string,
): FolioBindingMetadata | undefined {
  const row = db.prepare(
    `select status, folio_record_id as folioRecordId, binding_origin as bindingOrigin,
            field_records_json as fieldRecords, pending_values_json as pendingValues
     from folio_source_bindings where resource_type = ? and source_id = ?`,
  ).get(resource, sourceId) as StoredBindingRow | undefined
  if (!row) return undefined
  const automatic = row.bindingOrigin === 'new' && Boolean(db.prepare(
    "select 1 from folio_source_binding_audit_logs where resource_type=? and source_id=? and action_type='provisioned' and actor_user_id='folio:service' limit 1",
  ).get(resource, sourceId))
  const review = resource === 'customers' ? db.prepare('select legacy_group_id,legacy_field_records_json from folio_customer_identity_reviews where source_id = ?').get(sourceId) as { legacy_group_id: string; legacy_field_records_json: string } | undefined : undefined
  const legacyProduct = resource === 'products'
    ? db.prepare('select legacy_field_records_json from folio_legacy_product_bindings where source_id=?').get(sourceId) as { legacy_field_records_json: string } | undefined
    : undefined
  return {
    status: row.status,
    folioRecordId: row.folioRecordId,
    bindingOrigin: row.bindingOrigin,
    ...(automatic ? { automatic: true as const } : {}),
    fieldRecords: parseStringRecord(row.fieldRecords, 'Folio 资料绑定不完整，请重新核对'),
    pendingValues: parseStringRecord(row.pendingValues, 'Folio 资料绑定不完整，请重新核对'),
    ...(legacyProduct ? { legacyProductFieldRecords: parseStringRecord(legacyProduct.legacy_field_records_json, '历史产品关联不完整') } : {}),
    ...(review ? { legacyGroupId: review.legacy_group_id, legacyFieldRecords: parseStringRecord(review.legacy_field_records_json, '历史主体关联不完整') } : {}),
  }
}

export const existingFolioColumns = {
  customers: { table: 'customers', fields: { name: 'name', shortName: 'short_name' } },
  serviceCompanies: { table: 'service_companies', fields: { name: 'name', shortName: 'short_name' } },
  upstreamCompanies: { table: 'upstream_companies', fields: { name: 'name', shortName: 'short_name' } },
  products: { table: 'products', fields: { officialName: 'official_name', specification: 'specification' } },
  warehouses: { table: 'warehouses', fields: { warehouseName: 'warehouse_name', receiverName: 'receiver_name', receiverPhone: 'receiver_phone', receiverAddress: 'receiver_address' } },
} as const

export function stageExistingFolioBinding(db: DatabaseSync, input: {
  resource: FolioManagedMasterDataResource; sourceId: string; folioRecordId: string; actorId: string;
  fields: Record<string, string>; expectedSource: Record<string, unknown>; fieldRecords: Record<string, string>; timestamp: string;
  legacyGroupId?: string;
}) {
  db.exec('begin immediate')
  try {
    const config = existingFolioColumns[input.resource]; const columns = config.fields as Record<string, string>
    const prior = readFolioBindingMetadata(db, input.resource, input.sourceId)
    const reviewingGroup = Boolean(input.legacyGroupId && input.resource === 'customers' && prior?.status === 'active' && prior.folioRecordId === input.legacyGroupId && Object.values(prior.fieldRecords).every(id => id === input.legacyGroupId))
    if (input.legacyGroupId && input.resource !== 'customers') throw new HttpError(400, '仅客户支持集团主体核对')
    if (prior?.folioRecordId && prior.folioRecordId !== input.folioRecordId && !reviewingGroup) throw new HttpError(409, '旧资料已关联其他 Folio 档案')
    if (prior?.status === 'active' && !reviewingGroup) { db.exec('commit'); return false }
    const owner = db.prepare('select creator_user_id from folio_source_bindings where resource_type=? and source_id=?').get(input.resource, input.sourceId) as { creator_user_id: string } | undefined
    if (prior && !reviewingGroup && (prior.bindingOrigin !== 'existing' || owner?.creator_user_id !== input.actorId)) throw new HttpError(409, '关联正在由其他操作处理')
    const target = db.prepare('select source_id from folio_source_bindings where resource_type=? and folio_record_id=?').get(input.resource, input.folioRecordId) as { source_id: string } | undefined
    if (target && target.source_id !== input.sourceId) throw new HttpError(409, '所选 Folio 档案已关联其他旧资料')
    const current = db.prepare(`select * from ${config.table} where id=?`).get(input.sourceId) as Record<string, unknown> | undefined
    if (!current) throw new HttpError(404, '旧资料不存在')
    const names = Object.keys(input.fields)
    if (!names.length || names.some(name => !Object.hasOwn(columns, name) || !Object.hasOwn(input.expectedSource, name) || String(input.expectedSource[name] ?? '') !== String(current[columns[name]!] ?? ''))) throw new HttpError(409, '旧资料已变化，请刷新后重新核对')
    const pendingValues = { ...input.fields, __expected: JSON.stringify(Object.fromEntries(names.map(name => [columns[name]!, String(current[columns[name]!] ?? '')]))) }
    if (input.resource === 'customers' && db.prepare('select id from customers where name=? and id<>?').get(input.fields.name!, input.sourceId)) throw new HttpError(409, '采用的主体名称已被其他资料使用，请先核对')
    if (input.legacyGroupId) {
      const review = db.prepare('select legacy_group_id, entity_id from folio_customer_identity_reviews where source_id=?').get(input.sourceId) as { legacy_group_id: string; entity_id: string } | undefined
      if (review && (review.legacy_group_id !== input.legacyGroupId || review.entity_id !== input.folioRecordId)) throw new HttpError(409, '核对正在处理，请继续原来的公司关联')
      db.prepare('insert or ignore into folio_customer_identity_reviews(source_id,legacy_group_id,legacy_field_records_json,entity_id,actor_user_id,created_at) values(?,?,?,?,?,?)').run(input.sourceId, input.legacyGroupId, JSON.stringify(prior?.fieldRecords ?? {}), input.folioRecordId, input.actorId, input.timestamp)
    }
    if (prior) db.prepare("update folio_source_bindings set folio_record_id=?,creator_user_id=?,binding_origin='existing',status='pending',pending_values_json=?,field_records_json=?,updated_at=? where resource_type=? and source_id=?").run(input.folioRecordId, input.actorId, JSON.stringify(pendingValues), JSON.stringify(input.fieldRecords), input.timestamp, input.resource, input.sourceId)
    else db.prepare("insert into folio_source_bindings(resource_type,source_id,folio_record_id,creator_user_id,binding_origin,field_records_json,pending_values_json,status,created_at,updated_at) values(?,?,?,?,'existing',?,?,'pending',?,?)").run(input.resource, input.sourceId, input.folioRecordId, input.actorId, JSON.stringify(input.fieldRecords), JSON.stringify(pendingValues), input.timestamp, input.timestamp)
    db.prepare("insert into folio_source_binding_audit_logs(id,resource_type,source_id,folio_record_id,actor_user_id,action_type,field_records_json,pending_values_json,created_at) values(?,?,?,?,?,'provisioned',?,?,?)").run(`FSBA-${randomUUID()}`, input.resource, input.sourceId, input.folioRecordId, input.actorId, JSON.stringify(input.fieldRecords), JSON.stringify(pendingValues), input.timestamp)
    db.exec('commit'); return true
  } catch (error) { db.exec('rollback'); throw error }
}

interface ActivateFolioSourceBindingInput {
  resource: FolioManagedMasterDataResource
  sourceId: string
  actorUserId: string
  timestamp: string
  duplicateCustomerMessage: string
  expectedValues?: Record<string, string>
}

/** Applies staged existing-customer fields and activates the binding atomically. */
export function activateFolioSourceBinding(db: DatabaseSync, input: ActivateFolioSourceBindingInput): boolean {
  const existing = readFolioBindingMetadata(db, input.resource, input.sourceId)
  if (!existing) throw new HttpError(404, 'Folio 资料绑定不存在')
  if (existing.status === 'active') return false

  db.exec('begin immediate')
  try {
    const binding = db.prepare(
      `select folio_record_id as folioRecordId, creator_user_id as creatorUserId,
              binding_origin as bindingOrigin, field_records_json as fieldRecords,
              pending_values_json as pendingValues, status
       from folio_source_bindings where resource_type = ? and source_id = ?`,
    ).get(input.resource, input.sourceId) as StoredBindingRow | undefined
    if (!binding || binding.status !== 'pending') throw new HttpError(404, 'Folio 资料绑定不存在')

    if (binding.bindingOrigin === 'existing') {
      const pending = parseStringRecord(binding.pendingValues, 'Folio 资料绑定不完整，请重新核对')
      if (input.expectedValues && !sameStringRecord(Object.fromEntries(Object.entries(pending).filter(([key]) => key !== '__expected')), input.expectedValues)) throw new HttpError(409, '关联请求已变化，请刷新后重新核对')
      const config = existingFolioColumns[input.resource]; const columns = config.fields as Record<string, string>
      const current = db.prepare(`select * from ${config.table} where id=?`).get(input.sourceId) as Record<string, unknown> | undefined
      if (!current) throw new HttpError(404, '旧资料不存在')
      if (pending.__expected) {
        const expected = parseStringRecord(pending.__expected, '关联核对信息不完整，请重新核对')
        if (Object.entries(expected).some(([column, value]) => String(current[column] ?? '') !== value)) throw new HttpError(409, '旧资料在关联期间已变化，未覆盖原资料，请重新核对')
      }
      const entries = Object.entries(pending).filter(([name]) => name !== '__expected')
      if (!entries.length || entries.some(([name]) => !Object.hasOwn(columns, name))) throw new HttpError(409, '关联资料字段无效')
      if (input.resource === 'customers' && db.prepare('select id from customers where name=? and id<>?').get(pending.name!, input.sourceId)) throw new HttpError(409, input.duplicateCustomerMessage)
      db.prepare(`update ${config.table} set ${entries.map(([name]) => `${columns[name]}=?`).join(',')} where id=?`).run(...entries.map(([, value]) => value), input.sourceId)
    }

    const activated = db.prepare(
      `update folio_source_bindings
       set status = 'active', pending_values_json = '{}',
           activated_at = coalesce(activated_at, ?), updated_at = ?
       where resource_type = ? and source_id = ? and status = 'pending'`,
    ).run(input.timestamp, input.timestamp, input.resource, input.sourceId)
    if (Number(activated.changes) === 0) throw new HttpError(404, 'Folio 资料绑定不存在')
    if (input.resource === 'customers' && binding.bindingOrigin === 'new' && binding.creatorUserId) {
      db.prepare(
        `insert or ignore into user_customer_permissions(user_id, customer_id) values(?, ?)`,
      ).run(binding.creatorUserId, input.sourceId)
    }
    db.prepare(
      `insert into folio_source_binding_audit_logs(
         id, resource_type, source_id, folio_record_id, actor_user_id,
         action_type, field_records_json, pending_values_json, created_at
       ) values(?, ?, ?, ?, ?, 'activated', ?, ?, ?)`,
    ).run(`FSBA-${randomUUID()}`, input.resource, input.sourceId, binding.folioRecordId, input.actorUserId || binding.creatorUserId, binding.fieldRecords, binding.pendingValues, input.timestamp)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    if (error instanceof Error && error.message.includes('UNIQUE')) {
      throw new HttpError(409, input.duplicateCustomerMessage)
    }
    throw error
  }
  return true
}
