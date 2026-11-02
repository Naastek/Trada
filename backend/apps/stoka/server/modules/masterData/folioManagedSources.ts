import { isExistingPending } from './folioExistingBinding.js'
import { readFileSync } from 'node:fs'
import type { RequestHandler } from 'express'
import { HttpError } from '../../shared/errors.js'
import { assertCanAccessCustomer, getEffectivePermissionKeys } from '../auth/permissions.js'

const columns = {
  customers: { customerName: 'customer_name' },
  products: { productName: 'product_name' },
  warehouses: { warehouseName: 'warehouse_name', region: 'region' },
} as const
type Collection = keyof typeof columns

function dynamicBindings(value: unknown, collection: Collection): Record<string, string> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'fields' in value) value = (value as Record<string, unknown>).fields
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length || entries.some(([field, binding]) => !Object.hasOwn(columns[collection], field) || !binding || typeof binding !== 'object' || Array.isArray(binding) || typeof (binding as Record<string, unknown>).recordId !== 'string' || !(binding as Record<string, unknown>).recordId)) return undefined
  return Object.fromEntries(entries.map(([field, binding]) => [field, String((binding as Record<string, unknown>).recordId)]))
}

export function loadFolioManagedSources(path: string | undefined) {
  const result = new Map<string, Map<string, Record<string, string>>>()
  if (!path) return result
  const file: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const value: unknown = file && typeof file === 'object' && !Array.isArray(file) && Object.hasOwn(file, 'stoka') ? (file as Record<string, unknown>).stoka : file
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 格式无效')
  for (const [collection, sourceValues] of Object.entries(value)) {
    if (!Object.hasOwn(columns, collection) || !sourceValues || typeof sourceValues !== 'object' || Array.isArray(sourceValues)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 来源无效')
    const sources = new Map<string, Record<string, string>>()
    for (const [sourceId, fieldValues] of Object.entries(sourceValues)) {
      if (!sourceId.trim() || !fieldValues || typeof fieldValues !== 'object' || Array.isArray(fieldValues)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 来源无效')
      const fields = fieldValues as Record<string, unknown>
      const allowed = columns[collection as keyof typeof columns]
      if (Object.entries(fields).some(([field, recordId]) =>
        !Object.hasOwn(allowed, field) || typeof recordId !== 'string' || !recordId.trim())) throw new Error('FOLIO_MANAGED_SOURCES_PATH 绑定字段无效')
      sources.set(sourceId, fields as Record<string, string>)
    }
    result.set(collection, sources)
  }
  return result
}
export function createFolioManagedSourceGuard(path: string | undefined): RequestHandler {
  const managed = loadFolioManagedSources(path)
  return async (request, _response, next) => {
    try {
      if (request.method !== 'PATCH' && request.method !== 'DELETE') { next(); return }
      const collection = String(request.params.collection ?? '') as Collection
      if (!Object.hasOwn(columns, collection)) { next(); return }
      const sourceId = String(request.params.sourceId ?? '')
      const dynamic = await request.pool.query<{ status: 'pending' | 'active'; field_bindings: unknown }>(
        "select status,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2 and status in ('pending','active')",
        [collection, sourceId],
      )
      const dynamicRow = isExistingPending(dynamic.rows[0]) ? undefined : dynamic.rows[0]
      const bindings = dynamicBindings(dynamicRow?.field_bindings, collection) ?? managed.get(collection)?.get(sourceId)
      if (!bindings || Object.keys(bindings).length === 0) { next(); return }
      const user = request.currentUser
      if (!user) throw new HttpError(401, '请先登录')
      const permission = collection === 'customers' ? 'config.customer_workbench.write' : 'config.master_data.write'
      if (!(await getEffectivePermissionKeys(request.pool, user)).includes(permission)) throw new HttpError(403, '没有资料维护权限')
      if (collection === 'customers') await assertCanAccessCustomer(request.pool, user, sourceId)
      if (dynamicRow?.status === 'pending') throw new HttpError(409, '该资料正在登记 Folio，完成前不能修改或删除')
      if (request.method === 'DELETE') throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心处理')
      const payload = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {}
      const sql = collection === 'products'
        ? "select product_name from products where id = $1 union all select product_name from pending_product_specifications where id = $1 and lifecycle = 'pending'"
        : `select * from ${collection} where id = $1`
      const current = await request.pool.query<Record<string, string>>(sql, [sourceId])
      const row = current.rows[0]
      if (!row) throw new HttpError(404, '来源资料不存在')
      for (const [field, column] of Object.entries(columns[collection])) {
        if (!Object.hasOwn(bindings, field)) continue
        if (!Object.hasOwn(payload, field)) continue
        if (payload[field] !== row[column]) throw new HttpError(409, '共同字段已由 Folio 维护，请在资料中心修改')
        delete payload[field]
      }
      next()
    } catch (error) { next(error) }
  }
}
