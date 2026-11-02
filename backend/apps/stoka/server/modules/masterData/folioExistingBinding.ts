import { randomUUID } from 'node:crypto'
import type { Queryable } from '../../shared/types.js'
import { HttpError } from '../../shared/errors.js'

const columns = { customers: { customerName: 'customer_name' }, products: { productName: 'product_name' }, warehouses: { warehouseName: 'warehouse_name', region: 'region' } } as const
type Table = keyof typeof columns
type Client = Queryable
type Fields = Record<string, string | null | undefined>
export type ExistingBinding = { folioRecordId: string; fields: Fields; fieldBindings: unknown; recordLinks?: unknown; recordVersions: Record<string, number>; configuration?: Record<string, unknown> }
const normalized = (value: unknown) => value == null ? '' : String(value)
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '请刷新资料后重新核对'); return value as Record<string, unknown> }
export function isExistingPending(row: { status?: string; field_bindings?: unknown } | undefined) {
  return row?.status === 'pending' && Boolean(row.field_bindings && typeof row.field_bindings === 'object' && (row.field_bindings as Record<string, unknown>).origin === 'existing')
}
export async function stageExistingBinding(client: Client, table: Table, sourceId: string, binding: ExistingBinding, input: Record<string, unknown>, actor: string) {
  const bySource = await client.query<{ source_id: string; folio_record_id: string; status: string; field_bindings: unknown; created_by_auth_user_id: string | null }>('select source_id,folio_record_id,status,field_bindings,created_by_auth_user_id from folio_source_bindings where source_table=$1 and source_id=$2 for update', [table, sourceId])
  const prior = bySource.rows[0]
  if (prior && prior.folio_record_id !== binding.folioRecordId) throw new HttpError(409, '这条旧资料已关联其他 Folio 档案')
  if (prior?.status === 'active') return { active: true, sourceId, fingerprint: '' }
  if (prior && (!isExistingPending(prior) || prior.created_by_auth_user_id !== actor)) throw new HttpError(409, '这条资料正在由其他操作登记，请核对后重试')
  const target = await client.query<{ source_id: string }>('select source_id from folio_source_bindings where source_table=$1 and folio_record_id=$2 for update', [table, binding.folioRecordId])
  if (target.rows.some(row => row.source_id !== sourceId)) throw new HttpError(409, '所选 Folio 档案已关联本应用的其他资料')
  const versions = object(input.recordVersions)
  if (Object.keys(versions).length !== Object.keys(binding.recordVersions).length || Object.entries(binding.recordVersions).some(([id, version]) => versions[id] !== version)) throw new HttpError(409, 'Folio 资料已变化，请刷新后重新核对')
  const current = await client.query<Record<string, unknown>>(`select * from ${table} where id=$1 for update`, [sourceId])
  const row = current.rows[0]
  if (!row) throw new HttpError(404, '旧资料不存在')
  const expected = object(input.expectedSource)
  const names = Object.keys(binding.fields)
  const mapping = columns[table] as Record<string, string>
  if (names.some(name => !Object.hasOwn(mapping, name) || !Object.hasOwn(expected, name) || normalized(expected[name]) !== normalized(row[mapping[name]!])) ) throw new HttpError(409, '旧资料已变化，请刷新后重新核对')
  if (table === 'products') {
    const config = binding.configuration ?? {}
    const unit = normalized(config.measureUnit).toLowerCase(); const factor = unit === 'kg' || unit === '千克' || unit === '公斤' ? 1 : unit === 'g' || unit === '克' ? 0.001 : unit === 't' || unit === '吨' ? 1000 : NaN
    const weight = Number(config.packageQuantity) * factor
    if (!Number.isFinite(weight) || Math.abs(Number(row.box_weight_kg) - weight) > 0.000001 || normalized(row.package_unit) !== normalized(config.packageUnit)) throw new HttpError(409, '所选 Folio 规格与旧产品包装不一致，请先核对规格，原包装未修改')
  }
  const before = Object.fromEntries(names.map(name => [mapping[name]!, row[mapping[name]!] ?? null]))
  if (table === 'products') for (const column of ['box_weight_kg', 'package_unit', 'package_quantity', 'measure_unit']) before[column] = row[column] ?? null
  const metadata = { fields: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], origin: 'existing', pendingFields: binding.fields, expectedColumns: before }
  const fingerprint = JSON.stringify({ metadata, recordVersions: binding.recordVersions })
  if (prior) await client.query("update folio_source_bindings set field_bindings=$3::jsonb,record_versions=$4::jsonb,binding_fingerprint=$5,updated_at=now() where source_table=$1 and source_id=$2 and status='pending'", [table, sourceId, JSON.stringify(metadata), JSON.stringify(binding.recordVersions), fingerprint])
  else await client.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,created_by_auth_user_id,binding_fingerprint,status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,'pending')", [randomUUID(), table, sourceId, binding.folioRecordId, JSON.stringify(metadata), JSON.stringify(binding.recordVersions), actor, fingerprint])
  return { active: false, sourceId, fingerprint }
}
export async function activateExistingBinding(client: Client, table: Table, sourceId: string, fingerprint: string) {
  const result = await client.query<{ status: string; field_bindings: unknown; binding_fingerprint: string }>('select status,field_bindings,binding_fingerprint from folio_source_bindings where source_table=$1 and source_id=$2 for update', [table, sourceId])
  const stored = result.rows[0]
  if (!stored || !isExistingPending(stored) || stored.binding_fingerprint !== fingerprint) throw new HttpError(409, '关联请求已变化，请刷新后核对')
  const metadata = object(stored.field_bindings); const before = object(metadata.expectedColumns); const fields = object(metadata.pendingFields)
  const current = await client.query<Record<string, unknown>>(`select * from ${table} where id=$1 for update`, [sourceId])
  const row = current.rows[0]
  if (!row || Object.entries(before).some(([column, value]) => normalized(row[column]) !== normalized(value))) throw new HttpError(409, '旧资料在关联期间发生变化，未覆盖原资料，请刷新后重新核对')
  const mapping = columns[table] as Record<string, string>; const entries = Object.entries(fields)
  if (!entries.length || entries.some(([name, value]) => !Object.hasOwn(mapping, name) || value !== null && typeof value !== 'string')) throw new HttpError(409, '关联资料不完整，请重新核对')
  await client.query(`update ${table} set ${entries.map(([name], index) => `${mapping[name]}=$${index + 2}`).join(',')} where id=$1`, [sourceId, ...entries.map(([, value]) => value)])
  const activeMetadata = { fields: metadata.fields, recordLinks: metadata.recordLinks, origin: 'existing' }
  await client.query("update folio_source_bindings set status='active',field_bindings=$3::jsonb,updated_at=now() where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$4", [table, sourceId, JSON.stringify(activeMetadata), fingerprint])
}

export async function assertNoBlockingBinding(client: Client, table: Table, sourceId: string, message: string) {
  const result = await client.query<{ status: string; field_bindings: unknown }>('select status,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2', [table, sourceId])
  if (result.rows[0]?.status === 'pending' && !isExistingPending(result.rows[0])) throw new HttpError(400, message)
}
