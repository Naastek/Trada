import type { DraftFormValues, FolioDocumentSnapshotReference, FolioManagedMasterDataResource, MasterDataSet, UserRecord } from '../shared/types.js'

import { folioFieldName } from './folioConsumerRoutes.js'
import type { FolioSourceSnapshot } from './folioDocumentSnapshots.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

type SnapshotClient = {
  sourceSnapshots(sources: Array<{ sourceTable: string; sourceRecordId: string }>): Promise<FolioSourceSnapshot[]>
  exactRevision(kind: string, recordId: string, version: number): Promise<{ recordId: string; kind: string; version: number; fields: Record<string, unknown> }>
}

const tableResources = {
  customers: 'customers',
  service_companies: 'serviceCompanies',
  products: 'products',
} as const satisfies Record<string, FolioManagedMasterDataResource>

type SupportedTable = keyof typeof tableResources

// Local service provenance also protects captures during a mixed-version Folio rollout.
function assertAutomaticCustomerRole(resource: FolioManagedMasterDataResource, metadata: { automatic?: boolean; folioRecordId: string }, snapshot: FolioSourceSnapshot) {
  if (resource !== 'customers' || !metadata.automatic) return
  const entity = snapshot.revisions.find(revision => revision.kind === 'entities' && revision.recordId === metadata.folioRecordId)
  const roles = entity?.fields['往来角色']
  if (!Array.isArray(roles) || !roles.includes('客户')) throw new HttpError(409, '共同客户当前缺少客户角色，请在资料中心处理')
}

function sourceTable(resource: FolioManagedMasterDataResource): string {
  return resource === 'serviceCompanies' ? 'service_companies' : resource
}

function isSupportedTable(value: string): value is SupportedTable {
  return Object.hasOwn(tableResources, value)
}

function selectedSourceIds(draft: DraftFormValues, resource: FolioManagedMasterDataResource): Set<string> {
  if (resource === 'customers') return new Set(draft.customerId ? [draft.customerId] : [])
  if (resource === 'serviceCompanies') {
    return new Set([draft.pickupServiceCompanyId || draft.serviceCompanyId, draft.deliveryServiceCompanyId || draft.serviceCompanyId].filter((value): value is string => Boolean(value?.trim())))
  }
  if (resource === 'products') {
    return new Set([draft.productId, ...draft.lineItems.map(item => item.productId)].filter(Boolean))
  }
  return new Set()
}

function fieldRefsMatchLocalBinding(
  resource: FolioManagedMasterDataResource,
  fieldRefs: FolioDocumentSnapshotReference['fieldRefs'],
  fieldRecords: Record<string, string>,
) {
  const fields = Object.keys(fieldRecords).sort()
  const references = Object.keys(fieldRefs).sort()
  return fields.length === references.length && fields.every(field => {
    const reference = fieldRefs[field]
    return reference?.recordId === fieldRecords[field] && reference.fieldName === folioFieldName(resource, field, reference.kind)
  })
}

function optionalField(resource: FolioManagedMasterDataResource, field: string) {
  return (resource === 'customers' && field === 'shortName') ||
    ((resource === 'serviceCompanies' || resource === 'upstreamCompanies') && field === 'shortName') ||
    (resource === 'products' && field === 'specification') ||
    (resource === 'warehouses' && ['receiverName', 'receiverPhone', 'receiverAddress'].includes(field))
}

function valueFromExactRevision(
  resource: FolioManagedMasterDataResource,
  field: string,
  reference: FolioDocumentSnapshotReference['fieldRefs'][string],
  exact: { recordId: string; kind: string; version: number; fields: Record<string, unknown> },
) {
  if (exact.recordId !== reference.recordId || exact.kind !== reference.kind || exact.version !== reference.version || reference.fieldName !== folioFieldName(resource, field, reference.kind)) {
    throw new HttpError(409, '共同资料版本关联需要核对')
  }
  const value = exact.fields[reference.fieldName]
  if (typeof value === 'string') return value.trim()
  if (value === null && optionalField(resource, field)) return ''
  throw new HttpError(409, '共同资料版本字段不完整，请重新选用')
}

