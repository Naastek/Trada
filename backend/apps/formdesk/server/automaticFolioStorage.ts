import type { DatabaseSync } from 'node:sqlite'
import type { FolioManagedMasterDataResource } from '../shared/types.js'
import { HttpError } from './httpError.js'

// A location is shared master data; its optional customer assignment is FormDesk business data.
// The legacy warehouses table and its mandatory customer relationships remain untouched.
export const automaticWarehouseSchema = `create table if not exists folio_shared_warehouses (
  id text primary key, customer_id text references customers(id), destination_name text not null,
  warehouse_name text not null, receiver_name text not null default '', receiver_phone text not null default '', receiver_address text not null default ''
);`

export function warehouseTable(db: DatabaseSync, id: string) {
  return db.prepare('select id from folio_shared_warehouses where id=?').get(id) ? 'folio_shared_warehouses' : 'warehouses'
}

/** Only service-owned new pending records can adopt a newer master version during recovery. */
export function refreshAutomaticPending(db: DatabaseSync, resource: FolioManagedMasterDataResource, id: string, fields: Record<string, unknown>) {
  const binding = db.prepare('select creator_user_id, binding_origin, status from folio_source_bindings where resource_type=? and source_id=?').get(resource, id) as { creator_user_id: string; binding_origin: string; status: string }
  if (binding.status !== 'pending') return
  if (binding.creator_user_id || binding.binding_origin !== 'new') throw new HttpError(409, '原资料关联尚待完成，请先恢复原关联')
  const columns: Record<string, Record<string, string>> = {
    customers: { name: 'name', shortName: 'short_name' }, serviceCompanies: { name: 'name', shortName: 'short_name' },
    upstreamCompanies: { name: 'name', shortName: 'short_name' }, products: { officialName: 'official_name', specification: 'specification' },
    warehouses: { warehouseName: 'warehouse_name', receiverName: 'receiver_name', receiverPhone: 'receiver_phone', receiverAddress: 'receiver_address' },
  }
  const entries = Object.entries(columns[resource]).filter(([key]) => Object.hasOwn(fields, key))
  const table = resource === 'warehouses' ? warehouseTable(db, id) : resource === 'serviceCompanies' ? 'service_companies' : resource === 'upstreamCompanies' ? 'upstream_companies' : resource
  db.prepare(`update ${table} set ${entries.map(([, column]) => `${column}=?`).join(',')} where id=?`).run(...entries.map(([key]) => String(fields[key] ?? '')), id)
}
