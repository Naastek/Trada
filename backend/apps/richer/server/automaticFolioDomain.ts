import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { HttpError } from './httpError.js'
import { nextProductCode } from './productCode.js'

export type SourceRecord = { id: string; kind: string; version: number; availability: string; fields: Record<string, unknown>; legacySkuRecordIds?: string[] }
export type SourcePlan = { fields: Record<string, string | null>; fieldBindings: Record<string, { recordId: string; fieldName: string }>; recordLinks: Array<{ recordId: string; kind: string }>; recordVersions: Record<string, number>; missingFields: string[]; configuration: Record<string, unknown> }

export const DEFAULT_PRODUCT_CATEGORY_ID = 'cat-default'
export const DEFAULT_PRODUCT_CATEGORY_NAME = '未分类'

async function resolveDefaultCategoryId(client: PoolClient): Promise<string> {
  const byId = await client.query<{ id: string }>("select id from categories where id=$1 and status='active' for share", [DEFAULT_PRODUCT_CATEGORY_ID])
  if (byId.rows[0]?.id) return byId.rows[0].id
  const byName = await client.query<{ id: string }>("select id from categories where name=$1 and status='active' order by id limit 1 for share", [DEFAULT_PRODUCT_CATEGORY_NAME])
  if (byName.rows[0]?.id) return byName.rows[0].id
  const inserted = await client.query<{ id: string }>(
    "insert into categories(id,name,status) values($1,$2,'active') on conflict do nothing returning id",
    [DEFAULT_PRODUCT_CATEGORY_ID, DEFAULT_PRODUCT_CATEGORY_NAME],
  )
  if (inserted.rows[0]?.id) return inserted.rows[0].id
  const recheck = await client.query<{ id: string }>("select id from categories where (id=$1 or name=$2) and status='active' order by id limit 1 for share", [DEFAULT_PRODUCT_CATEGORY_ID, DEFAULT_PRODUCT_CATEGORY_NAME])
  if (recheck.rows[0]?.id) return recheck.rows[0].id
  const fallbackId = `cat-default-${randomUUID().slice(0, 8)}`
  const fallbackName = `${DEFAULT_PRODUCT_CATEGORY_NAME}（默认）`
  const fallback = await client.query<{ id: string }>(
    "insert into categories(id,name,status) values($1,$2,'active') on conflict do nothing returning id",
    [fallbackId, fallbackName],
  )
  if (fallback.rows[0]?.id) return fallback.rows[0].id
  const anyActive = await client.query<{ id: string }>("select id from categories where status='active' order by id limit 1 for share")
  if (anyActive.rows[0]?.id) return anyActive.rows[0].id
  throw new HttpError(409, '缺少可用的默认产品品类')
}
export async function describeSource(client: PoolClient, records: SourceRecord[], resource: string, record: SourceRecord, configuration: Record<string, unknown>, sourceMappings: Array<{ sourceTable: string; recordId: string; sourceRecordId: string; kind: string }> = []): Promise<SourcePlan> {
  const fields: SourcePlan['fields'] = {}, fieldBindings: SourcePlan['fieldBindings'] = {}, recordVersions = { [record.id]: record.version }, recordLinks: SourcePlan['recordLinks'] = [], missingFields: string[] = []
  const bind = (name: string, source: SourceRecord, fieldName: string) => { fields[name] = typeof source.fields[fieldName] === 'string' ? source.fields[fieldName] as string : null; fieldBindings[name] = { recordId: source.id, fieldName }; recordVersions[source.id] = source.version }
  if (resource === 'customer_groups' && record.kind === 'groups' && (record.fields['往来角色'] as string[])?.includes('客户')) bind('name', record, '集团名称')
  else if (['own_entities', 'parties'].includes(resource) && record.kind === 'entities' && (record.fields['主体用途'] as string[])?.includes(resource === 'own_entities' ? '我方主体' : '往来主体')) {
    bind('name', record, '全名'); bind('taxId', record, '税号')
    if (resource === 'own_entities') bind('shortName', record, '简称')
    else {
      const roles = (record.fields['往来角色'] as string[] ?? []).flatMap(role => role === '客户' ? ['customer'] : role === '供应商' ? ['supplier'] : [])
      if (!roles.length) missingFields.push('客户/供应商往来角色（在 Folio 维护）')
      const groups = record.fields['所属集团'] as string[] ?? []
      let customerGroupId: string | undefined
      if (roles.includes('customer')) {
        if (groups.length === 1) {
          const group = records.find(row => row.id === groups[0] && row.kind === 'groups' && row.availability === 'available' && !['停用', '归档'].includes(String(row.fields['资料状态'])) && (row.fields['往来角色'] as string[])?.includes('客户'))
          if (group) {
            const dynamic = (await client.query("select source_id from folio_source_bindings where source_table='customer_groups' and folio_record_id=$1 and status='active'", [group.id])).rows[0]?.source_id
            const historical = sourceMappings.find(mapping => mapping.sourceTable === 'customer_groups' && mapping.kind === 'groups' && mapping.recordId === group.id)?.sourceRecordId
            const id = dynamic ?? historical
            if (id && (await client.query("select id from customer_groups where id=$1 and status='active' for share", [id])).rowCount) customerGroupId = id
          }
        }
        if (!customerGroupId) missingFields.push('唯一可用客户集团（在 Folio 维护）')
      }
      configuration = { ...configuration, roles, customerGroupId }
    }
  } else if (resource === 'products' && (record.kind === 'skus' || record.kind === 'products' && Object.hasOwn(record.fields, '产品全名'))) {
    if (record.kind === 'products') {
      bind('name', record, '产品名称'); bind('specification', record, '规格名称')
      const displayName = record.fields['产品全名']
      if (!fields.name?.trim() || !fields.specification?.trim() || typeof displayName !== 'string' || !displayName.trim()) {
        throw new HttpError(409, 'Folio 产品缺少名称或规格')
      }
    } else {
      const parents = record.fields['所属产品']
      const parent = Array.isArray(parents) && parents.length === 1 && records.find(row => row.id === parents[0] && row.kind === 'products' && row.availability === 'available' && !['停用', '归档'].includes(String(row.fields['资料状态'])))
      if (!parent) throw new HttpError(409, 'Folio 规格所属产品不可用')
      bind('name', parent, '产品名称'); bind('specification', record, '规格名称'); recordLinks.push({ recordId: record.id, kind: 'skus' })
    }
    const hasValidCategory = typeof configuration.categoryId === 'string'
      && Boolean((await client.query("select id from categories where id=$1 and status='active' for share", [configuration.categoryId])).rowCount)
    if (!hasValidCategory) {
      const categoryId = await resolveDefaultCategoryId(client)
      configuration = { ...configuration, categoryId }
    }
  } else throw new HttpError(409, 'Folio 类型或用途角色不符合 Richer 契约')
  return { fields, fieldBindings, recordVersions, recordLinks, missingFields, configuration }
}
export async function materializeSource(client: PoolClient, resource: string, id: string, plan: SourcePlan) {
  const f = plan.fields, c = plan.configuration
  let code: string | undefined
  if (resource === 'customer_groups') await client.query('insert into customer_groups(id,name) values($1,$2)', [id, f.name])
  else if (resource === 'own_entities') await client.query('insert into own_entities(id,name,short_name,tax_id) values($1,$2,$3,$4)', [id, f.name, f.shortName, f.taxId])
  else if (resource === 'parties') {
    await client.query('insert into parties(id,name,tax_id,customer_group_id) values($1,$2,$3,$4)', [id, f.name, f.taxId, c.customerGroupId ?? null])
    for (const role of c.roles as string[]) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3)', [randomUUID(), id, role])
  } else {
    await client.query("select pg_advisory_xact_lock(hashtext('richer.product-code'))")
    code = nextProductCode((await client.query<{ code: string }>("select code from products where code ~ '^PRD-[0-9]+$'")).rows.map(row => row.code))
    await client.query('insert into products(id,code,name,category_id,specification,unit) values($1,$2,$3,$4,$5,$6)', [id, code, f.name, c.categoryId, f.specification, ''])
  }
  await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), 'folio_automatic_intake.created', 'folio:service', resource, id, JSON.stringify({ service: 'folio', recordVersions: plan.recordVersions })])
  return code
}

