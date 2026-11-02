import { randomUUID, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import type { Pool, PoolClient } from 'pg'

import type { RicherBusinessRepository } from './businessRepository.js'
import type { RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import { loadFolioManagedSources } from './folioManagedSources.js'

const columns = {
  customer_groups: { name: 'name' },
  own_entities: { name: 'name', shortName: 'short_name', taxId: 'tax_id' },
  parties: { name: 'name', taxId: 'tax_id' },
  products: { name: 'name', specification: 'specification' },
} as const
type Collection = keyof typeof columns

const folioActor: RicherActor = {
  authUserId: 'folio:service',
  username: 'folio-service',
  displayName: 'Folio 服务投影',
  role: 'admin',
  isPlatformAdmin: false,
}

function validToken(provided: string | undefined, expected: string | undefined) {
  if (!provided || !expected) return false
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function parseBody(body: unknown, collection: Collection) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Folio 投影请求无效')
  const value = body as Record<string, unknown>
  if (value.app !== 'richer' || typeof value.folioRecordId !== 'string' || !value.folioRecordId.trim()) throw new HttpError(400, 'Folio 来源身份无效')
  if (Object.keys(value).some((key) => !['app', 'folioRecordId', 'expected', 'fields', 'fieldRecords'].includes(key))) throw new HttpError(400, 'Folio 投影请求含未知字段')
  if (!value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields) || !value.expected || typeof value.expected !== 'object' || Array.isArray(value.expected)) throw new HttpError(400, 'Folio 投影字段无效')
  const fields = value.fields as Record<string, unknown>
  const expected = value.expected as Record<string, unknown>
  const fieldRecords = value.fieldRecords as Record<string, unknown> | undefined
  const names = Object.keys(fields)
  if (!names.length || names.some((name) => !Object.hasOwn(columns[collection], name)) || Object.keys(expected).length !== names.length || names.some((name) => !Object.hasOwn(expected, name)) || !fieldRecords || typeof fieldRecords !== 'object' || Array.isArray(fieldRecords) || Object.keys(fieldRecords).length !== names.length || names.some((name) => typeof fieldRecords[name] !== 'string' || !String(fieldRecords[name]).trim())) throw new HttpError(400, 'Folio 只能修改已允许的共同字段')
  if (names.some((name) => (typeof fields[name] !== 'string' && fields[name] !== null) || (typeof expected[name] !== 'string' && expected[name] !== null))) throw new HttpError(400, 'Folio 共同字段必须是文本或空值')
  if (names.includes('name') && (typeof fields.name !== 'string' || !fields.name.trim())) throw new HttpError(400, '名称不能为空')
  return { fields, expected, names, folioRecordId: value.folioRecordId, fieldRecords }
}

function dynamicBindings(value: unknown, collection: Collection): Record<string, string> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'fields' in value) value = (value as Record<string, unknown>).fields
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length || entries.some(([field, binding]) => !Object.hasOwn(columns[collection], field) || !binding || typeof binding !== 'object' || Array.isArray(binding) || typeof (binding as Record<string, unknown>).recordId !== 'string' || !String((binding as Record<string, unknown>).recordId).trim())) return undefined
  return Object.fromEntries(entries.map(([field, binding]) => [field, String((binding as Record<string, unknown>).recordId)]))
}

