import { registerFolioCustomerReview } from './folioCustomerReview.js'
import { Router, type Request } from 'express'
import type { CreateRecordInputMap, FolioManagedMasterDataResource, UserRecord } from '../shared/types.js'
import type { Repository } from './repository.js'
import { HttpError } from './httpError.js'

type Resource = FolioManagedMasterDataResource
export interface CenterRecord {
  id: string
  kind: string
  version: number
  availability: string
  code: string | null
  legacySkuRecordIds?: string[]
  fields: Record<string, unknown>
}
export interface Mapping { sourceSystem: string; sourceTable: string; sourceRecordId: string; recordId: string }
export interface FolioConsumerCatalog { records: CenterRecord[]; mappings: Mapping[] }
export interface FolioConsumerConnectionOptions {
  baseUrl?: string
  token?: string
  fetcher?: typeof fetch
}
export interface FolioConsumerRouteOptions extends FolioConsumerConnectionOptions {
  authorizeDraft?(request: Request): UserRecord | Promise<UserRecord>
  authorize(request: Request, resource: Resource, write: boolean): UserRecord | Promise<UserRecord>
}

const resourceKinds: Record<Resource, string> = {
  customers: 'entities',
  serviceCompanies: 'entities',
  upstreamCompanies: 'entities',
  products: 'products',
  warehouses: 'locations',
}
const canonicalFieldNames: Record<Resource, Record<string, string>> = {
  customers: { name: '全名', shortName: '简称' },
  serviceCompanies: { name: '全名', shortName: '简称' },
  upstreamCompanies: { name: '全名', shortName: '简称' },
  products: { officialName: '产品名称', specification: '规格名称' },
  warehouses: { warehouseName: '仓库名称', receiverName: '联系人', receiverPhone: '联系电话', receiverAddress: '详细地址' },
}

export function folioFieldName(resource: Resource, field: string, historicalKind?: string): string {
  if (resource === 'customers' && historicalKind !== undefined && !['groups', 'entities'].includes(historicalKind)) throw new HttpError(409, '共同资料版本关联需要核对')
  if (resource === 'customers' && field === 'name' && historicalKind === 'groups') return '集团名称'
  const name = canonicalFieldNames[resource][field]
  if (!name) throw new HttpError(409, 'Folio 字段绑定不匹配')
  return name
}

export function isUnifiedFolioProduct(record: CenterRecord): boolean {
  return record.kind === 'products' && typeof record.fields['产品全名'] === 'string'
}

const sourceTable = (resource: Resource) =>
  resource === 'serviceCompanies' ? 'service_companies' : resource === 'upstreamCompanies' ? 'upstream_companies' : resource

function resource(value: unknown): Resource {
  if (typeof value !== 'string' || !Object.hasOwn(resourceKinds, value)) throw new HttpError(404, '资料类型不存在')
  return value as Resource
}

const plain = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '资料配置格式无效')
  return value as Record<string, unknown>
}