function validateReference(value: FolioDocumentSnapshotReference): FolioDocumentSnapshotReference {
  if (!value || typeof value !== 'object' || !isSupportedTable(value.sourceTable) || typeof value.sourceRecordId !== 'string' || !value.sourceRecordId.trim() || !value.fieldRefs || typeof value.fieldRefs !== 'object' || Array.isArray(value.fieldRefs)) {
    throw new HttpError(400, '共同资料版本引用无效')
  }
  const fieldRefs: FolioDocumentSnapshotReference['fieldRefs'] = {}
  for (const [field, raw] of Object.entries(value.fieldRefs)) {
    if (!field.trim() || !raw || typeof raw !== 'object' || typeof raw.recordId !== 'string' || typeof raw.kind !== 'string' || typeof raw.fieldName !== 'string' || !Number.isSafeInteger(raw.version) || raw.version < 1) {
      throw new HttpError(400, '共同资料版本引用无效')
    }
    fieldRefs[field] = { recordId: raw.recordId, kind: raw.kind, version: raw.version, fieldName: raw.fieldName }
  }
  return { sourceTable: value.sourceTable, sourceRecordId: value.sourceRecordId, fieldRefs }
}

function applySnapshot(masterData: MasterDataSet, resource: FolioManagedMasterDataResource, sourceId: string, fields: Record<string, string>) {
  const names = resource === 'products' ? ['officialName', 'specification'] : ['name', 'shortName']
  const overlay = Object.fromEntries(names.filter(name => Object.hasOwn(fields, name)).map(name => [name, fields[name]]))
  if (resource === 'customers') {
    return { ...masterData, customers: masterData.customers.map(record => record.id === sourceId ? { ...record, ...overlay } : record) }
  }
  if (resource === 'serviceCompanies') {
    return { ...masterData, serviceCompanies: masterData.serviceCompanies.map(record => record.id === sourceId ? { ...record, ...overlay } : record) }
  }
  if (resource === 'products') {
    return { ...masterData, products: masterData.products.map(record => record.id === sourceId ? { ...record, ...overlay } : record) }
  }
  return masterData
}