const pendingColumns: Record<string, Record<string, string>> = {
  customer_groups: { name: 'name' }, own_entities: { name: 'name', shortName: 'short_name', taxId: 'tax_id' },
  parties: { name: 'name', taxId: 'tax_id' }, products: { name: 'name', specification: 'specification' },
}
type InitialSnapshot = { fields: Record<string, string | null>; configuration?: Record<string, unknown>; code?: string }

/** Compare before recovery and again under the activation transaction's locks. */
export async function assertPendingSourceSnapshot(client: PoolClient, resource: string, id: string, snapshot: InitialSnapshot) {
  const mapping = pendingColumns[resource]
  if (!snapshot.fields || typeof snapshot.fields !== 'object' || Array.isArray(snapshot.fields) ||
    Object.keys(snapshot.fields).length !== Object.keys(mapping).length || Object.keys(mapping).some(name => !Object.hasOwn(snapshot.fields, name))) throw new HttpError(409, '自动待登记原共同字段快照不完整，请核对')
  const row = (await client.query(`select * from ${resource} where id=$1 for update`, [id])).rows[0]
  if (!row || Object.entries(snapshot.fields).some(([name, value]) => !isDeepStrictEqual(row[mapping[name]], value))) throw new HttpError(409, '自动待登记共同字段已在本地变化，请核对')
  const configuration = snapshot.configuration
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration) || row.status !== 'active') throw new HttpError(409, '自动待登记业务配置已变化或快照不完整，请核对')
  let roles: string[] = []
  if (resource === 'parties') {
    roles = (await client.query<{ role: string }>('select role from party_roles where party_id=$1 for update', [id])).rows.map(item => item.role).sort()
    const original = configuration.roles
    if (!Array.isArray(original) || !original.length || original.some(role => !['customer', 'supplier', 'carrier'].includes(String(role))) ||
      !isDeepStrictEqual(roles, [...original].sort()) || row.customer_group_id !== (configuration.customerGroupId ?? null)) throw new HttpError(409, '自动待登记往来角色或客户集团已在本地变化，请核对')
  } else if (resource === 'products' && (typeof configuration.categoryId !== 'string' || row.category_id !== configuration.categoryId || row.unit !== '' || row.code !== (snapshot.code ?? id))) {
    throw new HttpError(409, '自动待登记产品初始化配置已在本地变化，请核对')
  }
  return roles
}

