import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { hasCoreFolioRecordsTable, resolveBoundFolioIds } from './coreFolioCatalog.js'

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
  return (Object.entries(identityFields) as Array<[Source['sourceTable'], keyof Identities]>).flatMap(([sourceTable, key]) =>
    input[key] ? [{ sourceTable, sourceRecordId: input[key]! }] : [],
  )
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

async function resolveSnapshot(client: Queryable, input: SnapshotInput, previous?: Pick<SnapshotRow, 'fields' | 'references'>) {
  const allSources = sourcesFor(input)
  const sources = allSources.filter((source) => !previous || previous.fields[identityFields[source.sourceTable]] !== source.sourceRecordId)
  const names = await client.query<{ source_table: Source['sourceTable']; name: string; region: string | null }>(
    `select 'customers' as source_table,customer_name as name,null::text as region from customers where id=$1
     union all select 'products' as source_table,product_name as name,null::text as region from products where id=$2
     union all select 'warehouses' as source_table,warehouse_name as name,region from warehouses where id=$3`,
    [input.customerId ?? null, input.productId ?? null, input.warehouseId ?? null],
  )
  const currentFields: SnapshotFields = {
    customerName: text(names.rows.find((row) => row.source_table === 'customers')?.name),
    productName: text(names.rows.find((row) => row.source_table === 'products')?.name),
    warehouseName: text(names.rows.find((row) => row.source_table === 'warehouses')?.name),
    region: text(names.rows.find((row) => row.source_table === 'warehouses')?.region),
  }
  const fields: SnapshotFields = previous ? { ...previous.fields } : { ...currentFields }
  for (const source of sources) for (const key of labelFields[source.sourceTable]) fields[key] = currentFields[key]
  Object.assign(fields, { customerId: input.customerId, productId: input.productId, warehouseId: input.warehouseId })
  const references: Reference[] = (previous?.references ?? []).filter(
    (ref) =>
      allSources.some((source) => source.sourceTable === ref.sourceTable && source.sourceRecordId === ref.sourceRecordId) &&
      !sources.some((source) => source.sourceTable === ref.sourceTable),
  )

  if (sources.length && (await hasCoreFolioRecordsTable(client))) {
    const resolvedFolioIdByKey = new Map<string, string>()
    const lookupIds = new Set<string>()
    for (const source of sources) {
      const bound = await resolveBoundFolioIds(client, source.sourceTable, [source.sourceRecordId])
      const folioId = bound.get(source.sourceRecordId) ?? source.sourceRecordId
      resolvedFolioIdByKey.set(`${source.sourceTable}:${source.sourceRecordId}`, folioId)
      lookupIds.add(folioId)
      lookupIds.add(source.sourceRecordId)
    }
    const ids = [...lookupIds]
    const placeholders = ids.map((_, index) => `$${index + 1}`).join(', ')
    const folioRows = await client.query<{
      id: string
      kind: string
      version: number
      availability: string
      fields: Record<string, unknown>
      updated_at: string | Date
    }>(
      `select id, kind, version, availability, fields, updated_at
       from folio.records
       where id in (${placeholders})`,
      ids,
    )
    const byId = new Map(folioRows.rows.map((row) => [row.id, row]))
    for (const source of sources) {
      const targetFolioId = resolvedFolioIdByKey.get(`${source.sourceTable}:${source.sourceRecordId}`) ?? source.sourceRecordId
      const record = byId.get(targetFolioId) ?? byId.get(source.sourceRecordId)
      if (!record) continue
      if (record.availability === 'archived') {
        throw new HttpError(409, 'Folio 共同资料已归档，不能保存业务事实')
      }
      const evidenceAt = record.updated_at instanceof Date ? record.updated_at.toISOString() : String(record.updated_at)
      if (source.sourceTable === 'customers' && text(record.fields['集团名称'])) {
        fields.customerName = text(record.fields['集团名称'])
      } else if (source.sourceTable === 'products' && text(record.fields['产品全名'] ?? record.fields['产品名称'])) {
        fields.productName = text(record.fields['产品全名'] ?? record.fields['产品名称'])
      } else if (source.sourceTable === 'warehouses') {
        if (text(record.fields['仓库名称'])) fields.warehouseName = text(record.fields['仓库名称'])
        if (text(record.fields['所在地区'])) fields.region = text(record.fields['所在地区'])
      }
      references.push({
        ...source,
        revisions: [{ recordId: record.id, kind: record.kind, version: record.version, evidenceAt, fields: record.fields }],
      })
    }
  }

  return { fields, references }
}

