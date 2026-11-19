import { isExistingPending } from './folioExistingBinding.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { loadFolioManagedSources } from './folioManagedSources.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { folioProductPackaging } from './folioProduct.js'

type Source = { sourceTable: 'customers' | 'products' | 'warehouses'; sourceRecordId: string }
type Identities = { customerId?: string; productId?: string; warehouseId?: string }
type SnapshotFields = Identities & { customerName?: string | null; productName?: string | null; warehouseName?: string | null; region?: string | null }
type SnapshotInput = Identities & { sourceTable: string; sourceRecordId: string; actorId?: string }
type Revision = { recordId: string; kind: string; version: number; evidenceAt: string; fields: Record<string, unknown> }
type Reference = Source & { revisions: Revision[] }
type SnapshotRow = { id: string; fields: SnapshotFields; references: Reference[]; captured_by: string | null; captured_at: unknown }
const identityFields = { customers: 'customerId', products: 'productId', warehouses: 'warehouseId' } as const
const labelFields = { customers: ['customerName'], products: ['productName'], warehouses: ['warehouseName', 'region'] } as const
function sourcesFor(input: Identities): Source[] {
  return (Object.entries(identityFields) as Array<[Source['sourceTable'], keyof Identities]>).flatMap(([sourceTable, key]) => input[key] ? [{ sourceTable, sourceRecordId: input[key]! }] : [])
}
function assertSnapshotRevisions(revisions: unknown, source: Source): asserts revisions is Revision[] {
  if (!Array.isArray(revisions) || !revisions.length) throw new HttpError(409, 'Folio 资料版本证据不完整')
  const seen = new Set<string>()
  for (const revision of revisions) {
    if (!revision || typeof revision !== 'object' || typeof revision.recordId !== 'string' || !revision.recordId || typeof revision.kind !== 'string' || !Number.isSafeInteger(revision.version) || revision.version < 1 || typeof revision.evidenceAt !== 'string' || !Number.isFinite(Date.parse(revision.evidenceAt)) || !revision.fields || typeof revision.fields !== 'object' || Array.isArray(revision.fields) || seen.has(revision.recordId)) throw new HttpError(409, 'Folio 资料版本证据不完整')
    seen.add(revision.recordId)
  }
  const expectedKinds = source.sourceTable === 'products' ? (revisions.length === 1 ? ['products'] : ['products', 'skus']) : [source.sourceTable === 'customers' ? 'groups' : 'locations']
  if (revisions.length !== expectedKinds.length || expectedKinds.some(kind => revisions.filter(row => row.kind === kind).length !== 1)) throw new HttpError(409, 'Folio 资料类别关联不完整')
  if (source.sourceTable === 'products') {
    const sku = revisions.find(row => row.kind === 'skus')
    const product = revisions.find(row => row.kind === 'products')!
    const parents = sku?.fields['所属产品']
    if (sku && (!Array.isArray(parents) || parents.length !== 1 || parents[0] !== product.recordId)) throw new HttpError(409, 'Folio 产品规格关联不一致，不能保存业务事实')
    if (!sku && !text(product.fields['产品全名'])) throw new HttpError(409, 'Folio 产品名称证据不完整')
    if (folioProductPackaging((sku ?? product).fields).missingFields.length) throw new HttpError(409, 'Folio 产品包装资料不可计算，不能保存业务事实')
  }
}
function text(value: unknown) { return typeof value === 'string' && value.trim() ? value.trim() : null }

