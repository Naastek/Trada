import { stageExistingBinding, activateExistingBinding } from './folioExistingBinding.js'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { authenticatePassAuthModuleRequest } from '@trada/backend-kit/passauthRequest'
import { localHttpOrigin } from '@trada/shared/runtimeTopology'
import type { Pool, PoolClient } from 'pg'

import { requireRicherActor, type RicherAuthenticatedRequest, type RicherAuthOptions } from './auth.js'
import type { RicherBusinessRepository } from './businessRepository.js'
import { canManageMasterData } from './domain.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission } from './permissions.js'

const sourceFields = {
  customer_groups: ['name'], own_entities: ['name', 'shortName', 'taxId'], parties: ['name', 'taxId'], products: ['name', 'specification'],
} as const
type SourceTable = keyof typeof sourceFields
type FolioRecord = { id: string; kind: string; fields: Record<string, unknown>; version: number; availability: string; legacySkuRecordIds?: string[] }

function object(value: unknown, label: string): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${label}无效`); return value as Record<string, unknown> }
function text(value: unknown, label: string, required = true) { if (value === undefined || value === null || value === '') { if (!required) return undefined; throw new HttpError(400, `${label}不能为空`) }; if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label}格式无效`); return value.trim() }
function table(value: unknown): SourceTable { if (!Object.hasOwn(sourceFields, String(value))) throw new HttpError(400, '资料类型无效'); return String(value) as SourceTable }
// A retry may refresh evidence versions, never the pending source's fields,
// identity links or local business settings. Folio revalidates these versions
// and reads the existing source back before acknowledging registration.
function canResumePendingBinding(savedFingerprint: string | null, fingerprint: string): boolean {
  if (!savedFingerprint) return false
  try {
    const saved = object(JSON.parse(savedFingerprint), '待登记配置')
    const current = object(JSON.parse(fingerprint), '待登记配置')
    const previousVersions = object(saved.recordVersions, '资料版本')
    const currentVersions = object(current.recordVersions, '资料版本')
    const ids = Object.keys(previousVersions)
    if (!ids.length || !isDeepStrictEqual(ids.sort(), Object.keys(currentVersions).sort())) return false
    if (ids.some(id => !Number.isSafeInteger(previousVersions[id]) || Number(previousVersions[id]) < 1
      || !Number.isSafeInteger(currentVersions[id]) || Number(currentVersions[id]) < Number(previousVersions[id]))) return false
    return isDeepStrictEqual({ ...saved, recordVersions: currentVersions }, current)
  } catch { return false }
}

