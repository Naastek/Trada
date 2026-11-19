import { json, Router } from 'express'

import { catalogFor } from './catalog.js'
import { assertConsumerRequest, consumerCatalogFields, type ConsumerApp } from './consumerRoutes.js'
import { HttpError } from './httpError.js'
import { projectionFields, type BaselineInput, type ProjectionConfig } from './projectionService.js'
import type { Repository } from './repository.js'
import { latestPayload, type ConsumerRecordVersion } from './versionRoutes.js'

interface Baselines { getBaseline(app: ConsumerApp, table: string, id: string): BaselineInput }
interface SourceIdentity { sourceTable: string; sourceRecordId: string }
export interface ConsumerSourceSnapshot extends SourceIdentity {
  managed: boolean
  selectable: boolean
  fields: Record<string, string | null>
  revisions: ConsumerRecordVersion[]
  resolvedAt: string
  fieldRefs: Record<string, { recordId: string; kind: string; version: number; fieldName: string }>
  selectionIssues: Array<{ recordId: string; reason: 'archived' | 'inactive' | 'needs-review' | 'ineligible-purpose' }>
}

const sourceKinds: Record<ConsumerApp, Record<string, readonly string[]>> = {
  formdesk: { customers: ['groups'], service_companies: ['entities'], upstream_companies: ['entities'], products: ['products'], warehouses: ['locations'] },
  stoka: { customers: ['groups'], products: ['products', 'skus'], warehouses: ['locations'] },
  richer: { customer_groups: ['groups'], own_entities: ['entities'], parties: ['entities'], products: ['products', 'skus'] },
}

function hasSourcePurpose(app: ConsumerApp, sourceTable: string, revision: ConsumerRecordVersion, automatic = false) {
  if (revision.kind === 'groups' && ['customers', 'customer_groups'].includes(sourceTable)) {
    const roles = revision.fields['往来角色']
    return Array.isArray(roles) && roles.some(value => value === '客户')
  }
  if (revision.kind === 'groups' && app === 'richer' && sourceTable === 'parties') {
    const roles = revision.fields['往来角色']
    return Array.isArray(roles) && roles.some(value => value === '客户' || value === '供应商')
  }
  if (revision.kind === 'entities') {
    const purposes = revision.fields['主体用途']
    const ownEntity = app === 'formdesk' && sourceTable === 'service_companies' || app === 'richer' && sourceTable === 'own_entities'
    if (!Array.isArray(purposes) || !purposes.some(value => value === (ownEntity ? '我方主体' : '往来主体'))) return false
    if (automatic && app === 'formdesk' && ['customers', 'upstream_companies'].includes(sourceTable)) {
      const roles = revision.fields['往来角色']
      return Array.isArray(roles) && roles.some(value => value === (sourceTable === 'customers' ? '客户' : '供应商'))
    }
    if (app === 'richer' && sourceTable === 'parties') {
      const roles = revision.fields['往来角色']
      return Array.isArray(roles) && roles.some(value => value === '客户' || value === '供应商')
    }
    return true
  }
  return true
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '资料引用格式无效')
  return value as Record<string, unknown>
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 200) throw new HttpError(400, '资料引用标识无效')
  return value
}