async function resolveSnapshot(client: Queryable, input: SnapshotInput, previous?: Pick<SnapshotRow, 'fields' | 'references'>) {
  const allSources = sourcesFor(input)
  const sources = allSources.filter(source => !previous || previous.fields[identityFields[source.sourceTable]] !== source.sourceRecordId)
  const names = await client.query<{ source_table: Source['sourceTable']; name: string; region: string | null }>(
    `select 'customers' as source_table,customer_name as name,null::text as region from customers where id=$1
     union all select 'products' as source_table,product_name as name,null::text as region from products where id=$2
     union all select 'warehouses' as source_table,warehouse_name as name,region from warehouses where id=$3`,
    [input.customerId ?? null, input.productId ?? null, input.warehouseId ?? null],
  )
  const currentFields: SnapshotFields = {
    customerName: text(names.rows.find(row => row.source_table === 'customers')?.name),
    productName: text(names.rows.find(row => row.source_table === 'products')?.name),
    warehouseName: text(names.rows.find(row => row.source_table === 'warehouses')?.name),
    region: text(names.rows.find(row => row.source_table === 'warehouses')?.region),
  }
  const fields: SnapshotFields = previous ? { ...previous.fields } : { ...currentFields }
  for (const source of sources) for (const key of labelFields[source.sourceTable]) fields[key] = currentFields[key]
  Object.assign(fields, { customerId: input.customerId, productId: input.productId, warehouseId: input.warehouseId })
  const references: Reference[] = (previous?.references ?? []).filter(ref => allSources.some(source => source.sourceTable === ref.sourceTable && source.sourceRecordId === ref.sourceRecordId) && !sources.some(source => source.sourceTable === ref.sourceTable))
  const bindings = sources.length ? await client.query<{ source_table: Source['sourceTable']; source_id: string; folio_record_id: string; status: string; field_bindings: unknown }>(
    `select source_table, source_id, folio_record_id, status, field_bindings from folio_source_bindings
     where ${sources.map((_, index) => `(source_table=$${index * 2 + 1} and source_id=$${index * 2 + 2})`).join(' or ')}`, sources.flatMap(source => [source.sourceTable, source.sourceRecordId]),
  ) : { rows: [] }
  bindings.rows = bindings.rows.filter(row => !isExistingPending(row))
  if (bindings.rows.some(row => row.status !== 'active')) throw new HttpError(409, '共同资料尚未完成登记，不能保存业务事实')
  const staticManaged = loadFolioManagedSources(process.env.FOLIO_MANAGED_SOURCES_PATH)
  const managedSources = sources.filter(source => bindings.rows.some(row => row.source_table === source.sourceTable && row.source_id === source.sourceRecordId) || staticManaged.get(source.sourceTable)?.has(source.sourceRecordId))
  if (managedSources.length) {
    const baseUrl = process.env.FOLIO_API_BASE_URL?.trim().replace(/\/$/, '')
    const token = process.env.FOLIO_SERVICE_TOKEN?.trim()
    if (!baseUrl || !token) throw new HttpError(503, 'Folio 资料版本服务尚未配置，不能保存引用共同资料的业务事实')
    let response: Response
    try { response = await fetch(`${baseUrl}/internal/consumers/stoka/source-snapshots`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'x-folio-service-token': token, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ sources: managedSources }) }) }
    catch { throw new HttpError(503, 'Folio 资料版本暂时无法确认，请稍后重试') }
    const body = await response.json().catch(() => null) as { snapshots?: Array<{ sourceTable: string; sourceRecordId: string; managed: boolean; selectable: boolean; fields: Record<string, unknown>; revisions: unknown }> } | null
    if (!response.ok || !Array.isArray(body?.snapshots) || body.snapshots.length !== managedSources.length) throw new HttpError(409, 'Folio 资料版本无法确认，不能保存业务事实')
    for (const source of managedSources) {
      const matches = body.snapshots.filter(row => row.sourceTable === source.sourceTable && row.sourceRecordId === source.sourceRecordId)
      const snapshot = matches[0]
      if (matches.length !== 1 || !snapshot || snapshot.managed !== true || snapshot.selectable !== true || !snapshot.fields || typeof snapshot.fields !== 'object' || Array.isArray(snapshot.fields)) throw new HttpError(409, 'Folio 资料已停用、冲突或版本映射缺失，不能保存业务事实')
      assertSnapshotRevisions(snapshot.revisions, source)
      const revisions = snapshot.revisions
      const dynamic = bindings.rows.find(row => row.source_table === source.sourceTable && row.source_id === source.sourceRecordId)
      const raw = dynamic?.field_bindings as Record<string, unknown> | undefined
      const localBindings = raw && typeof raw === 'object' ? (raw.fields && typeof raw.fields === 'object' ? raw.fields as Record<string, unknown> : raw) : undefined
      const expectedRecords = localBindings ? Object.values(localBindings).flatMap(value => value && typeof value === 'object' && 'recordId' in value ? [String(value.recordId)] : []) : Object.values(staticManaged.get(source.sourceTable)?.get(source.sourceRecordId) ?? {})
      if (dynamic?.folio_record_id) expectedRecords.push(dynamic.folio_record_id)
      if (Array.isArray(raw?.recordLinks)) for (const link of raw.recordLinks) {
        if (link && typeof link === 'object' && 'recordId' in link) expectedRecords.push(String(link.recordId))
      }
      if (expectedRecords.some(recordId => !revisions.some(revision => revision.recordId === recordId))) throw new HttpError(409, 'Folio 资料身份已变化，请重新核对')
      for (const key of labelFields[source.sourceTable]) {
        if (!Object.hasOwn(snapshot.fields, key)) continue
        if (snapshot.fields[key] !== null && typeof snapshot.fields[key] !== 'string') throw new HttpError(409, 'Folio 资料字段不完整')
        fields[key] = snapshot.fields[key] as string | null
      }
      if (source.sourceTable === 'products' && revisions.length === 1) {
        fields.productName = text(revisions[0]!.fields['产品全名'])
      }
      references.push({ ...source, revisions: snapshot.revisions })
    }
  }
  return { fields, references }
}

