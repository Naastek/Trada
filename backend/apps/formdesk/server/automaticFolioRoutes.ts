import { timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import type { CreateRecordInputMap, FolioManagedMasterDataResource } from '../shared/types.js'
import { callFolioConsumer, fetchFolioConsumerCatalog, folioFieldName, isUnifiedFolioProduct, type CenterRecord, type FolioConsumerConnectionOptions } from './folioConsumerRoutes.js'
import { type FolioManagedSources } from './folioManagedSources.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

type Resource = FolioManagedMasterDataResource
const tables: Record<Resource, string> = { customers: 'customers', serviceCompanies: 'service_companies', upstreamCompanies: 'upstream_companies', products: 'products', warehouses: 'warehouses' }
const available = (record: CenterRecord) => record.availability === 'available' && !['停用', '归档'].includes(String(record.fields['资料状态']))
function eligible(resource: Resource, record: CenterRecord) {
  if (!available(record)) return false
  if (resource === 'products') return record.kind === 'products' || record.kind === 'skus'
  if (resource === 'warehouses') return record.kind === 'locations'
  const uses = record.fields['主体用途'], roles = record.fields['往来角色']
  return record.kind === 'entities' && Array.isArray(uses) && uses.includes(resource === 'serviceCompanies' ? '我方主体' : '往来主体') &&
    (resource === 'serviceCompanies' || Array.isArray(roles) && roles.includes(resource === 'customers' ? '客户' : '供应商'))
}

/** Service-only intake: identity is read from Folio, never from caller-supplied fields or user roles. */
export function createAutomaticFolioRoutes(repository: Repository, options: FolioConsumerConnectionOptions, managed: FolioManagedSources) {
  const router = Router()
  const pending = new Map<string, Promise<unknown>>()
  router.post('/ensure/:resource', async (request, response, next) => {
    try {
      const expected = Buffer.from(options.token ?? ''), supplied = Buffer.from(request.get('x-folio-service-token') ?? '')
      if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw new HttpError(401, 'Folio 服务认证失败')
      const type = String(request.params.resource) as Resource
      if (!Object.hasOwn(tables, type)) throw new HttpError(404, '资料类型不存在')
      const body = request.body as Record<string, unknown> | undefined
      if (!body || Object.keys(body).some(key => !['folioRecordId', 'recordVersion'].includes(key)) || typeof body.folioRecordId !== 'string' || !body.folioRecordId.trim() || !Number.isSafeInteger(body.recordVersion)) throw new HttpError(400, '自动接入请求无效')
      const identity = body.folioRecordId, version = body.recordVersion
      const key = `${type}:${identity}`
      // Serialize retries of this identity, but re-read the current request/version after waiting.
      const previous = pending.get(key)
      const operation = (async () => {
        if (previous) await previous.catch(() => {})
        const data = await fetchFolioConsumerCatalog(options)
        const selected = data.records.find(row => row.id === identity)
        if (!selected || !eligible(type, selected) || selected.version !== version) throw new HttpError(409, '共同资料的用途、状态或版本已变化')
        let parent = selected
        if (type === 'products' && selected.kind === 'skus') {
          const ids = selected.fields['所属产品']
          if (!Array.isArray(ids) || ids.length !== 1) throw new HttpError(409, '规格所属产品无效')
          const product = data.records.find(row => row.id === ids[0] && row.kind === 'products')
          if (!product || !available(product) || isUnifiedFolioProduct(product)) throw new HttpError(409, '规格所属产品不可用')
          parent = product
        }
        const mappings = data.mappings.filter(row => row.sourceSystem === 'formdesk' && row.sourceTable === tables[type] && row.recordId === identity)
        if (new Set(mappings.map(row => row.sourceRecordId)).size > 1) throw new HttpError(409, '共同资料存在多个来源身份，需核对')
        const localId = repository.findFolioBindingSource(type, identity)
        if (localId && mappings.some(row => row.sourceRecordId !== localId)) throw new HttpError(409, '共同资料来源身份不一致')
        const sourceId = localId ?? mappings[0]?.sourceRecordId
        const metadata = sourceId ? repository.getFolioBindingMetadata(type, sourceId) : undefined
        if (sourceId && mappings.length && (metadata?.status === 'active' || !metadata && managed.get(tables[type])?.has(sourceId))) {
          if (!repository.getFolioSourceRecord(type, sourceId)) throw new HttpError(409, '已登记来源资料不存在')
          return { app: 'formdesk', resource: type, sourceTable: tables[type], sourceRecordId: sourceId, folioRecordId: identity, recordVersion: version, state: 'active' }
        }
        // A historical stable mapping is never silently rebound or matched by name.
        if (sourceId && !metadata) throw new HttpError(409, '既有来源关联需核对，未创建重复资料')
        const fields: Record<string, string> = {}, fieldBindings: Record<string, { recordId: string; fieldName: string }> = {}
        const recordVersions: Record<string, number> = { [selected.id]: selected.version, [parent.id]: parent.version }
        const bind = (name: string, record = selected) => {
          const fieldName = folioFieldName(type, name), value = record.fields[fieldName]
          if (value != null && typeof value !== 'string') throw new HttpError(409, '共同字段类型无效')
          fields[name] = value == null ? '' : value
          fieldBindings[name] = { recordId: record.id, fieldName }
        }
        let payload: Record<string, unknown>
        if (type === 'products') {
          bind('officialName', parent)
          if (selected.kind === 'skus' || isUnifiedFolioProduct(selected)) bind('specification')
          payload = { ...fields, specification: fields.specification ?? '', aliasName: '', unit: '', requiresContract: true }
        } else if (type === 'warehouses') {
          for (const field of ['warehouseName', 'receiverName', 'receiverPhone', 'receiverAddress']) bind(field)
          payload = { ...fields, destinationName: fields.warehouseName, customerId: '' }
        } else { bind('name'); bind('shortName'); payload = { ...fields, pickupServiceCompanyId: '', deliveryServiceCompanyId: '' } }
        const fieldRecords = Object.fromEntries(Object.entries(fieldBindings).map(([name, binding]) => [name, binding.recordId]))
        const provision = repository.provisionFolioRecord(type, identity, payload as unknown as CreateRecordInputMap[typeof type], fieldRecords, undefined, true)
        const receipt = await callFolioConsumer(options, 'bindings', { sourceTable: tables[type], sourceRecordId: provision.record.id, fields, fieldBindings, recordVersions }) as Record<string, unknown>
        if (receipt.registered !== true || receipt.sourceSystem !== 'formdesk' || receipt.sourceTable !== tables[type] || receipt.sourceRecordId !== provision.record.id) throw new HttpError(503, '共同资料登记回执不完整')
        const latest = await fetchFolioConsumerCatalog(options)
        if (Object.entries(recordVersions).some(([id, expectedVersion]) => {
          const record = latest.records.find(row => row.id === id)
          return !record || !available(record) || record.version !== expectedVersion
        })) throw new HttpError(409, '登记期间共同资料已变化，保留待接入资料重试')
        repository.activateFolioRecord(type, provision.record.id, undefined, undefined, 'folio:service')
        if (repository.getFolioBindingMetadata(type, provision.record.id)?.status !== 'active') throw new HttpError(503, '共同资料尚未激活')
        return { app: 'formdesk', resource: type, sourceTable: tables[type], sourceRecordId: provision.record.id, folioRecordId: identity, recordVersion: version, state: 'active' }
      })()
      pending.set(key, operation)
      try { response.json(await operation) } finally { if (pending.get(key) === operation) pending.delete(key) }
    } catch (error) { next(error) }
  })
  return router
}