/** Read current evidence by verified source identity; never freeze an application's business record here. */
export function createSourceSnapshotRoutes(repository: Repository, baselines: Baselines, config: ProjectionConfig | null) {
  const router = Router()
  router.post('/:app/source-snapshots', json({ limit: '128kb' }), (request, response, next) => {
    try {
      const app = String(request.params.app)
      assertConsumerRequest(app, request.get('x-folio-service-token'), config)
      const body = object(request.body)
      if (Object.keys(body).some(key => key !== 'sources') || !Array.isArray(body.sources) || !body.sources.length || body.sources.length > 100) throw new HttpError(400, '请提供一至一百条资料引用')
      const identities = body.sources.map((value): SourceIdentity => {
        const source = object(value)
        if (Object.keys(source).some(key => !['sourceTable', 'sourceRecordId'].includes(key))) throw new HttpError(400, '资料引用包含未知字段')
        const sourceTable = identifier(source.sourceTable)
        const sourceRecordId = identifier(source.sourceRecordId)
        if (!Object.hasOwn(projectionFields[app], sourceTable)) throw new HttpError(400, '资料来源类型无效')
        return { sourceTable, sourceRecordId }
      })
      const keys = identities.map(source => JSON.stringify([source.sourceTable, source.sourceRecordId]))
      if (new Set(keys).size !== keys.length) throw new HttpError(400, '资料引用重复')
      const mappings = repository.listSourceMappings().filter(mapping => mapping.sourceSystem === app)
      const snapshots = identities.map((identity): ConsumerSourceSnapshot => {
        const { sourceTable, sourceRecordId } = identity
        const links = mappings.filter(mapping => mapping.sourceTable === sourceTable && mapping.sourceRecordId === sourceRecordId)
        const resolvedAt = new Date().toISOString()
        if (links.some(link => link.kind === 'memberships') || new Set(links.map(link => link.kind)).size !== links.length) throw new HttpError(409, '共同资料关联需要核对')
        let baseline: BaselineInput
        try { baseline = baselines.getBaseline(app, sourceTable, sourceRecordId) } catch (error) {
          if (error instanceof HttpError && error.status === 404 && !links.length) return { ...identity, managed: false, selectable: false, fields: {}, revisions: [], fieldRefs: {}, selectionIssues: [], resolvedAt }
          if (error instanceof HttpError && error.status === 404) throw new HttpError(409, '共同资料尚未完成登记')
          throw error
        }
        if (!links.length || baseline.sourceSystem !== app || baseline.sourceTable !== sourceTable || baseline.sourceRecordId !== sourceRecordId) throw new HttpError(409, '共同资料关联需要核对')
        const expectedKinds = repository.unifiedProducts && sourceTable === 'products' ? ['products'] : sourceKinds[app][sourceTable]!
        const actualKinds = links.map(link => link.kind)
        const allowedKinds = !repository.unifiedProducts && app === 'formdesk' && sourceTable === 'products' ? [...expectedKinds, 'skus'] : expectedKinds
        // Earlier verified mappings can represent a FormDesk customer by its legal
        // entity, or a Richer counterparty by its group. Preserve those exact
        // identities; this read path never creates or remaps a source.
        const compatibleLegacyKind = actualKinds.length === 1 && (
          app === 'formdesk' && sourceTable === 'customers' && actualKinds[0] === 'entities'
          || app === 'richer' && sourceTable === 'parties' && actualKinds[0] === 'groups'
        )
        if (!compatibleLegacyKind && (expectedKinds.some(kind => !actualKinds.includes(kind as typeof actualKinds[number])) || actualKinds.some(kind => !allowedKinds.includes(kind)))) throw new HttpError(409, '共同资料类别关联不完整，请核对后重试')
        const records = links.map(link => repository.getRecord(link.kind, link.recordId))
        const revisions = records.map(record => {
          const revision = repository.listRecordRevisions(record.kind, record.id).find(item => item.version === record.version)
          if (!revision) throw new HttpError(409, '共同资料缺少当前版本记录')
          return latestPayload(record, revision, consumerCatalogFields)
        })
        const fields: Record<string, string | null> = {}
        const fieldRefs: ConsumerSourceSnapshot['fieldRefs'] = {}
        const bindings = Object.entries(baseline.fieldBindings)
        if (!bindings.length) throw new HttpError(409, '共同资料尚未完成登记')
        for (const [name, binding] of bindings) {
          const record = records.find(item => item.id === binding.recordId)
          const revision = revisions.find(item => item.recordId === binding.recordId)
          if (!projectionFields[app][sourceTable]!.includes(name) || !record || !revision || catalogFor(record.kind, repository.unifiedProducts).fields.find(field => field.name === binding.fieldName)?.type !== 'text') throw new HttpError(409, '共同资料字段关联需要核对')
          const value = revision.fields[binding.fieldName]
          if (value !== null && typeof value !== 'string') throw new HttpError(409, '共同资料字段尚未完整记录')
          fields[name] = value === null && app === 'formdesk' && ['shortName', 'specification', 'receiverAddress', 'receiverName', 'receiverPhone'].includes(name) ? '' : value
          fieldRefs[name] = { recordId: record.id, kind: record.kind, version: revision.version, fieldName: binding.fieldName }
        }
        const product = records.find(record => record.kind === 'products')
        const sku = records.find(record => record.kind === 'skus')
        if (sku && (!product || !Array.isArray(sku.fields['所属产品']) || sku.fields['所属产品'].length !== 1 || sku.fields['所属产品'][0] !== product.id)) throw new HttpError(409, '产品与规格关联需要核对')
        const selectionIssues = records.flatMap((record): ConsumerSourceSnapshot['selectionIssues'] => {
          if (record.availability !== 'available') return [{ recordId: record.id, reason: 'archived' as const }]
          if (record.fields['资料状态'] === '归档') return [{ recordId: record.id, reason: 'inactive' as const }]
          if (!['pending', 'synced'].includes(record.syncStatus)) return [{ recordId: record.id, reason: 'needs-review' as const }]
          if (!hasSourcePurpose(app, sourceTable, revisions.find(item => item.recordId === record.id)!, repository.isAutomaticConsumerSource(app, sourceTable, sourceRecordId))) return [{ recordId: record.id, reason: 'ineligible-purpose' as const }]
          return []
        })
        if (!repository.isConsumerBusinessReady(app, sourceTable, sourceRecordId)) selectionIssues.push({ recordId: records[0]!.id, reason: 'needs-review' })
        return { ...identity, managed: true, selectable: !selectionIssues.length, fields, revisions, fieldRefs, selectionIssues, resolvedAt }
      })
      // No I/O is awaited between reading identities, current versions and their
      // immutable evidence. The caller commits these snapshots in its own transaction.
      response.json({ snapshots })
    } catch (error) { next(error) }
  })
  return router
}