export function createDocumentFolioSnapshotResolver(repository: Repository, client: SnapshotClient, staticCustomers?: ReadonlyMap<string, Record<string, string>>) {
  async function assertStaticCustomer(sourceId: string) {
    const bindings = staticCustomers?.get(sourceId)
    if (!bindings) return
    const snapshot = (await client.sourceSnapshots([{ sourceTable: 'customers', sourceRecordId: sourceId }]))[0]
    if (!snapshot?.managed || snapshot.sourceTable !== 'customers' || snapshot.sourceRecordId !== sourceId || Object.entries(bindings).some(([field, id]) => snapshot.fieldRefs[field]?.recordId !== id)) throw new HttpError(409, '共同资料关联需要核对，请刷新后重试')
    if (Object.values(snapshot.fieldRefs).some(reference => reference.kind === 'groups')) throw new HttpError(409, '集团关联待核对，请先选用具体往来主体')
    if (!Object.values(snapshot.fieldRefs).length || Object.values(snapshot.fieldRefs).some(reference => reference.kind !== 'entities')) throw new HttpError(409, '共同资料关联需要核对，请刷新后重试')
  }

  async function currentSnapshot(resource: FolioManagedMasterDataResource, sourceId: string) {
    const table = sourceTable(resource)
    if (!isSupportedTable(table)) throw new HttpError(409, '共同资料版本引用无效')
    const snapshot = (await client.sourceSnapshots([{ sourceTable: table, sourceRecordId: sourceId }]))[0]
    const metadata = repository.getFolioBindingMetadata(resource, sourceId)
    if (!metadata || metadata.status !== 'active' || !snapshot || snapshot.sourceTable !== table || snapshot.sourceRecordId !== sourceId || !snapshot.managed) {
      throw new HttpError(409, '共同资料登记不完整，请重新选用')
    }
    if (!fieldRefsMatchLocalBinding(resource, snapshot.fieldRefs, metadata.fieldRecords)) throw new HttpError(409, '共同资料字段关联需要核对')
    if (resource === 'customers' && Object.values(snapshot.fieldRefs).some(reference => reference.kind === 'groups')) throw new HttpError(409, '集团关联待核对，请先选用具体往来主体')
    assertAutomaticCustomerRole(resource, metadata, snapshot)
    if (!snapshot.selectable) throw new HttpError(409, '共同资料当前不可选用，请在资料中心处理')
    return {
      reference: { sourceTable: table, sourceRecordId: sourceId, fieldRefs: snapshot.fieldRefs },
      fields: Object.fromEntries(Object.entries(snapshot.fields).map(([field, value]) => [field, value ?? ''])) as Record<string, string>,
    }
  }

  async function exactSnapshot(resource: FolioManagedMasterDataResource, sourceId: string, reference: FolioDocumentSnapshotReference) {
    const metadata = repository.getFolioBindingMetadata(resource, sourceId)
    const reviewedHistory = resource === 'customers' && Boolean(metadata?.legacyGroupId) &&
      Object.keys(reference.fieldRefs).length > 0 && Object.values(reference.fieldRefs).every(field => field.kind === 'groups' && field.recordId === metadata?.legacyGroupId) &&
      fieldRefsMatchLocalBinding(resource, reference.fieldRefs, metadata?.legacyFieldRecords ?? {})
    if (!metadata || metadata.status !== 'active' && !reviewedHistory) throw new HttpError(409, '共同资料登记不完整，请重新选用')
    const legacyProduct = resource === 'products' && metadata.legacyProductFieldRecords &&
      fieldRefsMatchLocalBinding(resource, reference.fieldRefs, metadata.legacyProductFieldRecords)
    if (!reviewedHistory && !legacyProduct && !fieldRefsMatchLocalBinding(resource, reference.fieldRefs, metadata.fieldRecords)) throw new HttpError(409, '共同资料版本关联需要核对')
    const values = new Map<string, Awaited<ReturnType<SnapshotClient['exactRevision']>>>()
    const fields: Record<string, string> = {}
    for (const [field, fieldRef] of Object.entries(reference.fieldRefs)) {
      const key = `${fieldRef.kind}:${fieldRef.recordId}:${fieldRef.version}`
      let exact = values.get(key)
      if (!exact) {
        exact = await client.exactRevision(fieldRef.kind, fieldRef.recordId, fieldRef.version)
        values.set(key, exact)
      }
      fields[field] = valueFromExactRevision(resource, field, fieldRef, exact)
    }
    return { reference, fields }
  }

  return {
    assertCurrentAccess(draft: DraftFormValues, user: UserRecord) {
      for (const resource of Object.values(tableResources) as FolioManagedMasterDataResource[]) {
        const visible = new Set(repository.listRecords(resource, user).map(record => record.id))
        for (const sourceId of selectedSourceIds(draft, resource)) {
          if (!visible.has(sourceId)) throw new HttpError(403, '无权使用当前制单资料')
        }
      }
    },
    async resolve(draft: DraftFormValues, user: UserRecord, supplied: FolioDocumentSnapshotReference[] | undefined, options: { allowLegacyGroupReferences?: boolean } = {}) {
      const references = new Map<string, FolioDocumentSnapshotReference>()
      for (const raw of supplied ?? []) {
        const reference = validateReference(raw)
        const key = `${reference.sourceTable}:${reference.sourceRecordId}`
        if (references.has(key)) throw new HttpError(400, '共同资料版本引用重复')
        references.set(key, reference)
      }
      let masterData = repository.listMasterData(user)
      const captured: FolioDocumentSnapshotReference[] = []
      for (const [table, resource] of Object.entries(tableResources) as Array<[SupportedTable, FolioManagedMasterDataResource]>) {
        const visible = new Set(repository.listRecords(resource, user).map(record => record.id))
        for (const sourceId of selectedSourceIds(draft, resource)) {
          if (!visible.has(sourceId)) throw new HttpError(403, '无权使用当前制单资料')
          const metadata = repository.getFolioBindingMetadata(resource, sourceId)
          const reference = references.get(`${table}:${sourceId}`)
          if (!metadata) {
            if (reference) throw new HttpError(409, '共同资料版本关联需要核对')
            if (resource === 'customers') await assertStaticCustomer(sourceId)
            continue
          }
          if (resource === 'customers' && reference && options.allowLegacyGroupReferences === false && Object.values(reference.fieldRefs).some(field => field.kind === 'groups')) throw new HttpError(409, '集团关联待核对，请先选用具体往来主体')
          const resolved = reference
            ? await exactSnapshot(resource, sourceId, reference)
            : await currentSnapshot(resource, sourceId)
          captured.push(resolved.reference)
          masterData = applySnapshot(masterData, resource, sourceId, resolved.fields)
        }
      }
      for (const reference of references.values()) {
        const resource = tableResources[reference.sourceTable as SupportedTable]
        if (!resource || !selectedSourceIds(draft, resource).has(reference.sourceRecordId)) {
          throw new HttpError(409, '共同资料版本不属于当前制单')
        }
      }
      return { masterData, folioSnapshots: captured }
    },
    async capture(draft: DraftFormValues, user: UserRecord, sources: Array<{ sourceTable: string; sourceRecordId: string }>) {
      if (!Array.isArray(sources) || !sources.length || sources.length > 20) throw new HttpError(400, '共同资料引用无效')
      const staticCustomerIds: string[] = []
      const requested = sources.flatMap(source => {
        if (!source || typeof source !== 'object' || !isSupportedTable(source.sourceTable) || typeof source.sourceRecordId !== 'string' || !source.sourceRecordId.trim()) throw new HttpError(400, '共同资料引用无效')
        const resource = tableResources[source.sourceTable]
        if (!selectedSourceIds(draft, resource).has(source.sourceRecordId)) throw new HttpError(409, '共同资料不属于当前制单')
        if (!repository.listRecords(resource, user).some(record => record.id === source.sourceRecordId)) throw new HttpError(403, '无权使用当前制单资料')
        if (repository.getFolioBindingMetadata(resource, source.sourceRecordId)) return [source]
        if (resource === 'customers' && staticCustomers?.has(source.sourceRecordId)) staticCustomerIds.push(source.sourceRecordId)
        return []
      })
      for (const sourceId of staticCustomerIds) await assertStaticCustomer(sourceId)
      if (!requested.length) return []
      const snapshots = await client.sourceSnapshots(requested)
      return snapshots.map(snapshot => {
        const resource = tableResources[snapshot.sourceTable as SupportedTable]
        const metadata = resource ? repository.getFolioBindingMetadata(resource, snapshot.sourceRecordId) : undefined
        if (!snapshot.managed || !metadata || metadata.status !== 'active' || !fieldRefsMatchLocalBinding(resource, snapshot.fieldRefs, metadata.fieldRecords)) {
          throw new HttpError(409, '共同资料登记不完整，请刷新后重试')
        }
        if (resource === 'customers' && Object.values(snapshot.fieldRefs).some(reference => reference.kind === 'groups')) throw new HttpError(409, '集团关联待核对，请先选用具体往来主体')
        assertAutomaticCustomerRole(resource, metadata, snapshot)
        if (!snapshot.selectable) throw new HttpError(409, '共同资料当前不可选用，请在资料中心处理')
        return {
          sourceTable: snapshot.sourceTable, sourceRecordId: snapshot.sourceRecordId, fieldRefs: snapshot.fieldRefs,
          fields: Object.fromEntries(Object.keys(snapshot.fieldRefs).map(field => {
            const value = snapshot.fields[field]
            if (typeof value === 'string') return [field, value.trim()]
            if (value === null && optionalField(resource, field)) return [field, '']
            throw new HttpError(409, '共同资料版本字段不完整，请重新选用')
          })),
        }
      })
    },
  }
}
