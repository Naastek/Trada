import { customerIdentityReviewHandler, type CustomerIdentityReview } from './customerIdentityReview.js'
import { timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { json as jsonBody, Router } from 'express'
import { catalogFor, type RecordKind } from './catalog.js'
import { HttpError } from './httpError.js'
import { projectionFields, type BaselineInput, type ProjectionConfig } from './projectionService.js'
import type { Repository } from './repository.js'

export type ConsumerApp = BaselineInput['sourceSystem']
export const consumerCatalogFields = ['集团名称', '集团类型', '简称', '往来角色', '全名', '主体用途', '所属集团', '税号', '登记地址', '产品名称', '产品全名', '品牌', '所属产品', '规格名称', '每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位', '仓库名称', '所在地区', '详细地址', '联系人', '联系电话', '资料状态'] as const
interface RegistrationService {
  reviewCustomer(input: CustomerIdentityReview): void
  registerBaseline(input: BaselineInput): { created: boolean }
  getBaseline(app: ConsumerApp, table: string, id: string): BaselineInput
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '资料绑定格式无效')
  return value as Record<string, unknown>
}
const text = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new HttpError(400, '资料绑定标识无效')
  return value.trim()
}
export function assertConsumerRequest(app: string, provided: string | undefined, config: ProjectionConfig | null): asserts app is ConsumerApp {
  const expected = Object.hasOwn(projectionFields, app) ? config?.[app as ConsumerApp]?.token : undefined
  if (!matchesToken(provided, expected)) throw new HttpError(401, 'Folio 服务认证失败')
}
function matchesToken(provided: string | undefined, expected: string | undefined) {
  if (!provided || !expected) return false
  const a = Buffer.from(provided); const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
function consumerValue(app: ConsumerApp, name: string, value: unknown) {
  if (value === null && app === 'stoka' && name === 'region') return ''
  if (value === null && app === 'formdesk' && ['shortName', 'specification', 'receiverName', 'receiverPhone', 'receiverAddress'].includes(name)) return ''
  return value
}

/** A consumer can register only a real, freshly read source identity. Names never resolve identities. */
export function createConsumerRoutes(repository: Repository, service: RegistrationService, config: ProjectionConfig | null, fetcher: typeof fetch = fetch) {
  const router = Router()
  router.use(jsonBody({ limit: '128kb' }))
  router.use('/:app', (request, _response, next) => {
    const app = request.params.app as ConsumerApp
    try { assertConsumerRequest(app, request.get('x-folio-service-token'), config) } catch (error) { next(error); return }
    next()
  })
  router.post('/formdesk/customer-reviews', customerIdentityReviewHandler(repository, service.reviewCustomer, config, fetcher))
  router.get('/:app/catalog', (request, response) => {
    const app = request.params.app as ConsumerApp
    // Only fields used by consumers are exposed. Attachments and unrelated credentials/documents never leave Folio.
    const names = new Set<string>(consumerCatalogFields)
    response.json({
      records: repository.listRecords().filter((record) => record.kind !== 'memberships').map((record) => ({
        id: record.id,
        kind: record.kind,
        code: record.code,
        ...(app === 'stoka' && record.kind === 'products' && record.code?.startsWith('FP-') && repository.primary?.usesAutoNumber('products')
          ? { previousProductCode: repository.primary.previousAutoNumberCode(record.id, 'products') } : {}),
        ...(app === 'stoka' && record.kind === 'groups' && record.code?.startsWith('FG-') && repository.primary?.usesAutoNumber('groups')
          ? { previousGroupCode: repository.primary.previousAutoNumberCode(record.id, 'groups') } : {}),
        version: record.version,
        ...(repository.unifiedProducts && record.kind === 'products' ? { legacySkuRecordIds: record.legacySkuRecordIds ?? [] } : {}),
        availability: (record as { availability?: string }).availability ?? 'available',
        fields: Object.fromEntries(Object.entries(record.fields).filter(([name]) => names.has(name))),
      })),
      mappings: repository.listSourceMappings().filter((mapping) => mapping.sourceSystem === app),
    })
  })
  router.post('/:app/bindings', async (request, response, next) => {
    try {
      const app = request.params.app as ConsumerApp
      const body = object(request.body)
      if (Object.keys(body).some(key => !['sourceTable', 'sourceRecordId', 'fields', 'fieldBindings', 'recordVersions', 'recordLinks'].includes(key))) throw new HttpError(400, '资料绑定包含未知字段')
      const sourceTable = text(body.sourceTable); const sourceRecordId = text(body.sourceRecordId)
      const allowed = projectionFields[app][sourceTable]
      if (!allowed) throw new HttpError(400, '资料绑定来源类型无效')
      const fields = object(body.fields); const rawBindings = object(body.fieldBindings); const versions = object(body.recordVersions)
      const recordLinks = body.recordLinks === undefined ? [] : body.recordLinks
      if (!Array.isArray(recordLinks) || recordLinks.length > 1) throw new HttpError(400, '规格身份关联无效')
      const names = Object.keys(rawBindings)
      if (!names.length || Object.keys(fields).length !== names.length || names.some(name => !allowed.includes(name) || !Object.hasOwn(fields, name) || fields[name] !== null && typeof fields[name] !== 'string')) throw new HttpError(400, '资料绑定字段无效')
      const fieldBindings: BaselineInput['fieldBindings'] = {}
      const kinds = new Map<string, RecordKind>()
      const validate = () => {
        const records = repository.listRecords()
        for (const name of names) {
          const binding = object(rawBindings[name])
          if (Object.keys(binding).some(key => !['recordId', 'fieldName'].includes(key))) throw new HttpError(400, '资料绑定包含未知配置')
          const recordId = text(binding.recordId); const fieldName = text(binding.fieldName)
          const record = records.find(item => item.id === recordId)
          if (!record || record.kind === 'memberships') throw new HttpError(404, '共同资料不存在')
          if ((record as { availability?: string }).availability === 'archived' || record.fields['资料状态'] === '归档') throw new HttpError(409, '共同资料已归档')
          if (!Number.isSafeInteger(versions[recordId]) || versions[recordId] !== record.version) throw new HttpError(409, '共同资料已变化，请刷新后重试')
          if (catalogFor(record.kind, repository.unifiedProducts).fields.find(field => field.name === fieldName)?.type !== 'text' || !isDeepStrictEqual(fields[name], consumerValue(app, name, record.fields[fieldName]))) throw new HttpError(409, '共同资料与来源字段不一致')
          fieldBindings[name] = { recordId, fieldName }; kinds.set(recordId, record.kind)
        }
        for (const linkValue of recordLinks) {
          const link = object(linkValue)
          if (link.kind !== 'skus' || sourceTable !== 'products' || Object.keys(link).some(key => !['kind', 'recordId'].includes(key))) throw new HttpError(400, '规格身份关联无效')
          const recordId = text(link.recordId); const sku = records.find(item => item.id === recordId && item.kind === 'skus')
          if (!sku || sku.availability === 'archived' || sku.fields['资料状态'] === '归档' || sku.version !== versions[recordId]) throw new HttpError(409, '规格身份已变化，请重新选择')
          const parents = sku.fields['所属产品']
          if (!Array.isArray(parents) || parents.length !== 1 || kinds.get(String(parents[0])) !== 'products') throw new HttpError(409, '规格与所选产品不一致')
          kinds.set(recordId, 'skus')
        }
        const prior = repository.listSourceMappings().filter(mapping => mapping.sourceSystem === app && mapping.sourceTable === sourceTable && mapping.sourceRecordId === sourceRecordId)
        for (const [recordId, kind] of kinds) if (prior.some(mapping => mapping.kind === kind && mapping.recordId !== recordId)) throw new HttpError(409, '来源已绑定其他共同资料')
      }
      validate()
      const input: BaselineInput = { sourceSystem: app, sourceTable, sourceRecordId, fields: fields as BaselineInput['fields'], fieldBindings }
      let existing: BaselineInput | undefined
      try { existing = service.getBaseline(app, sourceTable, sourceRecordId) } catch (error) { if (!(error instanceof HttpError && error.status === 404)) throw error }
      if (existing && !isDeepStrictEqual(existing.fieldBindings, fieldBindings)) throw new HttpError(409, '来源已登记不同的共同字段绑定')
      const target = config![app]!
      const readback = await fetcher(`${target.baseUrl}/internal/folio/projections/${encodeURIComponent(sourceTable)}/${encodeURIComponent(sourceRecordId)}`, { headers: { 'x-folio-service-token': target.token }, signal: AbortSignal.timeout(15_000), redirect: 'error' })
      if (!readback.ok) throw new HttpError(409, '无法核对应用资料，请重试')
      const source = object(await readback.json())
      const sourceFields = object(source.fields)
      if (source.app !== app || source.collection !== sourceTable || source.sourceId !== sourceRecordId || names.some(name => !isDeepStrictEqual(sourceFields[name], fields[name]))) throw new HttpError(409, '应用资料已变化，请重新核对')
      if (recordLinks.length && !isDeepStrictEqual(source.recordLinks, recordLinks)) throw new HttpError(409, '应用规格身份回读不一致')
      validate()
      // Every durable operation is idempotent. A failed registration leaves its source pending in the consumer.
      for (const [recordId, kind] of kinds) {
        const record = repository.getSyncRecord(kind, recordId)
        const current = repository.listSourceMappings().find(mapping => mapping.sourceSystem === app && mapping.sourceTable === sourceTable && mapping.sourceRecordId === sourceRecordId && mapping.kind === kind)
        if (!current) repository.registerSourceMapping({ kind, recordId, sourceSystem: app, sourceTable, sourceRecordId, externalId: record.externalId, actorAuthUserId: `service:${app}` })
      }
      const result = service.registerBaseline(input)
      repository.recordConsumerBusinessReady(app, sourceTable, sourceRecordId, source.businessReady !== false)
      if (app === 'formdesk' && source.registeredBinding && object(source.registeredBinding).automatic === true) repository.recordAutomaticConsumerSource(app, sourceTable, sourceRecordId)
      response.status(result.created ? 201 : 200).json({ registered: true, sourceSystem: app, sourceTable, sourceRecordId })
    } catch (error) { next(error) }
  })
  return router
}