/** Only call on a newly inserted fact. Repeated calls never refresh its references. */
export async function captureFolioBusinessSnapshot(
  client: Queryable,
  input: SnapshotInput,
  inheritFrom?: { sourceTable: string; sourceRecordId: string },
) {
  const existing = await client.query<SnapshotRow>(
    'select * from folio_business_snapshots where source_table=$1 and source_record_id=$2',
    [input.sourceTable, input.sourceRecordId],
  )
  if (existing.rows[0]) {
    if (sourcesFor(input).some((source) => existing.rows[0].fields[identityFields[source.sourceTable]] && existing.rows[0].fields[identityFields[source.sourceTable]] !== source.sourceRecordId)) {
      throw new HttpError(409, '业务资料已变化，必须通过原业务修改入口重新选用')
    }
    return existing.rows[0].id
  }
  let inherited: Pick<SnapshotRow, 'fields' | 'references'> | undefined
  if (inheritFrom) {
    const parent = await client.query<SnapshotRow>(
      'select * from folio_business_snapshots where source_table=$1 and source_record_id=$2',
      [inheritFrom.sourceTable, inheritFrom.sourceRecordId],
    )
    inherited = parent.rows[0] ?? { fields: { customerId: input.customerId, productId: input.productId, customerName: null, productName: null }, references: [] }
  }
  const resolved = await resolveSnapshot(client, input, inherited)
  const id = createId('FOLIOFACT')
  await client.query(
    `insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
    [id, input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null],
  )
  return id
}

/** Caller holds the business row lock and transaction. Only changed source identities resolve again. */
export async function reselectFolioBusinessSnapshot(
  client: Queryable,
  input: SnapshotInput,
  previousIdentities: Identities,
  inheritFrom?: { sourceTable: string; sourceRecordId: string },
) {
  if (sourcesFor(input).every((source) => previousIdentities[identityFields[source.sourceTable]] === source.sourceRecordId)) return
  const result = await client.query<SnapshotRow>(
    'select * from folio_business_snapshots where source_table=$1 and source_record_id=$2 for update',
    [input.sourceTable, input.sourceRecordId],
  )
  const previous = result.rows[0]
  const originalPrior = previous ?? { fields: { ...previousIdentities, customerName: null, productName: null, warehouseName: null, region: null }, references: [] }
  const prior = { fields: { ...originalPrior.fields }, references: [...originalPrior.references] }
  if (inheritFrom) {
    const parent = (
      await client.query<SnapshotRow>(
        'select * from folio_business_snapshots where source_table=$1 and source_record_id=$2',
        [inheritFrom.sourceTable, inheritFrom.sourceRecordId],
      )
    ).rows[0]
    if (parent) {
      for (const source of sourcesFor(input).filter((s) => s.sourceTable !== 'warehouses' && previousIdentities[identityFields[s.sourceTable]] !== s.sourceRecordId)) {
        const key = identityFields[source.sourceTable]
        if (parent.fields[key] !== source.sourceRecordId) throw new HttpError(409, '计划与拆分资料引用不一致')
        prior.fields[key] = source.sourceRecordId
        for (const label of labelFields[source.sourceTable]) prior.fields[label] = parent.fields[label]
        prior.references = prior.references.filter((ref) => ref.sourceTable !== source.sourceTable)
        prior.references.push(...parent.references.filter((ref) => ref.sourceTable === source.sourceTable))
      }
    }
  }
  const resolved = await resolveSnapshot(client, input, prior)
  const id = previous?.id ?? createId('FOLIOFACT')
  await logOperation(client, {
    userId: input.actorId,
    actionType: 'reselect',
    objectType: 'folio_business_reference',
    objectId: input.sourceRecordId,
    oldValue: previous ?? { fields: originalPrior.fields, references: [], evidence: 'legacy-unrecorded' },
    newValue: { id, sourceTable: input.sourceTable, ...resolved },
    reason: '业务引用资料变更',
  })
  if (previous) {
    await client.query(
      `update folio_business_snapshots set "references"=$3::jsonb, fields=$4::jsonb,captured_by=$5,captured_at=now() where source_table=$1 and source_record_id=$2`,
      [input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null],
    )
  } else {
    await client.query(
      `insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
      [id, input.sourceTable, input.sourceRecordId, JSON.stringify(resolved.references), JSON.stringify(resolved.fields), input.actorId ?? null],
    )
  }
}

export async function folioBusinessSnapshotFields(pool: Queryable, sourceTable: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, SnapshotFields>()
  const values = ids.map((_, index) => `$${index + 2}`).join(',')
  const result = await pool.query<{ source_record_id: string; fields: SnapshotFields }>(
    `select source_record_id, fields from folio_business_snapshots where source_table=$1 and source_record_id in (${values})`,
    [sourceTable, ...ids],
  )
  return new Map(result.rows.map((row) => [row.source_record_id, row.fields]))
}