/** Only call on a newly inserted fact. Repeated calls never refresh its references. */
export async function captureFolioBusinessSnapshot(client: Queryable, input: SnapshotInput, inheritFrom?: { sourceTable: string; sourceRecordId: string }) {
  const existing = await client.query<SnapshotRow>('select * from folio_business_snapshots where source_table=$1 and source_record_id=$2', [input.sourceTable, input.sourceRecordId])
  if (existing.rows[0]) {
    if (sourcesFor(input).some(source => existing.rows[0].fields[identityFields[source.sourceTable]] && existing.rows[0].fields[identityFields[source.sourceTable]] !== source.sourceRecordId)) throw new HttpError(409, '业务资料已变化，必须通过原业务修改入口重新选用')
    return existing.rows[0].id
  }
  let inherited: Pick<SnapshotRow, 'fields' | 'references'> | undefined
  if (inheritFrom) {
    const parent = await client.query<SnapshotRow>('select * from folio_business_snapshots where source_table=$1 and source_record_id=$2', [inheritFrom.sourceTable, inheritFrom.sourceRecordId])
    inherited = parent.rows[0] ?? { fields: { customerId: input.customerId, productId: input.productId, customerName: null, productName: null }, references: [] }
  }
  const resolved = await resolveSnapshot(client, input, inherited)
  const id = createId('FOLIOFACT')
  await client.query(`insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)`, [id, input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null])
  return id
}

/** Caller holds the business row lock and transaction. Only changed source identities resolve again. */
export async function reselectFolioBusinessSnapshot(client: Queryable, input: SnapshotInput, previousIdentities: Identities, inheritFrom?: { sourceTable: string; sourceRecordId: string }) {
  if (sourcesFor(input).every(source => previousIdentities[identityFields[source.sourceTable]] === source.sourceRecordId)) return
  const result = await client.query<SnapshotRow>('select * from folio_business_snapshots where source_table=$1 and source_record_id=$2 for update', [input.sourceTable, input.sourceRecordId])
  const previous = result.rows[0]
  // Missing historical facts remain unknown for unchanged references.
  const originalPrior = previous ?? { fields: { ...previousIdentities, customerName: null, productName: null, warehouseName: null, region: null }, references: [] }
  const prior = { fields: { ...originalPrior.fields }, references: [...originalPrior.references] }
  if (inheritFrom) {
    const parent = (await client.query<SnapshotRow>('select * from folio_business_snapshots where source_table=$1 and source_record_id=$2', [inheritFrom.sourceTable, inheritFrom.sourceRecordId])).rows[0]
    if (parent) {
      for (const source of sourcesFor(input).filter(source => source.sourceTable !== 'warehouses' && previousIdentities[identityFields[source.sourceTable]] !== source.sourceRecordId)) {
        const key = identityFields[source.sourceTable]
        if (parent.fields[key] !== source.sourceRecordId) throw new HttpError(409, '计划与拆分资料引用不一致')
        prior.fields[key] = source.sourceRecordId
        for (const label of labelFields[source.sourceTable]) prior.fields[label] = parent.fields[label]
        prior.references = prior.references.filter(ref => ref.sourceTable !== source.sourceTable)
        prior.references.push(...parent.references.filter(ref => ref.sourceTable === source.sourceTable))
      }
    }
  }
  const resolved = await resolveSnapshot(client, input, prior)
  const id = previous?.id ?? createId('FOLIOFACT')
  await logOperation(client, { userId: input.actorId, actionType: 'reselect', objectType: 'folio_business_reference', objectId: input.sourceRecordId, oldValue: previous ?? { fields: originalPrior.fields, references: [], evidence: 'legacy-unrecorded' }, newValue: { id, sourceTable: input.sourceTable, ...resolved }, reason: '业务引用资料变更' })
  if (previous) await client.query(`update folio_business_snapshots set "references"=$3::jsonb, fields=$4::jsonb,captured_by=$5,captured_at=now() where source_table=$1 and source_record_id=$2`, [input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null])
  else await client.query(`insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)`, [id, input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null])
}

export async function folioBusinessSnapshotFields(pool: Queryable, sourceTable: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, SnapshotFields>()
  const values = ids.map((_, index) => `$${index + 2}`).join(',')
  const result = await pool.query<{ source_record_id: string; fields: SnapshotFields }>(`select source_record_id, fields from folio_business_snapshots where source_table=$1 and source_record_id in (${values})`, [sourceTable, ...ids])
  return new Map(result.rows.map((row) => [row.source_record_id, row.fields]))
}
