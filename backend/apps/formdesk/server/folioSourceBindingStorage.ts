import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import type { FolioManagedMasterDataResource } from '../shared/types.js'
import { HttpError } from './httpError.js'

export const folioSourceBindingSchemaSql = `
  create table if not exists folio_source_bindings (
    resource_type text not null,
    source_id text not null,
    folio_record_id text not null,
    creator_user_id text not null default '',
    binding_origin text not null default 'new' check(binding_origin in ('new', 'existing')),
    field_records_json text not null check(json_valid(field_records_json)),
    pending_values_json text not null default '{}' check(json_valid(pending_values_json)),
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
    pending_values_json text not null default '{}' check(json_valid(pending_values_json)),
    created_at text not null
  );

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
  status: 'pending' | 'active'
  folioRecordId: string
  fieldRecords: Record<string, string>
  bindingOrigin: 'new' | 'existing'
  pendingValues: Record<string, string>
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
  return {
    status: row.status,
    folioRecordId: row.folioRecordId,
    bindingOrigin: row.bindingOrigin,
    fieldRecords: parseStringRecord(row.fieldRecords, 'Folio 资料绑定不完整，请重新核对'),
    pendingValues: parseStringRecord(row.pendingValues, 'Folio 资料绑定不完整，请重新核对'),
  }
}

interface StageExistingCustomerBindingInput {
  sourceId: string
  folioRecordId: string
  creatorUserId: string
  fieldRecords: Record<string, string>
  pendingValues: { name: string; shortName: string }
  timestamp: string
  duplicateCustomerMessage: string
}

/** Persists the requested association without changing the existing customer row. */
export function stageExistingCustomerBinding(db: DatabaseSync, input: StageExistingCustomerBindingInput): boolean {
  db.exec('begin immediate')
  try {
    const bySource = db.prepare(
      `select folio_record_id as folioRecordId, creator_user_id as creatorUserId,
              binding_origin as bindingOrigin, field_records_json as fieldRecords,
              pending_values_json as pendingValues, status
       from folio_source_bindings
       where resource_type = 'customers' and source_id = ?`,
    ).get(input.sourceId) as StoredBindingRow | undefined
    if (bySource) {
      if (bySource.folioRecordId !== input.folioRecordId) {
        throw new HttpError(409, '该 FormDesk 客户已关联其他 Folio 资料')
      }
      if (bySource.bindingOrigin !== 'existing') {
        throw new HttpError(409, '该客户已由其他 Folio 接入流程占用')
      }
      if (bySource.status === 'pending' && bySource.creatorUserId && input.creatorUserId && bySource.creatorUserId !== input.creatorUserId) {
        throw new HttpError(403, '该客户关联正在由其他用户处理')
      }
      if (!sameStringRecord(parseStringRecord(bySource.fieldRecords, 'Folio 资料绑定不完整，请重新核对'), input.fieldRecords)) {
        throw new HttpError(409, 'Folio 资料已选择不同字段绑定，请刷新后重试')
      }
      if (bySource.status === 'active') {
        db.exec('commit')
        return false
      }

      const duplicate = db.prepare(
        `select id from customers where name = ? and id <> ? limit 1`,
      ).get(input.pendingValues.name, input.sourceId)
      if (duplicate) throw new HttpError(409, input.duplicateCustomerMessage)
      const previousValues = parseStringRecord(bySource.pendingValues, 'Folio 资料绑定不完整，请重新核对')
      if (sameStringRecord(previousValues, input.pendingValues)) {
        db.exec('commit')
        return false
      }
      db.prepare(
        `update folio_source_bindings
         set pending_values_json = ?, updated_at = ?
         where resource_type = 'customers' and source_id = ? and status = 'pending'`,
      ).run(JSON.stringify(input.pendingValues), input.timestamp, input.sourceId)
      db.prepare(
        `insert into folio_source_binding_audit_logs(
           id, resource_type, source_id, folio_record_id, actor_user_id,
           action_type, field_records_json, pending_values_json, created_at
         ) values(?, 'customers', ?, ?, ?, 'provisioned', ?, ?, ?)`,
      ).run(`FSBA-${randomUUID()}`, input.sourceId, input.folioRecordId, input.creatorUserId, JSON.stringify(input.fieldRecords), JSON.stringify(input.pendingValues), input.timestamp)
      db.exec('commit')
      return true
    }

    const byFolio = db.prepare(
      `select source_id as sourceId
       from folio_source_bindings
       where resource_type = 'customers' and folio_record_id = ?`,
    ).get(input.folioRecordId) as { sourceId: string } | undefined
    if (byFolio) throw new HttpError(409, '该 Folio 资料已关联其他 FormDesk 客户')
    const duplicate = db.prepare(
      `select id from customers where name = ? and id <> ? limit 1`,
    ).get(input.pendingValues.name, input.sourceId)
    if (duplicate) throw new HttpError(409, input.duplicateCustomerMessage)
    db.prepare(
      `insert into folio_source_bindings(
         resource_type, source_id, folio_record_id, creator_user_id, binding_origin,
         field_records_json, pending_values_json, status, created_at, activated_at, updated_at
       ) values('customers', ?, ?, ?, 'existing', ?, ?, 'pending', ?, null, ?)`,
    ).run(input.sourceId, input.folioRecordId, input.creatorUserId, JSON.stringify(input.fieldRecords), JSON.stringify(input.pendingValues), input.timestamp, input.timestamp)
    db.prepare(
      `insert into folio_source_binding_audit_logs(
         id, resource_type, source_id, folio_record_id, actor_user_id,
         action_type, field_records_json, pending_values_json, created_at
       ) values(?, 'customers', ?, ?, ?, 'provisioned', ?, ?, ?)`,
    ).run(`FSBA-${randomUUID()}`, input.sourceId, input.folioRecordId, input.creatorUserId, JSON.stringify(input.fieldRecords), JSON.stringify(input.pendingValues), input.timestamp)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    if (error instanceof Error && error.message.includes('UNIQUE')) {
      throw new HttpError(409, '所选 Folio 资料或客户已有关联，请刷新后核对')
    }
    throw error
  }
  return true
}

interface ActivateFolioSourceBindingInput {
  resource: FolioManagedMasterDataResource
  sourceId: string
  actorUserId: string
  timestamp: string
  duplicateCustomerMessage: string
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

    if (input.resource === 'customers' && binding.bindingOrigin === 'existing') {
      const pending = parseStringRecord(binding.pendingValues, 'Folio 资料绑定不完整，请重新核对')
      const name = pending.name?.trim()
      if (!name || typeof pending.shortName !== 'string') throw new HttpError(409, 'Folio 资料绑定不完整，请重新核对')
      const duplicate = db.prepare(
        `select id from customers where name = ? and id <> ? limit 1`,
      ).get(name, input.sourceId)
      if (duplicate) throw new HttpError(409, input.duplicateCustomerMessage)
      const customer = db.prepare(
        `update customers set name = ?, short_name = ? where id = ?`,
      ).run(name, pending.shortName.trim(), input.sourceId)
      if (Number(customer.changes) === 0) throw new HttpError(404, '客户不存在')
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
