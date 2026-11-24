import { localHttpOrigin } from '@trada/shared/runtimeTopology'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Router } from 'express'
import type { Pool, PoolClient } from 'pg'
import { HttpError } from './httpError.js'
import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import { canManageMasterData } from './domain.js'
import { hasRicherPermission } from './permissions.js'
import { describeSource, materializeSource, refreshPendingSource, assertPendingSourceSnapshot, type SourceRecord } from './automaticFolioDomain.js'

type Binding = { source_id: string; status: string; folio_record_id: string; field_bindings: { origin?: string; automaticSnapshot?: { fields: Record<string, string | null>; configuration: Record<string, unknown>; code?: string }; fields: Record<string, { recordId: string; fieldName: string }>; recordLinks: unknown[] }; binding_fingerprint: string | null }
export function createAutomaticFolioRoutes(options: { token?: string; baseUrl?: string; pool: Pick<Pool, 'connect'> }) {
  const internal = Router(), api = Router()
  const waiting = new Map<string, Promise<unknown>>()
  const baseUrl = options.baseUrl ?? (process.env.NODE_ENV === 'production' ? undefined : localHttpOrigin(8797))
  const app = 'richer'
  async function sql<T>(work: (client: PoolClient) => Promise<T>, transaction = false) {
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
  async function ensure(resource: string, id: string, version: number) {
    return exclusive(`${resource}:${id}`, async () => {
      const catalog = await folio(`/internal/consumers/${app}/catalog`) as unknown as { records: SourceRecord[]; mappings: Array<{ sourceTable: string; sourceRecordId: string; recordId: string; kind: string }> }
      if (!Array.isArray(catalog.records) || !Array.isArray(catalog.mappings)) throw new HttpError(503, 'Folio 目录无效')
      const record = catalog.records.find(row => row.id === id)
      if (!record || record.version !== version || record.availability !== 'available' || ['停用', '归档'].includes(String(record.fields['资料状态']))) throw new HttpError(409, 'Folio 资料版本或可用状态已变化')
      if (resource === 'parties' && record.kind === 'entities' && (record.fields['往来角色'] as string[] | undefined)?.includes('客户')) {
        const groups = record.fields['所属集团'] as string[] | undefined
        if (Array.isArray(groups) && groups.length === 1) {
          const group = catalog.records.find(row => row.id === groups[0] && row.kind === 'groups' && row.availability === 'available' && !['停用', '归档'].includes(String(row.fields['资料状态'])) && (row.fields['往来角色'] as string[] | undefined)?.includes('客户'))
          if (group) {
            try { await ensure('customer_groups', group.id, group.version) } catch { /* Best-effort prerequisite sync; describeSource will validate actual readiness. */ }
          }
        }
      }
      const staged = await sql(async client => {
        const description = await describeSource(client, catalog.records, resource, record, {}, catalog.mappings)
        const existing = (await client.query<Binding>('select * from folio_source_bindings where source_table=$1 and folio_record_id=$2 for update', [resource, id])).rows[0]
        const mapping = catalog.mappings.find(row => row.sourceTable === resource && row.recordId === id && row.kind === record.kind)
        // Historical registered sources retain their IDs, ownership and existing baseline.
        if (mapping && !existing) return { sourceId: mapping.sourceRecordId, active: true, businessReady: true, missingFields: [] as string[] }
        if (mapping && existing && mapping.sourceRecordId !== existing.source_id) throw new HttpError(409, '历史身份映射冲突，请核对旧资料')
        if (existing && existing.field_bindings.origin !== 'automatic') {
          if (existing.status !== 'active') throw new HttpError(409, '已有人工待登记资料，请由原维护人核对')
          return { sourceId: existing.source_id, active: true, businessReady: true, missingFields: [] as string[] }
        }
        const sourceId = existing?.source_id ?? `FOLIO-${createHash('sha256').update(`${app}:${resource}:${id}`).digest('hex').slice(0, 28)}`
        const intake = (await client.query('select * from folio_intake_sources where source_id=$1 for update', [sourceId])).rows[0]
        // Active local configuration is never reconstructed or overwritten on a retry.
        if (intake?.business_ready && existing?.status === 'active') return { sourceId, active: true, businessReady: true, missingFields: [] as string[] }
        const plan = intake ? await describeSource(client, catalog.records, resource, record, intake.configuration, catalog.mappings) : description
        if (existing && !isDeepStrictEqual(existing.field_bindings.fields, plan.fieldBindings)) throw new HttpError(409, '自动登记的共同身份已变化，请核对')
        const canonical = intake && (await client.query(`select id from ${resource} where id=$1 for update`, [sourceId])).rows[0]
        let code = existing?.field_bindings.automaticSnapshot?.code
        if (!plan.missingFields.length) {
          if (canonical) {
            const snapshot = existing?.field_bindings.automaticSnapshot
            if (existing?.status !== 'pending' || !snapshot) throw new HttpError(409, '来源已激活或缺少原初始化快照，请核对')
            await refreshPendingSource(client, resource, sourceId, plan, snapshot)
          } else code = await materializeSource(client, resource, sourceId, plan)
        }
        const metadata = { origin: 'automatic', fields: plan.fieldBindings, recordLinks: plan.recordLinks,
          automaticSnapshot: !plan.missingFields.length ? { fields: plan.fields, configuration: plan.configuration, ...(code === undefined ? {} : { code }) } : existing?.field_bindings.automaticSnapshot }
        const fingerprint = JSON.stringify({ fields: plan.fields, metadata, versions: plan.recordVersions })
        if (!existing) await client.query(`insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,binding_fingerprint,status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,'pending')`, [randomUUID(), resource, sourceId, id, JSON.stringify(metadata), JSON.stringify(plan.recordVersions), fingerprint])
        else await client.query("update folio_source_bindings set field_bindings=$3::jsonb,record_versions=$4::jsonb,binding_fingerprint=$5,status='pending',updated_at=now() where source_table=$1 and source_id=$2", [resource, sourceId, JSON.stringify(metadata), JSON.stringify(plan.recordVersions), fingerprint])
        await client.query(`insert into folio_intake_sources(source_id,source_table,fields,configuration,missing_fields,business_ready) values($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6)
          on conflict(source_id) do update set fields=excluded.fields,configuration=excluded.configuration,missing_fields=excluded.missing_fields,business_ready=excluded.business_ready,updated_at=now()`, [sourceId, resource, JSON.stringify(plan.fields), JSON.stringify(plan.configuration), JSON.stringify(plan.missingFields), !plan.missingFields.length])
        return { sourceId, active: false, businessReady: !plan.missingFields.length, missingFields: plan.missingFields, plan, fingerprint, snapshot: metadata.automaticSnapshot }
      }, true)
      if (!staged.active && staged.plan) {
        const receipt = await folio(`/internal/consumers/${app}/bindings`, { sourceTable: resource, sourceRecordId: staged.sourceId, fields: staged.plan.fields, fieldBindings: staged.plan.fieldBindings, recordLinks: staged.plan.recordLinks, recordVersions: staged.plan.recordVersions })
        if (receipt.registered !== true || receipt.sourceSystem !== app || receipt.sourceTable !== resource || receipt.sourceRecordId !== staged.sourceId) throw new HttpError(503, 'Folio 回执无效，资料仍待登记')
        await sql(async client => {
          const pending = await client.query("select source_id from folio_source_bindings where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$3 for update", [resource, staged.sourceId, staged.fingerprint])
          if (!pending.rowCount) throw new HttpError(409, '登记期间来源状态发生变化，请重试')
          if (!staged.plan!.missingFields.length) await assertPendingSourceSnapshot(client, resource, staged.sourceId, staged.snapshot!)
          const result = await client.query("update folio_source_bindings set status='active',updated_at=now() where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$3 returning source_id", [resource, staged.sourceId, staged.fingerprint])
          if (!result.rowCount) throw new HttpError(409, '登记期间资料发生变化，请重试')
        }, true)
      }
      return { app, resource, sourceTable: resource, sourceRecordId: staged.sourceId, folioRecordId: id, recordVersion: version, state: 'active', businessReady: staged.businessReady, missingFields: staged.missingFields }
    })
  }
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
  api.post('/folio-intake/ensure', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      const body = request.body
      const resource = typeof body?.resource === 'string' ? body.resource : ''
      if (!['customer_groups', 'own_entities', 'parties', 'products'].includes(resource)) throw new HttpError(400, '资料类型无效')
      if (resource === 'customer_groups' && !hasRicherPermission(actor, 'master_data.customer_groups.create')) throw new HttpError(403, '没有往来集团新增权限')
      if (resource === 'parties' && !hasRicherPermission(actor, 'master_data.parties.create')) throw new HttpError(403, '没有往来主体新增权限')
      if (resource === 'products' && !hasRicherPermission(actor, 'master_data.products.create')) throw new HttpError(403, '没有产品新增权限')
      if (resource === 'own_entities' && !canManageMasterData(actor)) throw new HttpError(403, '没有我方主体维护权限')
      if (!body || typeof body.folioRecordId !== 'string' || !body.folioRecordId.trim() || !Number.isSafeInteger(body.recordVersion) || body.recordVersion < 1) {
        throw new HttpError(400, 'Folio 接入请求无效')
      }
      response.json(await ensure(resource, body.folioRecordId.trim(), body.recordVersion))
    } catch (error) { next(error) }
  })
  api.get('/folio-intake', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      requireRicherActor(request)
      const records = await sql(async client => (await client.query(`select i.*,b.folio_record_id,b.status as registration_status,a.availability from folio_intake_sources i join folio_source_bindings b on b.source_id=i.source_id and b.source_table=i.source_table left join folio_source_availability a on a.source_table=i.source_table and a.source_id=i.source_id where i.business_ready=false order by i.created_at,i.source_id`)).rows)
      const visible = []
      for (const row of records) {
        
        visible.push({ sourceId: row.source_id, resource: row.source_table, folioRecordId: row.folio_record_id, fields: row.fields, missingFields: row.missing_fields, registrationStatus: row.registration_status, availability: row.availability ?? 'available' })
      }
      response.json({ records: visible })
    } catch (error) { next(error) }
  })
  api.post('/folio-intake/:resource/:sourceId/configuration', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const actor = requireRicherActor(request)
      if (!hasRicherPermission(actor, 'master_data.products.create')) throw new HttpError(403, '没有产品配置权限')
      await exclusive(`${request.params.resource}:configuration:${request.params.sourceId}`, () => sql(async client => {
        const row = (await client.query('select * from folio_intake_sources where source_table=$1 and source_id=$2 for update', [request.params.resource, request.params.sourceId])).rows[0]
        if (!row || row.business_ready) throw new HttpError(409, '资料已就绪或不存在，请在原业务配置入口维护')
        const configuration = request.body
        if (request.params.resource !== 'products' || !configuration || Object.keys(configuration).some(key => key !== 'categoryId') || typeof configuration.categoryId !== 'string') throw new HttpError(400, '仅支持配置真实产品品类')
        if (!(await client.query("select id from categories where id=$1 and status='active'", [configuration.categoryId])).rowCount) throw new HttpError(400, '请选择可用的品类')
        await client.query('update folio_intake_sources set configuration=$2::jsonb,updated_at=now() where source_id=$1', [request.params.sourceId, JSON.stringify(configuration)])
        await client.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), 'folio_intake.configured', actor.authUserId, row.source_table, row.source_id, JSON.stringify(configuration)])
      }, true))
      // Normal sync will validate current Folio versions and perform the same recoverable handshake.
      response.json({ saved: true, message: '业务配置已保存，应用同步后生效' })
    } catch (error) { next(error) }
  })
  return { internal, api }
}
