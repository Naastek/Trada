import { stageExistingBinding, activateExistingBinding } from './folioExistingBinding.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { isDeepStrictEqual } from 'node:util'
import { createId } from '../../shared/ids.js'
import { HttpError } from '../../shared/errors.js'
import { authenticatePassAuthModuleRequest } from '@trada/backend-kit/passauthRequest'
import type { PlatformAuthMode, VerifyPlatformModuleAccess } from '@trada/shared/moduleAccess'
import { localHttpOrigin } from '@trada/shared/runtimeTopology'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { assertCanAccessCustomer, getEffectivePermissionKeys, requireAuth } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { createCustomer, createProduct, createWarehouse } from './masterDataService.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { folioProductPackaging } from './folioProduct.js'
import { reconcileFolioProductBinding } from './folioProductBindings.js'
import type { SourceRecord } from './automaticFolioDomain.js'

const sourceFields = { products: ['productName'], customers: ['customerName'], warehouses: ['warehouseName'] } as const
type SourceTable = keyof typeof sourceFields
type FolioRecord = SourceRecord

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${label}无效`)
  return value as Record<string, unknown>
}
function optionalObject(value: unknown, label: string): Record<string, unknown> {
  return value === undefined ? {} : object(value, label)
}
function text(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label}不能为空`)
  return value.trim()
}
function sourceTable(value: unknown): SourceTable {
  const table = String(value ?? '') as SourceTable
  if (!Object.hasOwn(sourceFields, table)) throw new HttpError(400, '资料类型无效')
  return table
}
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
  let url: URL
  try { url = new URL(value) } catch { throw new Error('FOLIO_API_BASE_URL 无效') }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('FOLIO_API_BASE_URL 必须是无认证、无查询参数的 HTTPS 地址，或明确本地 HTTP 地址')
  return url.toString().replace(/\/$/, '')
}
async function folioRequest(baseUrl: string | null, token: string | undefined, path: string, init?: RequestInit) {
  if (!baseUrl || !token) throw new HttpError(503, 'Folio 资料中心尚未配置')
  const response = await fetch(`${baseUrl}${path}`, { ...init, redirect: 'error', headers: { 'x-folio-service-token': token, accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers } })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new HttpError(response.status === 401 || response.status === 403 ? 503 : response.status, body && typeof body === 'object' && 'message' in body ? String(body.message) : 'Folio 资料中心请求失败')
  return body
}
function record(records: FolioRecord[], id: string, kind: string) {
  const found = records.find((row) => row.id === id)
  if (!found || found.kind !== kind || found.availability !== 'available' || ['停用', '归档'].includes(String(found.fields['资料状态']))) throw new HttpError(409, '所选 Folio 资料不存在、已停用或不可用于当前配置')
  return found
}
function includesOption(value: unknown, option: string) { return Array.isArray(value) && value.includes(option) }
function bindingFor(table: SourceTable, records: FolioRecord[], body: Record<string, unknown>) {
  // Selecting a usable Folio record is enough to establish the Stoka identity.
  // Optional settings are kept local and may be completed later; they must never
  // be manufactured from a name or another unverified Folio field.
  const configuration = optionalObject(body.configuration, '业务配置')
  if (table === 'customers') {
    const group = record(records, text(body.folioRecordId, 'Folio 资料 ID'), 'groups')
    if (!includesOption(group.fields['往来角色'], '客户')) throw new HttpError(409, 'Folio 往来集团未标记为客户，不能配置 Stoka 客户')
    return { folioRecordId: group.id, fields: { customerName: text(group.fields['集团名称'], 'Folio 集团名称') }, fieldBindings: { customerName: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version }, configuration }
  }
  if (table === 'warehouses') {
    const location = record(records, text(body.folioRecordId, 'Folio 资料 ID'), 'locations')
    const region = typeof location.fields['区域'] === 'string' && location.fields['区域'].trim()
      ? location.fields['区域'].trim()
      : undefined
    return {
      folioRecordId: location.id,
      fields: { warehouseName: text(location.fields['仓库名称'], 'Folio 仓库名称'), ...(region ? { region } : {}) },
      fieldBindings: {
        warehouseName: { recordId: location.id, fieldName: '仓库名称' },
        ...(region ? { region: { recordId: location.id, fieldName: '区域' } } : {}),
      },
      recordVersions: { [location.id]: location.version },
      configuration,
    }
  }
  const product = record(records, text(body.folioRecordId, 'Folio 产品 ID'), 'products')
  let packagingRecord = product
  const recordLinks: Array<{ recordId: string; kind: string }> = []
  const recordVersions = { [product.id]: product.version }
  if (typeof product.fields['产品全名'] !== 'string' || !product.fields['产品全名'].trim()) {
    const sku = record(records, text(body.folioSkuRecordId, 'Folio 产品规格 ID'), 'skus')
    if (!Array.isArray(sku.fields['所属产品']) || sku.fields['所属产品'].length !== 1 || sku.fields['所属产品'][0] !== product.id) throw new HttpError(409, '所选产品规格不属于该 Folio 产品')
    packagingRecord = sku
    recordLinks.push({ recordId: sku.id, kind: 'skus' })
    recordVersions[sku.id] = sku.version
  } else if (body.folioSkuRecordId !== undefined && !product.legacySkuRecordIds?.includes(text(body.folioSkuRecordId, 'Folio 产品规格 ID'))) {
    throw new HttpError(409, '旧规格编号与所选 Folio 产品不一致，请刷新资料')
  }
  const packaging = folioProductPackaging(packagingRecord.fields)
  if (packaging.missingFields.length) throw new HttpError(409, `Folio 产品包装资料不可用于 Stoka 换算：${packaging.missingFields.join('、')}`)
  return {
    folioRecordId: packagingRecord.id,
    fields: { productName: text(product.fields['产品名称'], 'Folio 产品名称') },
    fieldBindings: { productName: { recordId: product.id, fieldName: '产品名称' } },
    recordLinks,
    recordVersions,
    configuration: { ...configuration, ...packaging.configuration },
  }
}
function localCreateInput(table: SourceTable, fields: Record<string, string>, configuration: Record<string, unknown>) {
  if (table === 'products') return { productName: fields.productName, productFamily: typeof configuration.productFamily === 'string' && configuration.productFamily.trim() ? text(configuration.productFamily, '产品系列') : '', packageUnit: text(configuration.packageUnit, '包装单位'), packageQuantity: text(configuration.packageQuantity, '每包装净含量'), measureUnit: text(configuration.measureUnit, '净含量单位'), specificationNotes: typeof configuration.specificationNotes === 'string' ? configuration.specificationNotes : '', shelfLifeDays: configuration.shelfLifeDays, minProductionQty: configuration.minProductionQty, status: 'active' }
  if (table === 'customers') return { customerName: fields.customerName }
  return { warehouseName: fields.warehouseName, portName: typeof configuration.portName === 'string' && configuration.portName.trim() ? text(configuration.portName, '港口') : '', region: typeof configuration.region === 'string' && configuration.region.trim() ? text(configuration.region, '所在地区') : fields.region || '', warehouseType: typeof configuration.warehouseType === 'string' && configuration.warehouseType.trim() ? text(configuration.warehouseType, '仓库类型') : '', status: 'active' }
}
async function createSource(client: Parameters<typeof createProduct>[0], table: SourceTable, fields: Record<string, string>, config: Record<string, unknown>, actorAuthUserId: string) {
  const input = localCreateInput(table, fields, config)
  if (table === 'products') return createProduct(client, actorAuthUserId, input)
  if (table === 'customers') return createCustomer(client, actorAuthUserId, input)
  return createWarehouse(client, actorAuthUserId, input)
}