function folioBaseUrl(value: string | undefined) {
  if (!value?.trim()) return null
  let url: URL; try { url = new URL(value) } catch { throw new Error('FOLIO_API_BASE_URL 无效') }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('FOLIO_API_BASE_URL 必须是无认证、无查询参数的 HTTPS 地址，或明确本地 HTTP 地址')
  return url.toString().replace(/\/$/, '')
}
async function folioRequest(baseUrl: string | null, token: string | undefined, path: string, init?: RequestInit) {
  if (!baseUrl || !token) throw new HttpError(503, 'Folio 资料中心尚未配置')
  let response: Response
  try { response = await fetch(`${baseUrl}${path}`, { ...init, redirect: 'error', headers: { accept: 'application/json', 'x-folio-service-token': token, ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers } }) }
  catch { throw new HttpError(503, 'Folio 资料中心暂不可用') }
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new HttpError(response.status === 401 || response.status === 403 ? 503 : response.status, body && typeof body === 'object' && 'message' in body ? String(body.message) : 'Folio 资料中心请求失败')
  return body
}
function record(records: FolioRecord[], id: string, kind: string) { const found = records.find(row => row.id === id); if (!found || found.kind !== kind || found.availability !== 'available' || ['停用', '归档'].includes(String(found.fields['资料状态']))) throw new HttpError(409, '所选 Folio 资料不存在、已归档或不可用于当前配置'); return found }
function includesOption(value: unknown, option: string) { return Array.isArray(value) && value.includes(option) }
function fieldsFor(sourceTable: SourceTable, records: FolioRecord[], body: Record<string, unknown>) {
  const config = object(body.configuration ?? {}, '业务配置')
  if (sourceTable === 'customer_groups') {
    const group = record(records, text(body.folioRecordId, 'Folio 资料 ID')!, 'groups')
    if (!includesOption(group.fields['往来角色'], '客户')) throw new HttpError(409, 'Folio 往来集团未标记为客户，不能配置 Richer 客户集团')
    return { folioRecordId: group.id, fields: { name: text(group.fields['集团名称'], 'Folio 集团名称')! }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version }, configuration: config }
  }
  if (sourceTable === 'own_entities' || sourceTable === 'parties') {
    const entity = record(records, text(body.folioRecordId, 'Folio 资料 ID')!, 'entities')
    if (!includesOption(entity.fields['主体用途'], sourceTable === 'own_entities' ? '我方主体' : '往来主体')) throw new HttpError(409, sourceTable === 'own_entities' ? 'Folio 主体未标记为我方主体' : 'Folio 主体未标记为往来主体')
    const fields = sourceTable === 'own_entities'
      ? { name: text(entity.fields['全名'], 'Folio 主体全名')!, shortName: text(entity.fields['简称'], 'Folio 主体简称', false) ?? null, taxId: text(entity.fields['税号'], 'Folio 主体税号', false) ?? null }
      : { name: text(entity.fields['全名'], 'Folio 主体全名')!, taxId: text(entity.fields['税号'], 'Folio 主体税号', false) ?? null }
    const fieldBindings = sourceTable === 'own_entities'
      ? { name: { recordId: entity.id, fieldName: '全名' }, shortName: { recordId: entity.id, fieldName: '简称' }, taxId: { recordId: entity.id, fieldName: '税号' } }
      : { name: { recordId: entity.id, fieldName: '全名' }, taxId: { recordId: entity.id, fieldName: '税号' } }
    return { folioRecordId: entity.id, fields, fieldBindings, recordVersions: { [entity.id]: entity.version }, configuration: config }
  }
  const product = record(records, text(body.folioRecordId, 'Folio 产品 ID')!, 'products')
  if (Object.hasOwn(product.fields, '产品全名')) {
    text(product.fields['产品全名'], 'Folio 产品全名')
    const legacySkuId = text(body.folioSkuRecordId, 'Folio 产品规格 ID', false)
    if (legacySkuId && (!Array.isArray(product.legacySkuRecordIds) || !product.legacySkuRecordIds.includes(legacySkuId))) throw new HttpError(409, '所选产品规格不属于该 Folio 产品')
    return {
      folioRecordId: product.id,
      fields: {
        name: text(product.fields['产品名称'], 'Folio 产品名称')!,
        specification: text(product.fields['规格名称'], 'Folio 产品规格')!,
      },
      fieldBindings: {
        name: { recordId: product.id, fieldName: '产品名称' },
        specification: { recordId: product.id, fieldName: '规格名称' },
      },
      recordVersions: { [product.id]: product.version },
      configuration: config,
    }
  }
  const sku = record(records, text(body.folioSkuRecordId, 'Folio 产品规格 ID')!, 'skus')
  if (!Array.isArray(sku.fields['所属产品']) || sku.fields['所属产品'].length !== 1 || sku.fields['所属产品'][0] !== product.id) throw new HttpError(409, '所选产品规格不属于该 Folio 产品')
  return { folioRecordId: sku.id, fields: { name: text(product.fields['产品名称'], 'Folio 产品名称')!, specification: text(sku.fields['规格名称'], 'Folio 产品规格')! }, fieldBindings: { name: { recordId: product.id, fieldName: '产品名称' }, specification: { recordId: sku.id, fieldName: '规格名称' } }, recordLinks: [{ recordId: sku.id, kind: 'skus' }], recordVersions: { [product.id]: product.version, [sku.id]: sku.version }, configuration: config }
}
function partyRoles(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.some(role => role !== 'customer' && role !== 'supplier' && role !== 'carrier')) throw new HttpError(400, '往来角色至少选择一项有效角色')
  return [...new Set(value)] as Array<'customer' | 'supplier' | 'carrier'>
}
async function createSource(repository: RicherBusinessRepository, sourceTable: SourceTable, fields: Record<string, string | null | undefined>, config: Record<string, unknown>, actor: ReturnType<typeof requireRicherActor>) {
  if (sourceTable === 'customer_groups') return repository.createCustomerGroup({ name: String(fields.name) }, actor)
  if (sourceTable === 'own_entities') return repository.createOwnEntity({ name: String(fields.name), shortName: fields.shortName ?? undefined, taxId: fields.taxId ?? undefined }, actor)
  if (sourceTable === 'parties') return repository.createParty({ name: String(fields.name), taxId: fields.taxId ?? undefined, customerGroupId: text(config.customerGroupId, '客户集团', false), roles: partyRoles(config.roles), contactName: text(config.contactName, '联系人', false), contactPhone: text(config.contactPhone, '联系电话', false) }, actor)
  return repository.createProduct({ name: String(fields.name), specification: fields.specification ?? undefined, categoryId: text(config.categoryId, '品类')! }, actor)
}