export async function refreshPendingSource(client: PoolClient, resource: string, id: string, plan: SourcePlan, snapshot: InitialSnapshot) {
  const roles = await assertPendingSourceSnapshot(client, resource, id, snapshot)
  if (resource === 'parties') {
    const targetRoles = plan.configuration.roles as string[]
    for (const role of roles.filter(role => !targetRoles.includes(role))) await client.query('delete from party_roles where party_id=$1 and role=$2', [id, role])
    for (const role of targetRoles.filter(role => !roles.includes(role))) await client.query('insert into party_roles(id,party_id,role) values($1,$2,$3)', [randomUUID(), id, role])
    await client.query('update parties set customer_group_id=$2 where id=$1', [id, plan.configuration.customerGroupId ?? null])
  } else if (resource === 'products') await client.query('update products set category_id=$2 where id=$1', [id, plan.configuration.categoryId])
  const mapping = pendingColumns[resource], names = Object.keys(plan.fields)
  await client.query(`update ${resource} set ${names.map((name, index) => `${mapping[name]}=$${index + 2}`).join(',')},updated_at=now() where id=$1`, [id, ...names.map(name => plan.fields[name])])
  await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), 'folio_automatic_intake.recovered', 'folio:service', resource, id, 'pending shared facts and initialization refreshed'])
}
