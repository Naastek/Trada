import { isExistingPending } from './folioExistingBinding.js'
import { readFileSync } from 'node:fs'
import type { RequestHandler } from 'express'
import type { Pool, PoolClient } from 'pg'

import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import type { RicherBusinessRepository } from './businessRepository.js'
import { canManageMasterData } from './domain.js'
import { HttpError } from './httpError.js'

const columns = {
  customer_groups: { name: 'name' },
  own_entities: { name: 'name', shortName: 'short_name', taxId: 'tax_id' },
  parties: { name: 'name', taxId: 'tax_id' },
  products: { name: 'name', specification: 'specification' },
} as const
type Collection = keyof typeof columns

function dynamicBindings(value: unknown, collection: Collection): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const wrapped = value as Record<string, unknown>
  const fields = wrapped.fields && typeof wrapped.fields === 'object' && !Array.isArray(wrapped.fields)
    ? wrapped.fields as Record<string, unknown>
    : wrapped
  const allowed = columns[collection]
  const result: Record<string, string> = {}
  for (const [field, recordId] of Object.entries(fields)) {
    if (Object.hasOwn(allowed, field) && typeof recordId === 'object' && recordId && !Array.isArray(recordId)) {
      const id = (recordId as Record<string, unknown>).recordId
      if (typeof id === 'string' && id.trim()) result[field] = id
    }
  }
  return Object.keys(result).length ? result : undefined
}

export function loadFolioManagedSources(path: string | undefined) {
  const result = new Map<string, Map<string, Record<string, string>>>()
  if (!path) return result
  const file: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const value: unknown = file && typeof file === 'object' && !Array.isArray(file) && Object.hasOwn(file, 'richer') ? (file as Record<string, unknown>).richer : file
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
/** Handles only confirmed sources; all original routes remain for local and unknown records. */
export function createFolioManagedSourceGuard(options: {
  path: string | undefined
  pool: Pick<Pool, 'connect'>
  repositoryForTransaction: (client: PoolClient) => RicherBusinessRepository
}): RequestHandler {
  const managed = loadFolioManagedSources(options.path)
  return async (request: RicherAuthenticatedRequest, _response, next) => {
    try {
      if (request.method !== 'PATCH' && request.method !== 'DELETE') { next(); return }
      const routeCollection = String(request.params.collection ?? '')
      const collection = (({ 'customer-groups': 'customer_groups', 'own-entities': 'own_entities' } as Record<string, string>)[routeCollection] ?? routeCollection) as Collection
      if (!Object.hasOwn(columns, collection)) { next(); return }
      const sourceId = String(request.params.sourceId ?? '')
      const dynamicClient = await options.pool.connect()
      let dynamic: { status: 'pending' | 'active'; bindings: Record<string, string> } | undefined
      try {
        const result = await dynamicClient.query<{ status: 'pending' | 'active'; field_bindings: unknown }>(
          "select status,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2 and status in ('pending','active')",
          [collection, sourceId],
        )
        const row = isExistingPending(result.rows[0]) ? undefined : result.rows[0]
        const bindings = row && dynamicBindings(row.field_bindings, collection)
        if (row && bindings) dynamic = { status: row.status, bindings }
      } finally { dynamicClient.release() }
      const bindings = dynamic?.bindings ?? managed.get(collection)?.get(sourceId)
      if (!bindings || Object.keys(bindings).length === 0) { next(); return }
      const actor = requireRicherActor(request)
      if (!canManageMasterData(actor)) throw new HttpError(403, '没有 Richer 基础资料维护权限')
      if (dynamic?.status === 'pending') throw new HttpError(409, '该资料正在登记 Folio，完成前不能修改或删除')
      if (request.method === 'DELETE') throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心处理')
      if (request.path === '/business-settings') { next(); return }
      throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改')
    } catch (error) { next(error) }
  }
}