export function createFolioBindingRoutes(options: {
  token: string | undefined
  baseUrl: string | undefined
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
}) {
  const router = createMutationAwareRouter(); const baseUrl = folioBaseUrl(options.baseUrl ?? (process.env.NODE_ENV === 'production' ? undefined : localHttpOrigin(8797)))
  const catalog = async () => {
    const body = object(await folioRequest(baseUrl, options.token, '/internal/consumers/stoka/catalog'), 'Folio 资料目录')
    if (!Array.isArray(body.records)) throw new HttpError(503, 'Folio 资料目录响应无效')
    return { body, records: body.records as FolioRecord[], mappings: Array.isArray(body.mappings) ? body.mappings as Array<{ sourceTable?: unknown; sourceRecordId?: unknown; recordId?: unknown }> : [] }
  }
  async function authorize(request: { currentUser?: CurrentUser; pool: Queryable }, table: SourceTable) {
    if (!request.currentUser) throw new HttpError(401, '请先登录')
    const permission = table === 'customers' ? 'config.customer_workbench.write' : 'config.master_data.write'
    if (!(await getEffectivePermissionKeys(request.pool, request.currentUser)).includes(permission)) throw new HttpError(403, '没有资料配置权限')
  }
  async function requireFolioGrant(request: { headers: { cookie?: string }; platformAuth?: { accountId: string } }) {
    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: request.headers.cookie,
      moduleKey: 'folio', appLabel: 'Folio 资料中心',
      platformAuthMode: options.platformAuthMode,
      platformAuthVerifyUrl: options.platformAuthVerifyUrl,
      platformSessionCookieName: options.platformSessionCookieName,
      verifyPlatformAccess: options.verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message),
    })
    if (!request.platformAuth || access.accountId !== request.platformAuth.accountId) throw new HttpError(403, 'Folio 授权身份不匹配')
  }
  router.get('/folio-catalog', requireAuth, async (request, response, next) => {
    try { const table = sourceTable(request.query.sourceTable); await authorize(request, table); await requireFolioGrant(request); response.json((await catalog()).body) } catch (error) { next(error) }
  })
  router.post('/folio-existing-bindings', requireAuth, async (request, response, next) => {
    try {
      const table = sourceTable(request.body?.sourceTable); await authorize(request, table); await requireFolioGrant(request)
      const body = object(request.body, '关联请求'); const sourceId = text(body.sourceRecordId, '旧资料')
      if (table === 'customers') await assertCanAccessCustomer(request.pool, request.currentUser, sourceId)
      if (body.configuration !== undefined) throw new HttpError(400, '请在业务资料入口修改本地配置')
      const current = await catalog(); const binding = bindingFor(table, current.records, body)
      if (current.mappings.some(mapping => mapping.sourceTable === table && (mapping.recordId === binding.folioRecordId && mapping.sourceRecordId !== sourceId || mapping.sourceRecordId === sourceId && typeof mapping.recordId === 'string' && !Object.hasOwn(binding.recordVersions, mapping.recordId)))) throw new HttpError(409, '旧资料或所选 Folio 档案已有其他关联，请先核对')
      const stage = await withTransaction(request.pool, async client => {
        const product = table === 'products' && current.records.find(row => row.id === binding.folioRecordId && row.kind === 'products')
        if (product) await reconcileFolioProductBinding(client, product, sourceId)
        return stageExistingBinding(client, table, sourceId, binding, body, request.platformAuth!.accountId)
      })
      if (!stage.active) {
        const receipt = object(await folioRequest(baseUrl, options.token, '/internal/consumers/stoka/bindings', { method: 'POST', body: JSON.stringify({ sourceTable: table, sourceRecordId: sourceId, fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], recordVersions: binding.recordVersions }) }), 'Folio 关联回执')
        if (receipt.registered !== true || receipt.sourceSystem !== 'stoka' || receipt.sourceTable !== table || receipt.sourceRecordId !== sourceId) throw new HttpError(503, '关联结果待核对，旧资料仍可使用，请重试')
        await withTransaction(request.pool, client => activateExistingBinding(client, table, sourceId, stage.fingerprint))
      }
      response.json({ sourceId, sourceTable: table, status: 'active' })
    } catch (error) { next(error) }
  })
  router.post('/folio-bindings', requireAuth, async (request, response, next) => {
    try {
      const table = sourceTable(request.body?.sourceTable); await authorize(request, table); await requireFolioGrant(request)
      const body = object(request.body, '绑定请求'); const folioCatalog = await catalog(); const binding = bindingFor(table, folioCatalog.records, body)
      const fingerprint = JSON.stringify({ fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], configuration: binding.configuration, recordVersions: binding.recordVersions })
      const created = await withAutomaticCalculation(request, async (transaction) => {
        const mapped = folioCatalog.mappings.find((mapping) => mapping.sourceTable === table && mapping.recordId === binding.folioRecordId)
        const product = table === 'products' && folioCatalog.records.find(row => row.id === binding.folioRecordId && row.kind === 'products')
        if (product) await reconcileFolioProductBinding(transaction, product, typeof mapped?.sourceRecordId === 'string' ? mapped.sourceRecordId : undefined)
        const existing = await transaction.query<{ source_id: string; status: string; created_by_auth_user_id: string | null; binding_fingerprint: string | null }>('select source_id, status, created_by_auth_user_id, binding_fingerprint from folio_source_bindings where source_table=$1 and folio_record_id=$2 for update', [table, binding.folioRecordId])
        if (mapped && (!existing.rows[0] || mapped.sourceRecordId !== existing.rows[0].source_id)) throw new HttpError(409, '该 Folio 资料已接入既有 Stoka 资料，请先核对原资料，不能重复配置')
        if (existing.rows[0]) {
          // An active binding is the stable identity for this Folio record.
          // Selecting it again must reuse that identity, not recreate it or
          // require the selecting user to reproduce earlier local settings.
          if (existing.rows[0].status === 'active') return existing.rows[0]
          if (existing.rows[0].created_by_auth_user_id && existing.rows[0].created_by_auth_user_id !== request.platformAuth!.accountId) throw new HttpError(403, '该 Folio 资料正由另一位用户配置')
          if (!canResumePendingBinding(existing.rows[0].binding_fingerprint, fingerprint)) throw new HttpError(409, '该 Folio 资料已有不同的待登记配置，请重新核对')
          return existing.rows[0]
        }
        const source = await createSource(transaction, table, binding.fields as unknown as Record<string, string>, binding.configuration, request.currentUser!.id); const sourceId = String(source.id)
        await transaction.query(`insert into folio_source_bindings(id, source_table, source_id, folio_record_id, field_bindings, record_versions, created_by_auth_user_id, binding_fingerprint, status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,'pending')`, [createId('FOLIO-BIND'), table, sourceId, binding.folioRecordId, JSON.stringify({ fields: binding.fieldBindings, recordLinks: binding.recordLinks ?? [] }), JSON.stringify(binding.recordVersions), request.platformAuth!.accountId, fingerprint])
        return { source_id: sourceId, status: 'pending', binding_fingerprint: fingerprint }
      })
      if (created.status === 'active') { response.json({ sourceTable: table, sourceId: created.source_id, status: 'active', registration: { registered: true, replayed: true } }); return }
      const registration = object(await folioRequest(baseUrl, options.token, '/internal/consumers/stoka/bindings', { method: 'POST', body: JSON.stringify({ sourceTable: table, sourceRecordId: created.source_id, fields: binding.fields, fieldBindings: binding.fieldBindings, recordLinks: binding.recordLinks ?? [], recordVersions: binding.recordVersions }) }), 'Folio 绑定回执')
      if (registration.registered !== true || registration.sourceSystem !== 'stoka' || registration.sourceTable !== table || registration.sourceRecordId !== created.source_id) throw new HttpError(503, 'Folio 绑定回执无效，本地资料仍待登记')
      const activated = await request.pool.query("update folio_source_bindings set status='active', record_versions=$3::jsonb, binding_fingerprint=$4, updated_at=now() where source_table=$1 and source_id=$2 and status='pending' and binding_fingerprint=$5 returning source_id", [table, created.source_id, JSON.stringify(binding.recordVersions), fingerprint, created.binding_fingerprint])
      if (!activated.rows[0]) throw new HttpError(409, '本地待登记资料状态已变化，请重新核对')
      response.status(created.status === 'pending' ? 201 : 200).json({ sourceTable: table, sourceId: created.source_id, status: 'active', registration })
    } catch (error) { next(error) }
  })
  return router
}