export async function callFolioConsumer(options: FolioConsumerConnectionOptions, path: string, body?: unknown) {
  if (!options.baseUrl || !options.token) throw new HttpError(503, 'Folio 资料连接尚未配置')
  let url: URL
  try { url = new URL(options.baseUrl) } catch { throw new HttpError(503, 'Folio 资料连接配置无效') }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new HttpError(503, 'Folio 资料连接配置无效')
  }
  let response: Response
  try {
    response = await (options.fetcher ?? fetch)(`${url.toString().replace(/\/$/, '')}/internal/consumers/formdesk/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-folio-service-token': options.token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new HttpError(503, 'Folio 连接失败，请重试')
  }
  if (!response.ok) {
    if (path === 'customer-reviews' && response.status === 409) {
      const failure = await response.json().catch(() => null) as { message?: unknown } | null
      if (typeof failure?.message === 'string') throw new HttpError(409, failure.message)
    }
    throw new HttpError(response.status === 409 ? 409 : 503, response.status === 409 ? '资料已变化，请刷新后重试' : 'Folio 资料核对失败，请重试')
  }
  return response.json() as Promise<unknown>
}

export async function fetchFolioConsumerCatalog(options: FolioConsumerConnectionOptions): Promise<FolioConsumerCatalog> {
  const value = plain(await callFolioConsumer(options, 'catalog'))
  if (!Array.isArray(value.records) || !Array.isArray(value.mappings)) throw new HttpError(503, 'Folio 资料返回不完整')
  const records = value.records.map((item) => {
    const row = plain(item)
    if (typeof row.id !== 'string' || typeof row.kind !== 'string' || !Number.isSafeInteger(row.version) || !['available', 'archived'].includes(String(row.availability))) {
      throw new HttpError(503, 'Folio 资料返回不完整')
    }
    const aliases = row.legacySkuRecordIds
    if (aliases !== undefined && (row.kind !== 'products' || !Array.isArray(aliases) || aliases.some(id => typeof id !== 'string' || !id.trim()))) {
      throw new HttpError(503, 'Folio 产品引用返回不完整')
    }
    return {
      id: row.id,
      kind: row.kind,
      version: Number(row.version),
      availability: String(row.availability),
      code: optionalCode(row.code),
      ...(aliases === undefined ? {} : { legacySkuRecordIds: aliases as string[] }),
      fields: plain(row.fields),
    }
  })
  return { records, mappings: value.mappings as Mapping[] }
}

export function folioCatalogForUser(
  repository: Repository,
  type: Resource,
  user: UserRecord,
  data: FolioConsumerCatalog,
  options: { boundOnly?: boolean } = {},
) {
  const visibleSources = repository.listSharedCatalog(user)[type]
  const visibleSourceIds = new Set(visibleSources.map((item) => item.id))
  let pendingBindings = visibleSources.flatMap((item) => {
    const metadata = repository.getFolioBindingMetadata(type, item.id)
    return metadata?.status === 'pending'
      ? [{ folioRecordId: metadata.folioRecordId, sourceRecordId: item.id, ...(metadata.legacyGroupId ? { legacyGroupId: metadata.legacyGroupId } : {}) }]
      : []
  })
  const pendingSourceIds = new Set(pendingBindings.map((item) => item.sourceRecordId))
  const allMappings = data.mappings.filter((item) => item.sourceSystem === 'formdesk' && item.sourceTable === sourceTable(type))
  let mappings = allMappings.filter((item) => !pendingSourceIds.has(item.sourceRecordId))
  // Keep an interrupted review visible even if Folio already acknowledged the new company.
  for (const pending of pendingBindings) if (pending.legacyGroupId) mappings.push({ sourceSystem: 'formdesk', sourceTable: sourceTable(type), sourceRecordId: pending.sourceRecordId, recordId: pending.legacyGroupId })
  const retainedRecordIds = new Set([
    ...allMappings.map((item) => item.recordId),
    ...pendingBindings.flatMap(item => item.legacyGroupId ? [item.legacyGroupId] : []),
    ...pendingBindings.map((item) => item.folioRecordId),
  ])
  // Existing bindings remain readable even after the source is retired or no
  // longer eligible for new selection. This preserves identity and labels
  // without allowing a new binding to that record.
  let records = data.records.filter((item) => includeInCatalog(type, item) || retainedRecordIds.has(item.id))
  if (options.boundOnly) {
    mappings = mappings.filter((item) => visibleSourceIds.has(item.sourceRecordId))
    pendingBindings = pendingBindings.filter((item) => visibleSourceIds.has(item.sourceRecordId))
    const visibleFolioRecordIds = new Set([
      ...mappings.map((item) => item.recordId),
      ...pendingBindings.map((item) => item.folioRecordId),
    ])
    if (type === 'products') {
      const supportingProductIds = new Set<string>()
      records.forEach((record) => {
        if (record.kind !== 'skus' || !visibleFolioRecordIds.has(record.id)) return
        const parents = record.fields['所属产品']
        if (Array.isArray(parents)) {
          parents.forEach((parent) => {
            if (typeof parent === 'string') supportingProductIds.add(parent)
          })
        }
      })
      records = records.filter((record) => visibleFolioRecordIds.has(record.id) || supportingProductIds.has(record.id))
    } else {
      records = records.filter((record) => visibleFolioRecordIds.has(record.id))
    }
  } else if (user.role !== 'admin' && (type === 'customers' || type === 'serviceCompanies')) {
    mappings = mappings.filter((item) => visibleSourceIds.has(item.sourceRecordId))
    pendingBindings = pendingBindings.filter((item) => visibleSourceIds.has(item.sourceRecordId))
    const visibleFolioRecordIds = new Set([
      ...mappings.map((item) => item.recordId),
      ...pendingBindings.map((item) => item.folioRecordId),
    ])
    records = records.filter((item) => visibleFolioRecordIds.has(item.id))
  }
  // Parent groups explain visible identities; they are not selectable customers.
  const groupIds = new Set(records.flatMap(record => {
    const ids = record.fields['所属集团']
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  }))
  const included = new Set(records.map(record => record.id))
  records = [...records, ...data.records.filter(record => record.kind === 'groups' && groupIds.has(record.id) && !included.has(record.id)).map(record => ({
    ...record,
    fields: { 集团名称: record.fields['集团名称'], 简称: record.fields['简称'] },
  }))]
  return {
    records,
    boundRecordIds: [...new Set(mappings.map((item) => item.recordId))],
    bindings: mappings.map((item) => ({ folioRecordId: item.recordId, sourceRecordId: item.sourceRecordId })),
    pendingBindings,
    unmappedSourceIds: visibleSources
      .map((item) => item.id)
      .filter((sourceId) => !mappings.some((mapping) => mapping.sourceRecordId === sourceId)),
  }
}

function optionalText(value: unknown) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > 2000) throw new HttpError(400, '资料配置文本无效')
  return value.trim()
}

function optionalCode(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new HttpError(503, 'Folio 资料返回不完整')
  const trimmed = value.trim()
  return trimmed || null
}

function purposeMatches(type: Resource, record: CenterRecord) {
  if (record.kind !== 'entities') return true
  const uses = record.fields['主体用途']
  if (!Array.isArray(uses) || !uses.includes(type === 'serviceCompanies' ? '我方主体' : '往来主体')) return false
  if (type !== 'customers' && type !== 'upstreamCompanies') return true
  const roles = record.fields['往来角色']
  return Array.isArray(roles) && roles.includes(type === 'customers' ? '客户' : '供应商')
}

function includeInCatalog(type: Resource, record: CenterRecord) {
  if (record.availability !== 'available') return false
  if (record.kind === 'groups' && (type === 'serviceCompanies' || type === 'upstreamCompanies' || type === 'warehouses')) {
    return !['停用', '归档'].includes(String(record.fields['资料状态']))
  }
  if (type === 'products' && record.kind === 'skus') {
    return !['停用', '归档'].includes(String(record.fields['资料状态']))
  }
  return record.kind === resourceKinds[type] && purposeMatches(type, record) && !['停用', '归档'].includes(String(record.fields['资料状态']))
}

export function createFolioConsumerRoutes(repository: Repository, options: FolioConsumerRouteOptions) {
  const router = Router()
  registerFolioCustomerReview(router, repository, options)
  // FormDesk-only identity read; exposes only shared identity metadata, never Folio fields.
  router.get('/draft-customer-catalog', async (request, response, next) => {
    try {
      if (!options.authorizeDraft) throw new HttpError(403, '无权访问制单台')
      const user = await options.authorizeDraft(request)
      const catalog = folioCatalogForUser(repository, 'customers', user, await fetchFolioConsumerCatalog(options))
      const visible = new Set(repository.listSharedCatalog(user).customers.map(row => row.id))
      const bindings = catalog.bindings.filter(row => visible.has(row.sourceRecordId))
      for (const binding of bindings) {
        const identities = catalog.records.filter(row => row.id === binding.folioRecordId)
        if (identities.length !== 1 || !['groups', 'entities'].includes(identities[0].kind) || bindings.some(row => row.sourceRecordId === binding.sourceRecordId && row.folioRecordId !== binding.folioRecordId)) throw new HttpError(503, '客户身份资料不完整，请重试')
      }
      const ids = new Set(bindings.map(row => row.folioRecordId))
      response.setHeader('Cache-Control', 'private, no-store')
      response.json({ bindings, boundRecordIds: [...ids], records: catalog.records.filter(row => ids.has(row.id)).map(row => ({ id: row.id, kind: row.kind, version: row.version, availability: row.availability, fields: {} })) })
    } catch (error) { next(error) }
  })
  router.get('/folio-catalog', async (request, response, next) => {
    try {
      const type = resource(request.query.resource)
      const user = await options.authorize(request, type, false)
      const data = await fetchFolioConsumerCatalog(options)
      // In preview the authenticated Folio reader remains the real
      // administrator, while `user` is the FormDesk target. The ordinary-user
      // catalogue rules therefore reproduce the target UI: customers and
      // service companies stay bound/scope-limited; other resources retain
      // their normal direct-Folio choices. No target identity or write grant
      // is borrowed.
      response.setHeader('Cache-Control', 'private, no-store')
      response.json(folioCatalogForUser(repository, type, user, data))
    } catch (error) { next(error) }
  })
  router.post(['/folio-bindings/:resource', '/folio-existing-bindings/:resource'], async (request, response, next) => {
    try {
      const existingFlow = request.path.startsWith('/folio-existing-bindings/')
      const type = resource(request.params.resource)
      const user = await options.authorize(request, type, true)
      // Activating a newly bound customer also grants its creator access in
      // FormDesk. Only an administrator may make that permission-bearing
      // decision; a normal user selecting a Folio record must never grow
      // their own customer scope as a side effect.
      if (type === 'customers' && user.role !== 'admin') {
        throw new HttpError(403, '客户资料需由管理员接入，避免扩大客户使用权限')
      }
      // A newly created service company is visible to a normal user only when
      // an existing customer relation or an explicit visibility rule permits
      // it. Binding first and checking visibility afterwards leaves an active
      // Folio mapping behind even though the user cannot use it. Keep that
      // permission-bearing decision with an administrator before any local or
      // Folio write occurs. Existing, visible service companies are selected
      // through the normal FormDesk list and do not need this endpoint.
      if (type === 'serviceCompanies' && user.role !== 'admin') {
        throw new HttpError(403, '制单主体需由管理员接入，避免扩大主体使用权限')
      }
      const body = plain(request.body)
      if (Object.keys(body).some((key) => !['folioRecordId', 'skuId', 'recordVersion', 'skuVersion', 'settings', 'sourceRecordId', ...(existingFlow ? ['expectedSource', 'recordVersions'] : [])].includes(key))) {
        throw new HttpError(400, '资料配置包含未知字段')
      }
      const sourceRecordId = body.sourceRecordId === undefined ? '' : optionalText(body.sourceRecordId)
      if (sourceRecordId && !existingFlow && type !== 'customers') {
        throw new HttpError(400, '当前仅支持关联已有 FormDesk 客户')
      }
      if (sourceRecordId && body.settings !== undefined && Object.keys(plain(body.settings)).length > 0) {
        throw new HttpError(400, '关联已有客户时不能同时修改 FormDesk 业务配置')
      }
      const data = await fetchFolioConsumerCatalog(options)
      const selected = data.records.find((item) => item.id === body.folioRecordId && (
        item.kind === resourceKinds[type] || (type === 'products' && item.kind === 'skus')
      ))
      if (!selected || !purposeMatches(type, selected) || selected.availability !== 'available' || ['停用', '归档'].includes(String(selected.fields['资料状态']))) {
        throw new HttpError(409, '请选择用途匹配的可用 Folio 资料')
      }
      if (body.recordVersion !== selected.version) throw new HttpError(409, '共同资料已变化，请刷新后重试')
      if (existingFlow && (!sourceRecordId || user.role !== 'admin')) throw new HttpError(403, '请选择旧资料并由管理员核对关联')
      const existingRecord = existingFlow ? repository.getFolioSourceRecord(type, sourceRecordId) as unknown as Record<string, unknown> | null : null
      if (existingFlow && !existingRecord) throw new HttpError(404, '旧资料不存在')
      const existingCustomer = sourceRecordId && type === 'customers'
        ? repository.getFolioSourceRecord('customers', sourceRecordId)
        : null
      if (sourceRecordId && !existingFlow && !existingCustomer) throw new HttpError(404, 'FormDesk 客户不存在')
      const settings = existingFlow && type === 'warehouses' ? { customerId: existingRecord!.customerId } : existingCustomer
        ? {
            pickupServiceCompanyId: existingCustomer.pickupServiceCompanyId,
            deliveryServiceCompanyId: existingCustomer.deliveryServiceCompanyId,
          }
        : body.settings === undefined ? {} : plain(body.settings)
      const settingsAllowed = type === 'products'
        ? ['aliasName', 'unit', 'requiresContract']
        : type === 'customers'
          ? ['pickupServiceCompanyId', 'deliveryServiceCompanyId']
          : type === 'warehouses'
            ? ['customerId']
            : []
      if (Object.keys(settings).some((key) => !settingsAllowed.includes(key))) throw new HttpError(400, '请在 Folio 修改共同资料')
      const fields: Record<string, string> = {}
      const fieldBindings: Record<string, { recordId: string; fieldName: string }> = {}
      const recordVersions: Record<string, number> = { [selected.id]: selected.version }
      const bind = (name: string, record = selected) => {
        const fieldName = folioFieldName(type, name)
        fields[name] = optionalText(record.fields[fieldName])
        fieldBindings[name] = { recordId: record.id, fieldName }
        recordVersions[record.id] = record.version
      }
      let payload: Record<string, unknown> = {}
      if (type === 'products') {
        let product = selected
        let sku: CenterRecord | undefined
        if (selected.kind === 'skus') {
          sku = selected
          const parentIds = sku.fields['所属产品']
          if (!Array.isArray(parentIds) || parentIds.length !== 1 || typeof parentIds[0] !== 'string') {
            throw new HttpError(409, '产品规格已变化，请重新选择')
          }
          product = data.records.find((item) => item.id === parentIds[0] && item.kind === 'products') ?? selected
          if (isUnifiedFolioProduct(product) || product.kind !== 'products' || product.availability !== 'available' || ['停用', '归档'].includes(String(product.fields['资料状态']))) {
            throw new HttpError(409, '产品规格已变化，请重新选择')
          }
        } else if (body.skuId !== undefined && body.skuId !== '') {
          if (isUnifiedFolioProduct(product)) throw new HttpError(409, '产品资料已变化，请重新选择')
          const legacySku = data.records.find((item) => item.id === body.skuId && item.kind === 'skus')
          if (!legacySku || legacySku.availability !== 'available' || ['停用', '归档'].includes(String(legacySku.fields['资料状态'])) || legacySku.version !== body.skuVersion || !Array.isArray(legacySku.fields['所属产品']) || legacySku.fields['所属产品'].length !== 1 || legacySku.fields['所属产品'][0] !== selected.id) {
            throw new HttpError(409, '产品规格已变化，请重新选择')
          }
          sku = legacySku
        }
        bind('officialName', product)
        if (sku || isUnifiedFolioProduct(product)) bind('specification', sku ?? product)
        if (settings.requiresContract !== undefined && typeof settings.requiresContract !== 'boolean') throw new HttpError(400, '合同要求必须为布尔值')
        payload = { ...fields, specification: fields.specification ?? '', aliasName: optionalText(settings.aliasName), unit: optionalText(settings.unit), requiresContract: settings.requiresContract ?? true }
      } else if (type === 'warehouses') {
        bind('warehouseName'); bind('receiverName'); bind('receiverPhone'); bind('receiverAddress')
        const customerId = optionalText(settings.customerId)
        if (!repository.listRecords('customers', user).some((item) => item.id === customerId)) throw new HttpError(403, '请选择有权限的服务客户')
        payload = { ...fields, destinationName: fields.warehouseName, customerId }
      } else {
        bind('name'); bind('shortName')
        payload = { ...fields }
        if (type === 'customers') {
          for (const name of ['pickupServiceCompanyId', 'deliveryServiceCompanyId']) {
            const id = optionalText(settings[name])
            if (id && !repository.listRecords('serviceCompanies', user).some((item) => item.id === id)) throw new HttpError(403, '请选择有权限的制单主体')
            payload[name] = id
          }
        }
      }
      const identity = type === 'products' && typeof body.skuId === 'string' && body.skuId
        ? body.skuId
        : selected.id
      const mappings = data.mappings.filter((mapping) => mapping.sourceSystem === 'formdesk' && mapping.sourceTable === sourceTable(type) && mapping.recordId === identity)
      const localIdentity = repository.findFolioBindingSource(type, identity)
      const intendedSourceId = sourceRecordId || localIdentity
      if (mappings.some((mapping) => mapping.sourceRecordId !== intendedSourceId)) throw new HttpError(409, '该 Folio 资料已接入，请刷新后核对')
      if (sourceRecordId && data.mappings.some((mapping) => (
        mapping.sourceSystem === 'formdesk' &&
        mapping.sourceTable === sourceTable(type) &&
        mapping.sourceRecordId === sourceRecordId &&
        (existingFlow ? !Object.hasOwn(recordVersions, mapping.recordId) : mapping.recordId !== identity)
      ))) throw new HttpError(409, '该 FormDesk 客户已关联其他 Folio 资料')
      if (existingFlow) {
        const confirmed = plain(body.recordVersions)
        if (Object.keys(confirmed).length !== Object.keys(recordVersions).length || Object.entries(recordVersions).some(([id, value]) => confirmed[id] !== value)) throw new HttpError(409, 'Folio 资料已变化，请刷新后重新核对')
      }
      const normalizedFieldRecords = Object.fromEntries(Object.entries(fieldBindings).map(([name, binding]) => [name, binding.recordId]))
      const provision = existingFlow
        ? repository.provisionExistingFolioRecord(type, sourceRecordId, identity, fields, plain(body.expectedSource), normalizedFieldRecords, user)
        : sourceRecordId
        ? repository.provisionExistingFolioRecord('customers', sourceRecordId, identity, fields, existingCustomer as unknown as Record<string, unknown>, normalizedFieldRecords, user)
        : repository.provisionFolioRecord(type, identity, payload as unknown as CreateRecordInputMap[typeof type], normalizedFieldRecords, user)
      const receipt = plain(await callFolioConsumer(options, 'bindings', { sourceTable: sourceTable(type), sourceRecordId: provision.record.id, fields, fieldBindings, recordVersions }))
      if (receipt.registered !== true || receipt.sourceSystem !== 'formdesk' || receipt.sourceTable !== sourceTable(type) || receipt.sourceRecordId !== provision.record.id) {
        throw new HttpError(503, 'Folio 资料登记结果待核对，请重试')
      }
      repository.activateFolioRecord(type, provision.record.id, user, existingFlow ? fields : undefined)
      const visible = repository.listRecords(type, user).find((item) => item.id === provision.record.id)
      if (!visible) throw new HttpError(403, '资料已接入，请联系管理员开通使用权限')
      response.status(provision.created ? 201 : 200).json({ record: visible })
    } catch (error) { next(error) }
  })
  return router
}
