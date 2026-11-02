import { readFileSync } from 'node:fs'
import type { RequestHandler } from 'express'

import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

const sharedFields = {
  customers: ['name', 'shortName'],
  service_companies: ['name', 'shortName'],
  upstream_companies: ['name', 'shortName'],
  products: ['officialName', 'specification'],
  warehouses: ['warehouseName', 'receiverName', 'receiverPhone', 'receiverAddress'],
} as const
type Collection = keyof typeof sharedFields

export type FolioManagedSources = Map<string, Map<string, Record<string, string>>>

export function loadFolioManagedSources(path: string | FolioManagedSources | undefined) {
  if (path instanceof Map) return path
  const result: FolioManagedSources = new Map()
  if (!path) return result
  const file: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const value: unknown = file && typeof file === 'object' && !Array.isArray(file) && Object.hasOwn(file, 'formdesk') ? (file as Record<string, unknown>).formdesk : file
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 格式无效')
  for (const [collection, sourceValues] of Object.entries(value)) {
    if (!Object.hasOwn(sharedFields, collection) || !sourceValues || typeof sourceValues !== 'object' || Array.isArray(sourceValues)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 来源无效')
    const sources = new Map<string, Record<string, string>>()
    for (const [sourceId, fieldValues] of Object.entries(sourceValues)) {
      if (!sourceId.trim() || !fieldValues || typeof fieldValues !== 'object' || Array.isArray(fieldValues)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 来源无效')
      const fields = fieldValues as Record<string, unknown>
      const allowed = sharedFields[collection as keyof typeof sharedFields]
      if (Object.entries(fields).some(([field, recordId]) =>
        !allowed.includes(field as never) || typeof recordId !== 'string' || !recordId.trim())) throw new Error('FOLIO_MANAGED_SOURCES_PATH 绑定字段无效')
      sources.set(sourceId, fields as Record<string, string>)
    }
    result.set(collection, sources)
  }
  return result
}
/** Guards existing public writes. Folio's separate internal route is unaffected. */
export function createFolioManagedSourceGuard(repository: Repository, path: string | FolioManagedSources | undefined): RequestHandler {
  const managed = loadFolioManagedSources(path)
  return (request, _response, next) => {
    try {
      if (request.method !== 'PUT' && request.method !== 'DELETE') { next(); return }
      const resourceName = String(request.params.resource ?? '')
      const collection = (resourceName === 'serviceCompanies' ? 'service_companies' : resourceName === 'upstreamCompanies' ? 'upstream_companies' : resourceName) as Collection
      if (!Object.hasOwn(sharedFields, collection)) { next(); return }
      const sourceId = String(request.params.id ?? '')
      const bindings = managed.get(collection)?.get(sourceId)
      if (!bindings || Object.keys(bindings).length === 0) { next(); return }
      if (request.method === 'DELETE') throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心处理')
      const resource = collection === 'service_companies' ? 'serviceCompanies' : collection === 'upstream_companies' ? 'upstreamCompanies' : collection
      const current = repository.listRecords(resource).find((row) => row.id === sourceId)
      if (!current) throw new HttpError(404, '来源资料不存在')
      const payload = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : {}
      const oldValue = current as unknown as Record<string, unknown>
      if (Object.keys(bindings).some((field) => Object.hasOwn(payload, field) && payload[field]?.toString().trim() !== oldValue[field])) {
        throw new HttpError(409, '共同字段已由 Folio 维护，请在资料中心修改')
      }
      if (collection === 'warehouses' && bindings.warehouseName && Object.hasOwn(payload, 'destinationName') && payload.destinationName?.toString().trim() !== oldValue.destinationName) {
        throw new HttpError(409, '共同字段已由 Folio 维护，请在资料中心修改')
      }
      for (const field of Object.keys(bindings)) {
        if (!Object.hasOwn(payload, field)) payload[field] = oldValue[field]
      }
      if (collection === 'warehouses' && bindings.warehouseName && !Object.hasOwn(payload, 'destinationName')) payload.destinationName = oldValue.destinationName
      next()
    } catch (error) { next(error) }
  }
}