/** Richer keeps commercial roles, categories, contacts and historical references locally. */
export function createFolioProjectionRoutes(options: {
  token: string | undefined
  managedSourcesPath: string | undefined
  pool: Pick<Pool, 'connect'>
  repositoryForTransaction: (client: PoolClient) => RicherBusinessRepository
}) {
  const managed = loadFolioManagedSources(options.managedSourcesPath)
  const router = Router()
  router.get('/projections/:collection/:sourceId', async (request, response, next) => {
    try {
      if (!validToken(request.get('x-folio-service-token'), options.token)) throw new HttpError(401, 'Folio 服务认证失败')
      const collection = String(request.params.collection) as Collection
      if (!Object.hasOwn(columns, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
      const sourceId = String(request.params.sourceId ?? '').trim()
      if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
      const client = await options.pool.connect()
      try {
        const result = await client.query<Record<string, string | null>>(`select * from ${collection} where id = $1`, [sourceId])
        const row = result.rows[0]
        if (!row) throw new HttpError(404, 'Folio 来源记录不存在')
        const dynamic = await client.query<{ status: string; folio_record_id: string; field_bindings: unknown }>('select status,folio_record_id,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2', [collection, sourceId])
        const metadata = dynamic.rows[0]?.field_bindings
        const recordLinks = metadata && typeof metadata === 'object' && !Array.isArray(metadata) && Array.isArray((metadata as Record<string, unknown>).recordLinks) ? (metadata as Record<string, unknown>).recordLinks : []
        const rawFields = metadata && typeof metadata === 'object' && !Array.isArray(metadata) && 'fields' in metadata ? (metadata as Record<string, unknown>).fields : metadata
        const fields = rawFields && typeof rawFields === 'object' && !Array.isArray(rawFields) ? rawFields as Record<string, { recordId?: unknown; fieldName?: unknown }> : {}
        const registeredBinding = dynamic.rows[0] ? { status: dynamic.rows[0].status, folioRecordId: dynamic.rows[0].folio_record_id,
          fieldRecords: dynamicBindings(metadata, collection), fieldNames: Object.fromEntries(Object.entries(fields).map(([name, binding]) => [name, binding?.fieldName])), recordLinks } : undefined
        response.json({ app: 'richer', collection, sourceId, fields: metadata && typeof metadata === 'object' && (metadata as Record<string, unknown>).origin === 'existing' && dynamic.rows[0]?.status === 'pending' ? (metadata as Record<string, unknown>).pendingFields : Object.fromEntries(Object.entries(columns[collection]).map(([name, column]) => [name, row[column]])), recordLinks, ...(registeredBinding ? { registeredBinding } : {}) })
      } finally { client.release() }
    } catch (error) { next(error) }
  })
  router.put('/projections/:collection/:sourceId', async (request, response, next) => {
    try {
      if (!validToken(request.get('x-folio-service-token'), options.token)) throw new HttpError(401, 'Folio 服务认证失败')
      const collection = String(request.params.collection) as Collection
      if (!Object.hasOwn(columns, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
      const sourceId = String(request.params.sourceId ?? '').trim()
      if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
      const { fields, expected, names, folioRecordId, fieldRecords } = parseBody(request.body, collection)
      const client = await options.pool.connect()
      try {
        await client.query('begin')
        await client.query("set local statement_timeout='10s'")
        const dynamic = await client.query<{ field_bindings: unknown }>("select field_bindings from folio_source_bindings where source_table=$1 and source_id=$2 and status='active'", [collection, sourceId])
        const bindings = dynamicBindings(dynamic.rows[0]?.field_bindings, collection) ?? managed.get(collection)?.get(sourceId)
        if (!bindings) throw new HttpError(403, 'Folio 来源未受管')
        if (names.some((name) => bindings[name] !== fieldRecords[name])) throw new HttpError(409, 'Folio 字段绑定不匹配')
        const current = await client.query<Record<string, string | null>>(`select * from ${collection} where id = $1 for update`, [sourceId])
        const raw = current.rows[0]
        if (!raw) throw new HttpError(404, 'Folio 来源记录不存在')
        const mapping = columns[collection] as Record<string, string>
        if (names.some((name) => raw[mapping[name]!] !== expected[name])) throw new HttpError(409, '来源资料已变化，请重新核对')
        const repository = options.repositoryForTransaction(client)
        const optionalField = (key: string, currentValue: string | null): string | undefined => {
          const value = Object.hasOwn(fields, key) ? fields[key] : currentValue
          return typeof value === 'string' && value ? value : undefined
        }
        if (collection === 'customer_groups') {
          const currentGroup = (await repository.listCustomerGroups(folioActor)).find((item) => item.id === sourceId)
          if (!currentGroup) throw new HttpError(404, 'Folio 来源记录不存在')
          await repository.updateCustomerGroup(sourceId, { name: String(fields.name), status: currentGroup.status }, folioActor)
        } else if (collection === 'own_entities') {
          const currentEntity = (await repository.listOwnEntities(folioActor)).find((item) => item.id === sourceId)
          if (!currentEntity) throw new HttpError(404, 'Folio 来源记录不存在')
          await repository.updateOwnEntity(sourceId, {
            name: String(fields.name ?? currentEntity.name),
            shortName: optionalField('shortName', currentEntity.shortName),
            taxId: optionalField('taxId', currentEntity.taxId),
            status: currentEntity.status,
          }, folioActor)
        } else if (collection === 'parties') {
          const currentParty = (await repository.listParties(folioActor)).find((item) => item.id === sourceId)
          if (!currentParty) throw new HttpError(404, 'Folio 来源记录不存在')
          await repository.updateParty(sourceId, {
            name: String(fields.name ?? currentParty.name),
            taxId: optionalField('taxId', currentParty.taxId),
            customerGroupId: currentParty.customerGroupId || undefined,
            roles: currentParty.roles,
            contactName: currentParty.contactName || undefined,
            contactPhone: currentParty.contactPhone || undefined,
            status: currentParty.status,
          }, folioActor)
        } else {
          const currentProduct = (await repository.listProducts(folioActor)).find((item) => item.id === sourceId)
          if (!currentProduct) throw new HttpError(404, 'Folio 来源记录不存在')
          await repository.updateProduct(sourceId, {
            name: String(fields.name ?? currentProduct.name),
            categoryId: currentProduct.categoryId,
            specification: optionalField('specification', currentProduct.specification),
            status: currentProduct.status,
          }, folioActor)
        }
        await client.query(
          'insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)',
          [randomUUID(), 'folio_projection.updated', folioActor.authUserId, collection, sourceId,
            JSON.stringify({ service: 'folio', sourceId, fieldRecords: Object.fromEntries(names.map((name) => [name, fieldRecords[name]])) })],
        )
        await client.query('commit')
        response.json({ app: 'richer', collection, sourceId, folioRecordId })
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally { client.release() }
    } catch (error) { next(error) }
  })
  router.put('/projections/:collection/:sourceId/availability', async (request, response, next) => {
    try {
      if (!validToken(request.get('x-folio-service-token'), options.token)) throw new HttpError(401, 'Folio 服务认证失败')
      const collection = String(request.params.collection) as Collection
      if (!Object.hasOwn(columns, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
      const sourceId = String(request.params.sourceId ?? '').trim()
      const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body as Record<string, unknown> : null
      if (!sourceId || !body || body.app !== 'richer' || !['available', 'archived'].includes(String(body.availability)) || !body.fieldRecords || typeof body.fieldRecords !== 'object' || Array.isArray(body.fieldRecords)) throw new HttpError(400, 'Folio 可用状态请求无效')
      const fieldRecords = body.fieldRecords as Record<string, unknown>
      const client = await options.pool.connect()
      try {
        const dynamic = await client.query<{ field_bindings: unknown }>("select field_bindings from folio_source_bindings where source_table=$1 and source_id=$2 and (status<>'pending' or coalesce(field_bindings->>'origin','')<>'existing')", [collection, sourceId])
        const bindings = dynamicBindings(dynamic.rows[0]?.field_bindings, collection) ?? managed.get(collection)?.get(sourceId)
        if (!bindings || Object.keys(fieldRecords).length !== Object.keys(bindings).length || Object.entries(bindings).some(([field, recordId]) => fieldRecords[field] !== recordId)) throw new HttpError(409, 'Folio 字段绑定不匹配')
        await client.query(`insert into folio_source_availability(source_table, source_id, availability, updated_at) values($1,$2,$3,now()) on conflict(source_table, source_id) do update set availability=excluded.availability, updated_at=now()`, [collection, sourceId, body.availability])
      } finally { client.release() }
      response.json({ app: 'richer', collection, sourceId, availability: body.availability })
    } catch (error) { next(error) }
  })
  return router
}
