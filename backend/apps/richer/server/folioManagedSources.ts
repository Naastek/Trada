import { readFileSync } from 'node:fs'
import type { RequestHandler } from 'express'
import type { Pool, PoolClient } from 'pg'

import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import { parseCustomerGroup, parseOwnEntity, parsePartyUpdate, parseProduct } from './businessRoutes.js'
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
  return async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      if (request.method !== 'PATCH' && request.method !== 'DELETE') { next(); return }
      const routeCollection = String(request.params.collection ?? '')
      const collection = (({ 'customer-groups': 'customer_groups', 'own-entities': 'own_entities' } as Record<string, string>)[routeCollection] ?? routeCollection) as Collection
      if (!Object.hasOwn(columns, collection)) { next(); return }
      const sourceId = String(request.params.sourceId ?? '')
      const bindings = managed.get(collection)?.get(sourceId)
      if (!bindings || Object.keys(bindings).length === 0) { next(); return }
      const actor = requireRicherActor(request)
      if (!canManageMasterData(actor)) throw new HttpError(403, '没有 Richer 基础资料维护权限')
      if (request.method === 'DELETE') throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心处理')
      const body = request.body as unknown
      const parsed = collection === 'customer_groups' ? parseCustomerGroup(body, true)
        : collection === 'own_entities' ? parseOwnEntity(body, true)
          : collection === 'parties' ? parsePartyUpdate(body) : parseProduct(body, true)
      const client = await options.pool.connect()
      try {
        await client.query('begin')
        await client.query("set local statement_timeout='10s'")
        const current = await client.query<Record<string, string | null>>(`select * from ${collection} where id = $1 for update`, [sourceId])
        const row = current.rows[0]
        if (!row) throw new HttpError(404, '来源资料不存在')
        const values = parsed as Record<string, unknown>
        const supplied = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
        for (const [field, column] of Object.entries(columns[collection])) {
          if (!Object.hasOwn(bindings, field)) continue
          if (!Object.hasOwn(supplied, field)) values[field] = row[column] ?? undefined
          if ((values[field] ?? null) !== (row[column] ?? null)) throw new HttpError(409, '共同字段已由 Folio 维护，请在资料中心修改')
        }
        const repository = options.repositoryForTransaction(client)
        let result: Record<string, unknown>
        if (collection === 'customer_groups') {
          result = { customerGroup: await repository.updateCustomerGroup(sourceId, parsed as ReturnType<typeof parseCustomerGroup> & { status: 'active' | 'inactive' }, actor) }
        } else if (collection === 'own_entities') {
          result = { ownEntity: await repository.updateOwnEntity(sourceId, parsed as ReturnType<typeof parseOwnEntity> & { status: 'active' | 'inactive' }, actor) }
        } else if (collection === 'parties') {
          result = { party: await repository.updateParty(sourceId, parsed as ReturnType<typeof parsePartyUpdate>, actor) }
        } else {
          result = { product: await repository.updateProduct(sourceId, parsed as ReturnType<typeof parseProduct> & { status: 'active' | 'inactive' }, actor) }
        }
        await client.query('commit')
        response.json(result)
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally { client.release() }
    } catch (error) { next(error) }
  }
}
