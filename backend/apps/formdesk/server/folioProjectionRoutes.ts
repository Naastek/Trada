import { timingSafeEqual } from 'node:crypto'
import { Router } from 'express'

import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'
import { loadFolioManagedSources } from './folioManagedSources.js'

type Collection = 'customers' | 'service_companies' | 'upstream_companies' | 'products' | 'warehouses'
type ProjectionField = 'name' | 'shortName' | 'officialName' | 'specification' | 'warehouseName' | 'receiverName' | 'receiverPhone' | 'receiverAddress'
const allowedFields: Record<Collection, readonly ProjectionField[]> = {
  customers: ['name', 'shortName'],
  service_companies: ['name', 'shortName'],
  upstream_companies: ['name', 'shortName'],
  products: ['officialName', 'specification'],
  warehouses: ['warehouseName', 'receiverName', 'receiverPhone', 'receiverAddress'],
}

function validToken(provided: string | undefined, expected: string | undefined) {
  if (!provided || !expected) return false
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function projection(body: unknown, collection: Collection) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Folio 投影请求无效')
  const value = body as Record<string, unknown>
  if (value.app !== 'formdesk' || typeof value.folioRecordId !== 'string' || !value.folioRecordId.trim()) {
    throw new HttpError(400, 'Folio 来源身份无效')
  }
  const fields = value.fields
  const expected = value.expected
  const fieldRecords = value.fieldRecords
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !expected || typeof expected !== 'object' || Array.isArray(expected) || !fieldRecords || typeof fieldRecords !== 'object' || Array.isArray(fieldRecords)) {
    throw new HttpError(400, 'Folio 投影字段无效')
  }
  const next = fields as Record<string, unknown>
  const before = expected as Record<string, unknown>
  const records = fieldRecords as Record<string, unknown>
  const names = Object.keys(next)
  if (names.length === 0 || names.some((name) => !allowedFields[collection].includes(name as ProjectionField)) ||
    Object.keys(before).length !== names.length || names.some((name) => !Object.hasOwn(before, name)) || Object.keys(records).length !== names.length || names.some((name) => typeof records[name] !== 'string' || !String(records[name]).trim())) {
    throw new HttpError(400, 'Folio 只能修改已允许的共同字段')
  }
  for (const name of names) {
    if (typeof next[name] !== 'string' || typeof before[name] !== 'string') throw new HttpError(400, 'Folio 共同字段必须是文本')
  }
  if (Object.keys(value).some((key) => !['app', 'folioRecordId', 'expected', 'fields', 'fieldRecords'].includes(key))) {
    throw new HttpError(400, 'Folio 投影请求含未知字段')
  }
  return { next, before, names, records }
}

/** Folio alone resolves source ID mappings. This route never matches by name. */
export function createFolioProjectionRoutes(repository: Repository, token: string | undefined, managedPath: string | undefined) {
  const managed = loadFolioManagedSources(managedPath)
  const router = Router()
  router.get('/projections/:collection/:sourceId', (request, response) => {
    if (!validToken(request.get('x-folio-service-token'), token)) throw new HttpError(401, 'Folio 服务认证失败')
    const collection = request.params.collection as Collection
    if (!Object.hasOwn(allowedFields, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
    const sourceId = String(request.params.sourceId ?? '').trim()
    if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
    const resource = collection === 'service_companies' ? 'serviceCompanies' : collection === 'upstream_companies' ? 'upstreamCompanies' : collection
    const record = repository.listRecords(resource).find((item) => item.id === sourceId)
    if (!record) throw new HttpError(404, 'Folio 来源记录不存在')
    const values = record as unknown as Record<string, unknown>
    response.json({ app: 'formdesk', collection, sourceId, fields: Object.fromEntries(allowedFields[collection].map((name) => [name, values[name]])) })
  })
  router.put('/projections/:collection/:sourceId', (request, response) => {
    if (!validToken(request.get('x-folio-service-token'), token)) throw new HttpError(401, 'Folio 服务认证失败')
    const collection = request.params.collection as Collection
    if (!Object.hasOwn(allowedFields, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
    const sourceId = String(request.params.sourceId ?? '').trim()
    if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
    const { next, before, names, records } = projection(request.body, collection)
    const bindings = managed.get(collection)?.get(sourceId)
    if (!bindings) throw new HttpError(403, 'Folio 来源未受管')
    if (names.some((name) => bindings[name] !== records[name])) throw new HttpError(409, 'Folio 字段绑定不匹配')
    const resource = collection === 'service_companies' ? 'serviceCompanies' : collection === 'upstream_companies' ? 'upstreamCompanies' : collection
    repository.projectFolioRecord(resource, sourceId, before, next, Object.fromEntries(names.map((name) => [name, String(records[name])])))
    response.json({ app: 'formdesk', collection, sourceId, folioRecordId: (request.body as { folioRecordId: string }).folioRecordId })
  })
  return router
}