export function createFolioBindingRoutes(options: {
  token: string | undefined; baseUrl: string | undefined; pool: Pick<Pool, 'connect'>; repositoryForTransaction: (client: PoolClient) => RicherBusinessRepository; auth: RicherAuthOptions
}) {
  const router = Router(); const baseUrl = folioBaseUrl(options.baseUrl ?? (process.env.NODE_ENV === 'production' ? undefined : localHttpOrigin(8797)))
  async function requireFolioGrant(request: RicherAuthenticatedRequest) {
    const actor = requireRicherActor(request)
    const access = await authenticatePassAuthModuleRequest({ cookieHeader: request.headers.cookie, moduleKey: 'folio', appLabel: 'Folio 资料中心', platformAuthMode: options.auth.platformAuthMode, platformAuthVerifyUrl: options.auth.platformAuthVerifyUrl, platformSessionCookieName: options.auth.platformSessionCookieName, verifyPlatformAccess: options.auth.verifyPlatformAccess, createHttpError: (status, message) => new HttpError(status, message) })
    if (access.accountId !== actor.authUserId) throw new HttpError(403, 'Folio 授权身份不匹配')
  }
  async function catalog() {
    const payload = object(await folioRequest(baseUrl, options.token, '/internal/consumers/richer/catalog'), 'Folio 资料目录')
    if (!Array.isArray(payload.records)) throw new HttpError(503, 'Folio 资料目录响应无效')
    return { payload, records: payload.records as FolioRecord[], mappings: Array.isArray(payload.mappings) ? payload.mappings as Array<{ sourceTable?: unknown; sourceRecordId?: unknown; recordId?: unknown }> : [] }
  }
  function authorize(request: RicherAuthenticatedRequest, sourceTable: SourceTable) {
    const actor = requireRicherActor(request)
    if (sourceTable === 'customer_groups' || sourceTable === 'parties' || sourceTable === 'products') {
      const key = `master_data.${sourceTable === 'customer_groups' ? 'customer_groups' : sourceTable}.create` as 'master_data.customer_groups.create' | 'master_data.parties.create' | 'master_data.products.create'
      if (!hasRicherPermission(actor, key)) throw new HttpError(403, '没有 Richer 资料配置权限')
    } else if (!canManageMasterData(actor)) throw new HttpError(403, '没有 Richer 基础资料维护权限')
    return actor
  }
  router.get('/folio-catalog', async (request: RicherAuthenticatedRequest, response, next) => { try { const sourceTable = table(request.query.sourceTable); authorize(request, sourceTable); await requireFolioGrant(request); response.json((await catalog()).payload) } catch (error) { next(error) } })
  router.post('/folio-existing-bindings', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const sourceTable = table(request.body?.sourceTable); const actor = authorize(request, sourceTable)
      if (!canManageMasterData(actor)) throw new HttpError(403, '没有旧资料关联权限')
      await requireFolioGrant(request)
      const body = object(request.body, '关联请求'); const sourceId = text(body.sourceRecordId, '旧资料')!
      if (body.configuration !== undefined) throw new HttpError(400, '请在业务资料入口修改本地配置')
      const current = await catalog(); const binding = fieldsFor(sourceTable, current.records, body)
      if (current.mappings.some(mapping => mapping.sourceTable === sourceTable && (mapping.recordId === binding.folioRecordId && mapping.sourceRecordId !== sourceId || mapping.sourceRecordId === sourceId && typeof mapping.recordId === 'string' && !Object.hasOwn(binding.recordVersions, mapping.recordId)))) throw new HttpError(409, '旧资料或所选 Folio 档案已有其他关联，请先核对')
      const transaction = async <T>(action: (client: PoolClient) => Promise<T>) => {
        const client = await options.pool.connect()
        try { await client.query('begin'); const result = await action(client); await client.query('commit'); return result }
        catch (error) { await client.query('rollback'); throw error }
        finally { client.release() }
      }
      const stage = await transaction(client => stageExistingBinding(client, sourceTable, sourceId, binding, body, actor.authUserId))
      if (!stage.active) {
        const receipt = object(await folioRequest(baseUrl, options.token, '/internal/consumers/richer/bindings', { method: 'POST', body: JSON.stringify({ sourceTable, sourceRecordId: sourceId, fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], recordVersions: binding.recordVersions }) }), 'Folio 关联回执')
        if (receipt.registered !== true || receipt.sourceSystem !== 'richer' || receipt.sourceTable !== sourceTable || receipt.sourceRecordId !== sourceId) throw new HttpError(503, '关联结果待核对，旧资料仍可使用，请重试')
        await transaction(client => activateExistingBinding(client, sourceTable, sourceId, stage.fingerprint))
      }
      response.json({ sourceId, sourceTable, status: 'active' })
    } catch (error) { next(error) }
  })
  router.post('/folio-bindings', async (request: RicherAuthenticatedRequest, response, next) => {
    try {
      const sourceTable = table(request.body?.sourceTable); const actor = authorize(request, sourceTable); await requireFolioGrant(request)
      const folioCatalog = await catalog(); const binding = fieldsFor(sourceTable, folioCatalog.records, object(request.body, '绑定请求'))
      const fingerprint = JSON.stringify({ fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], configuration: binding.configuration, recordVersions: binding.recordVersions })
      const client = await options.pool.connect()
      let sourceId: string; let created = false; let expectedFingerprint = fingerprint
      try {
        await client.query('begin'); await client.query("set local statement_timeout='10s'")
        const existing = await client.query<{ source_id: string; status: string; created_by_auth_user_id: string | null; binding_fingerprint: string | null }>('select source_id, status, created_by_auth_user_id, binding_fingerprint from folio_source_bindings where source_table=$1 and folio_record_id=$2 for update', [sourceTable, binding.folioRecordId])
        const mapped = folioCatalog.mappings.find((mapping) => mapping.sourceTable === sourceTable && mapping.recordId === binding.folioRecordId)
        if (mapped && (!existing.rows[0] || mapped.sourceRecordId !== existing.rows[0].source_id)) throw new HttpError(409, '该 Folio 资料已接入既有 Richer 资料，请先核对原资料，不能重复配置')
        if (existing.rows[0]) {
          sourceId = existing.rows[0].source_id
          // An active binding is a shared stable identity. Reusing it must not
          // depend on the user who first registered it, and it must never
          // rewrite the original Richer-only configuration.
          if (existing.rows[0].status === 'active') created = false
          else {
            if (existing.rows[0].created_by_auth_user_id && existing.rows[0].created_by_auth_user_id !== actor.authUserId) throw new HttpError(403, '该 Folio 资料正由另一位用户配置')
            if (!canResumePendingBinding(existing.rows[0].binding_fingerprint, fingerprint)) throw new HttpError(409, '该 Folio 资料已有不同的待登记配置，请重新核对')
            expectedFingerprint = existing.rows[0].binding_fingerprint!
            created = true
          }
        }
        else {
          if (sourceTable === 'parties' && partyRoles(binding.configuration.roles).includes('customer')) {
            const customerGroupId = text(binding.configuration.customerGroupId, '客户集团')!
            const validGroup = await client.query("select 1 from customer_groups where id=$1 and status='active' and not exists(select 1 from folio_source_bindings where source_table='customer_groups' and source_id=$1 and status='pending' and coalesce(field_bindings->>'origin','')<>'existing') and not exists(select 1 from folio_source_availability where source_table='customer_groups' and source_id=$1 and availability='archived') for update", [customerGroupId])
            if (!validGroup.rowCount) throw new HttpError(409, '客户往来单位必须选择可用的 Folio 客户集团')
          }
          const source = await createSource(options.repositoryForTransaction(client), sourceTable, binding.fields, binding.configuration, actor); sourceId = source.id; created = true
          await client.query(`insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,created_by_auth_user_id,binding_fingerprint,status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,'pending')`, [randomUUID(), sourceTable, sourceId, binding.folioRecordId, JSON.stringify({ fields: binding.fieldBindings, recordLinks: binding.recordLinks ?? [] }), JSON.stringify(binding.recordVersions), actor.authUserId, fingerprint])
        }
        await client.query('commit')
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
      if (!created) { response.json({ sourceTable, sourceId, status: 'active', registration: { registered: true, replayed: true } }); return }
      const registration = object(await folioRequest(baseUrl, options.token, '/internal/consumers/richer/bindings', { method: 'POST', body: JSON.stringify({ sourceTable, sourceRecordId: sourceId!, fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], recordVersions: binding.recordVersions }) }), 'Folio 绑定回执')
      if (registration.registered !== true || registration.sourceSystem !== 'richer' || registration.sourceTable !== sourceTable || registration.sourceRecordId !== sourceId) throw new HttpError(503, 'Folio 绑定回执无效，本地资料仍待登记')
      await options.pool.connect().then(async client => { try { const activated = await client.query<{ source_id: string }>("update folio_source_bindings set status='active',record_versions=$3::jsonb,binding_fingerprint=$4,updated_at=now() where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$5 returning source_id", [sourceTable, sourceId!, JSON.stringify(binding.recordVersions), fingerprint, expectedFingerprint]); if (!activated.rows[0]) throw new HttpError(409, '本地待登记资料状态已变化，请重新核对') } finally { client.release() } })
      response.status(created ? 201 : 200).json({ sourceTable, sourceId, status: 'active', registration })
    } catch (error) { next(error) }
  })
  return router
}
