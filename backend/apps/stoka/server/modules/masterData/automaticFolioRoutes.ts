import { localHttpOrigin } from '@trada/shared/runtimeTopology'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Queryable } from '../../shared/types.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import { HttpError } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import type { Request } from 'express'
import { getCustomerScope, getEffectivePermissionKeys } from '../auth/permissions.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { describeSource, materializeSource, refreshPendingSource, type SourceRecord } from './automaticFolioDomain.js'
import { reconcileFolioProductBinding } from './folioProductBindings.js'

type Binding = { source_id: string; status: string; folio_record_id: string; field_bindings: { origin?: string; automaticSnapshot?: { fields: Record<string, string | null>; configuration: Record<string, unknown> }; fields: Record<string, { recordId: string; fieldName: string }>; recordLinks: unknown[] }; binding_fingerprint: string | null }
export function createAutomaticFolioRoutes(options: { token?: string; baseUrl?: string; pool: Queryable }) {
  const internal = createMutationAwareRouter(), api = createMutationAwareRouter()
  const waiting = new Map<string, Promise<unknown>>()
  const baseUrl = options.baseUrl ?? (process.env.NODE_ENV === 'production' ? undefined : localHttpOrigin(8797))
  const app = 'stoka'
  async function sql<T>(work: (client: Queryable) => Promise<T>, transaction = false) {
    if (!isTransactionCapablePool(options.pool)) throw new HttpError(503, '自动接入需要事务连接')
    const client = await options.pool.connect()
    try { if (transaction) await client.query('begin'); const result = await work(client); if (transaction) await client.query('commit'); return result }
    catch (error) { if (transaction) await client.query('rollback'); throw error } finally { client.release() }
  }
  async function exclusive<T>(key: string, work: () => Promise<T>) {
    const previous = waiting.get(key) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(work)
    waiting.set(key, current)
    try { return await current } finally { if (waiting.get(key) === current) waiting.delete(key) }
  }
  function authenticate(provided?: string) {
    const left = Buffer.from(provided ?? ''), right = Buffer.from(options.token ?? '')
    if (!left.length || left.length !== right.length || !timingSafeEqual(left, right)) throw new HttpError(401, 'Folio 服务认证失败')
  }
  async function folio(path: string, body?: unknown) {
    if (!baseUrl || !options.token) throw new HttpError(503, 'Folio 资料中心尚未配置')
    const base = new URL(baseUrl)
    if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', 'host.docker.internal'].includes(base.hostname))) || base.username || base.password || base.search || base.hash) throw new HttpError(503, 'Folio 地址无效')
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15000),
      method: body === undefined ? 'GET' : 'POST', headers: { 'x-folio-service-token': options.token, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    if (!response.ok) throw new HttpError(503, 'Folio 登记或目录读取失败，请重试')
    const result = await response.json()
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new HttpError(503, 'Folio 响应格式无效')
    return result as Record<string, unknown>
  }
  // 库存仓须先在 Stoka 明确建立业务仓库并绑定 Folio；自动候选登记不代表库存用途。
  async function inventoryLocations() {
    const catalog = await folio(`/internal/consumers/${app}/catalog`) as unknown as { mappings: Array<{ sourceTable: string; sourceRecordId: string; recordId: string }> }
    if (!Array.isArray(catalog.mappings)) throw new HttpError(503, 'Folio 目录无效')
    const warehouses = await sql(async client => (await client.query("select id from warehouses where warehouse_type='星双耀港口大仓'")).rows)
    return new Set(catalog.mappings.filter(mapping => mapping.sourceTable === 'warehouses' && warehouses.some(row => row.id === mapping.sourceRecordId)).map(mapping => mapping.recordId))
  }
  async function ensure(resource: string, id: string, version: number) {
    return exclusive(`${resource}:${id}`, async () => {
      const catalog = await folio(`/internal/consumers/${app}/catalog`) as unknown as { records: SourceRecord[]; mappings: Array<{ sourceTable: string; sourceRecordId: string; recordId: string; kind: string }> }
      if (!Array.isArray(catalog.records) || !Array.isArray(catalog.mappings)) throw new HttpError(503, 'Folio 目录无效')
      const record = catalog.records.find(row => row.id === id)
      if (!record || record.version !== version || record.availability !== 'available' || ['停用', '归档'].includes(String(record.fields['资料状态']))) throw new HttpError(409, 'Folio 资料版本或可用状态已变化')
      if (resource === 'warehouses' && !(await inventoryLocations()).has(id)) throw new HttpError(409, '此地点未登记为 Stoka 库存仓，请保留客户收货地点的原用途')
      const staged = await sql(async client => {
        const description = await describeSource(client, catalog.records, resource, record, {})
        const mapping = catalog.mappings.find(row => row.sourceTable === resource && row.recordId === id && row.kind === record.kind)
        if (resource === 'products' && record.kind === 'products') await reconcileFolioProductBinding(client, record, mapping?.sourceRecordId)
        const existing = (await client.query<Binding>('select * from folio_source_bindings where source_table=$1 and folio_record_id=$2 for update', [resource, id])).rows[0]
        // Historical registered sources retain their IDs, ownership and existing baseline.
        if (mapping && !existing) return { sourceId: mapping.sourceRecordId, active: true }
        if (mapping && existing && mapping.sourceRecordId !== existing.source_id) throw new HttpError(409, '历史身份映射冲突，请核对旧资料')
        if (existing && existing.field_bindings.origin !== 'automatic') {
          if (existing.status !== 'active') throw new HttpError(409, '已有人工待登记资料，请由原维护人核对')
          return { sourceId: existing.source_id, active: true }
        }
        const sourceId = existing?.source_id ?? `FOLIO-${createHash('sha256').update(`${app}:${resource}:${id}`).digest('hex').slice(0, 28)}`
        const intake = (await client.query('select * from folio_intake_sources where source_id=$1 for update', [sourceId])).rows[0]
        // Active local configuration is never reconstructed or overwritten on a retry.
        if (intake?.business_ready && existing?.status === 'active') return { sourceId, active: true }
        const plan = intake ? await describeSource(client, catalog.records, resource, record, intake.configuration) : description
        if (existing && !isDeepStrictEqual(existing.field_bindings.fields, plan.fieldBindings)) throw new HttpError(409, '自动登记的共同身份已变化，请核对')
        const canonical = intake && (await client.query(`select id from ${resource} where id=$1 for update`, [sourceId])).rows[0]
        if (!plan.missingFields.length) {
          if (canonical) await refreshPendingSource(client, resource, sourceId, plan, existing?.field_bindings.automaticSnapshot ?? { fields: intake.fields, configuration: intake.configuration })
          else await materializeSource(client, resource, sourceId, plan)
        }
        const metadata = { origin: 'automatic', fields: plan.fieldBindings, recordLinks: plan.recordLinks,
          automaticSnapshot: !plan.missingFields.length ? { fields: plan.fields, configuration: plan.configuration } : existing?.field_bindings.automaticSnapshot }
        const fingerprint = JSON.stringify({ fields: plan.fields, metadata, versions: plan.recordVersions })
        if (!existing) await client.query(`insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,binding_fingerprint,status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,'pending')`, [randomUUID(), resource, sourceId, id, JSON.stringify(metadata), JSON.stringify(plan.recordVersions), fingerprint])
        else await client.query("update folio_source_bindings set field_bindings=$3::jsonb,record_versions=$4::jsonb,binding_fingerprint=$5,status='pending',updated_at=now() where source_table=$1 and source_id=$2", [resource, sourceId, JSON.stringify(metadata), JSON.stringify(plan.recordVersions), fingerprint])
        await client.query(`insert into folio_intake_sources(source_id,source_table,fields,configuration,missing_fields,business_ready) values($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6)
          on conflict(source_id) do update set fields=excluded.fields,missing_fields=excluded.missing_fields,business_ready=excluded.business_ready,updated_at=now()`, [sourceId, resource, JSON.stringify(plan.fields), JSON.stringify(intake?.configuration ?? {}), JSON.stringify(plan.missingFields), !plan.missingFields.length])
        return { sourceId, active: false, plan, fingerprint }
      }, true)
      if (!staged.active && staged.plan) {
        const receipt = await folio(`/internal/consumers/${app}/bindings`, { sourceTable: resource, sourceRecordId: staged.sourceId, fields: staged.plan.fields, fieldBindings: staged.plan.fieldBindings, recordLinks: staged.plan.recordLinks, recordVersions: staged.plan.recordVersions })
        if (receipt.registered !== true || receipt.sourceSystem !== app || receipt.sourceTable !== resource || receipt.sourceRecordId !== staged.sourceId) throw new HttpError(503, 'Folio 回执无效，资料仍待登记')
        await sql(async client => {
          const result = await client.query("update folio_source_bindings set status='active',updated_at=now() where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$3 returning source_id", [resource, staged.sourceId, staged.fingerprint])
          if (!result.rowCount) throw new HttpError(409, '登记期间资料发生变化，请重试')
        })
      }
      return { app, resource, sourceTable: resource, sourceRecordId: staged.sourceId, folioRecordId: id, recordVersion: version, state: 'active' }
    })
  }
  internal.get('/inventory-locations', async (request, response, next) => {
    try {
      authenticate(request.get('x-folio-service-token'))
      response.json({ recordIds: [...await inventoryLocations()] })
    } catch (error) { next(error) }
  })
  internal.post('/ensure/:resource', async (request, response, next) => {
    try {
      authenticate(request.get('x-folio-service-token'))
      const body = request.body
      if (!body || typeof body.folioRecordId !== 'string' || !Number.isSafeInteger(body.recordVersion) || body.recordVersion < 1 || Object.keys(body).some(key => !['folioRecordId', 'recordVersion'].includes(key))) throw new HttpError(400, 'Folio 接入请求无效')
      response.json(await ensure(String(request.params.resource), body.folioRecordId, body.recordVersion))
    } catch (error) { next(error) }
  })
  // Staged identities have the same authenticated projection contract as materialized sources.
  internal.get('/projections/:resource/:sourceId', async (request, response, next) => {
    try {
      authenticate(request.get('x-folio-service-token'))
      const row = await sql(async client => (await client.query(`select i.*,b.status,b.folio_record_id,b.field_bindings from folio_intake_sources i join folio_source_bindings b on b.source_id=i.source_id and b.source_table=i.source_table where i.source_table=$1 and i.source_id=$2`, [request.params.resource, request.params.sourceId])).rows[0])
      if (!row || row.business_ready) { next(); return }
      const fields = row.field_bindings.fields
      response.json({ app, collection: request.params.resource, sourceId: request.params.sourceId, fields: row.fields, recordLinks: row.field_bindings.recordLinks, businessReady: false, missingFields: row.missing_fields,
        registeredBinding: { status: row.status, folioRecordId: row.folio_record_id, fieldRecords: Object.fromEntries(Object.entries(fields as Record<string, { recordId: string }>).map(([name, value]) => [name, value.recordId])), fieldNames: Object.fromEntries(Object.entries(fields as Record<string, { fieldName: string }>).map(([name, value]) => [name, value.fieldName])), recordLinks: row.field_bindings.recordLinks } })
    } catch (error) { next(error) }
  })
  internal.put('/projections/:resource/:sourceId', async (request, response, next) => {
    try {
      authenticate(request.get('x-folio-service-token'))
      const handled = await sql(async client => {
        const row = (await client.query(`select i.*,b.status,b.folio_record_id,b.field_bindings from folio_intake_sources i join folio_source_bindings b on b.source_id=i.source_id and b.source_table=i.source_table where i.source_table=$1 and i.source_id=$2 for update`, [request.params.resource, request.params.sourceId])).rows[0]
        if (!row || row.business_ready) return false
        const body = request.body, names = Object.keys(body?.fields ?? {})
        if (row.status !== 'active' || body.app !== app || body.folioRecordId !== row.folio_record_id || !names.length || Object.keys(body).some(key => !['app','folioRecordId','fields','expected','fieldRecords'].includes(key)) || Object.keys(body.expected ?? {}).length !== names.length || Object.keys(body.fieldRecords ?? {}).length !== names.length || names.some(name => !row.field_bindings.fields[name] || body.fieldRecords?.[name] !== row.field_bindings.fields[name].recordId || !isDeepStrictEqual(row.fields[name], body.expected?.[name]) || (body.fields[name] !== null && typeof body.fields[name] !== 'string'))) throw new HttpError(409, 'Folio 共同字段或比较基线无效')
        await client.query('update folio_intake_sources set fields=$2::jsonb,updated_at=now() where source_id=$1', [request.params.sourceId, JSON.stringify({ ...row.fields, ...body.fields })])
        return true
      }, true)
      if (!handled) { next(); return }
      response.json({ app, collection: request.params.resource, sourceId: request.params.sourceId, folioRecordId: request.body.folioRecordId })
    } catch (error) { next(error) }
  })
  api.get('/folio-intake', async (request: Request, response, next) => {
    try {
      if (!request.currentUser) throw new HttpError(401, '请先登录')
      const records = await sql(async client => (await client.query(`select i.*,b.folio_record_id,b.status as registration_status,a.availability from folio_intake_sources i join folio_source_bindings b on b.source_id=i.source_id and b.source_table=i.source_table left join folio_source_availability a on a.source_table=i.source_table and a.source_id=i.source_id where i.business_ready=false order by i.created_at,i.source_id`)).rows)
      const eligibleWarehouses = records.some(row => row.source_table === 'warehouses') ? await inventoryLocations() : new Set<string>()
      const visible = []
      for (const row of records) {
        if (row.source_table === 'warehouses' && !eligibleWarehouses.has(row.folio_record_id)) continue
        if (row.source_table === 'customers') {
          const keys = await getEffectivePermissionKeys(request.pool, request.currentUser)
          if (!(['workbench.full_matrix.read','entry.demands.read','entry.outbound_registration.read','config.customer_workbench.read'] as const).some(key => keys.includes(key))) continue
          const scope = await getCustomerScope(request.pool, request.currentUser!)
          if (scope.restricted && !scope.customerIds.includes(row.source_id)) continue
        }
        visible.push({ sourceId: row.source_id, resource: row.source_table, folioRecordId: row.folio_record_id, fields: row.fields, missingFields: row.missing_fields, registrationStatus: row.registration_status, availability: row.availability ?? 'available' })
      }
      response.json({ records: visible })
    } catch (error) { next(error) }
  })
  api.post('/folio-intake/:resource/:sourceId/configuration', async (request: Request, response, next) => {
    try {
      if (!request.currentUser) throw new HttpError(401, '请先登录')
      if (!(await getEffectivePermissionKeys(request.pool, request.currentUser)).includes('config.master_data.write')) throw new HttpError(403, '没有资料配置权限')
      if (request.params.resource === 'warehouses') {
        const binding = await sql(async client => (await client.query('select folio_record_id from folio_source_bindings where source_table=$1 and source_id=$2', ['warehouses', request.params.sourceId])).rows[0])
        if (!binding || !(await inventoryLocations()).has(binding.folio_record_id)) throw new HttpError(409, '此地点未登记为 Stoka 库存仓，不能配置为库存仓候选')
      }
      await exclusive(`${request.params.resource}:configuration:${request.params.sourceId}`, () => sql(async client => {
        const row = (await client.query('select * from folio_intake_sources where source_table=$1 and source_id=$2 for update', [request.params.resource, request.params.sourceId])).rows[0]
        if (!row || row.business_ready) throw new HttpError(409, '资料已就绪或不存在，请在原业务配置入口维护')
        const configuration = request.body
        if (request.params.resource !== 'warehouses' || !configuration || Object.keys(configuration).some(key => !['portName','warehouseType'].includes(key)) || ['portName','warehouseType'].some(key => typeof configuration[key] !== 'string' || !configuration[key].trim() || configuration[key].length > 50)) throw new HttpError(400, '请填写真实港口和仓库类型；产品净重请在 Folio 维护')
        await client.query('update folio_intake_sources set configuration=$2::jsonb,updated_at=now() where source_id=$1', [request.params.sourceId, JSON.stringify(configuration)])
        await logOperation(client, { userId: request.currentUser!.id, actionType: 'configure', objectType: 'folio_intake', objectId: row.source_id, newValue: configuration })
      }, true))
      // Normal sync will validate current Folio versions and perform the same recoverable handshake.
      response.json({ saved: true, message: '业务配置已保存，应用同步后生效' })
    } catch (error) { next(error) }
  })
  return { internal, api, readCatalog: () => folio(`/internal/consumers/${app}/catalog`) }
}
