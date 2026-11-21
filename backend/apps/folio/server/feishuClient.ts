import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

const API_ORIGIN = 'https://open.feishu.cn/open-apis/'
export const FOLIO_KINDS = ['groups', 'entities', 'products', 'skus', 'locations'] as const
export type FeishuKind = typeof FOLIO_KINDS[number]
export const FEISHU_AUTO_NUMBER_PREFIXES = { groups: 'FG', entities: 'FE', products: 'FP', locations: 'FL' } as const
export type AutoNumberKind = keyof typeof FEISHU_AUTO_NUMBER_PREFIXES
export const AUTO_NUMBER_KINDS = Object.keys(FEISHU_AUTO_NUMBER_PREFIXES) as AutoNumberKind[]
export const LEGACY_AUTO_NUMBER_PREFIXES = { groups: 'FOL-G', entities: 'FOL-E', products: 'FOL-P', locations: null } as const
export const matchesAutoNumber = (prefix: string, value: string) => new RegExp(`^${prefix}-\\d{6,}$`).test(value)
export type AutoNumberConfig = { fieldId: string; approvedChanges: Record<string, string> }
export interface FeishuTableConfig { tableId: string; codeFieldId: string; fields: Record<string, string>; autoNumber?: AutoNumberConfig }
export interface FeishuConfig { appId: string; appSecret: string; appToken: string; tables: Record<FeishuKind, FeishuTableConfig> }
export type FeishuBackupConfig = Omit<FeishuConfig, 'tables'> & {
  tables: Omit<FeishuConfig['tables'], 'skus'> & Partial<Pick<FeishuConfig['tables'], 'skus'>>
  retiredSkuTableId?: string
}
export interface ExternalRecord { record_id: string; fields: Record<string, unknown>; last_modified_by?: { id?: string }; last_modified_time?: number }
export interface ExternalField { field_id: string; field_name: string; type: number; property?: { multiple?: boolean; table_id?: string; options?: Array<{ name: string; id?: string; color?: number }> } }
export interface FeishuFieldInput { field_name: string; type: number; property?: ExternalField['property'] }
export interface ExternalTable { table_id: string; name: string }
export interface UploadedAttachment { fileToken: string; name: string; size: number; type: string }
export interface FeishuOperatorId { openId?: string; userId?: string; unionId?: string }
export interface ResolvedFeishuUser extends FeishuOperatorId { name: string | null }
export class FeishuError extends Error {
  constructor(message: string, readonly uncertain = false, readonly code?: number) { super(message); this.name = 'FeishuError' }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FeishuError('飞书返回的数据格式不正确')
  return value as Record<string, unknown>
}
function pageItems(data: Record<string, unknown>): unknown[] {
  // Feishu returns null for a confirmed empty table.
  if (data.items === null && data.total === 0 && data.has_more === false) return []
  if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean') throw new FeishuError('飞书分页结果不完整，本次同步已停止')
  return data.items
}
function identifier(value: unknown, prefix: string) {
  if (typeof value !== 'string' || !new RegExp(`^${prefix}[A-Za-z0-9_-]{3,120}$`).test(value)) throw new FeishuError('飞书连接配置不完整')
  return value
}
function optionalUserIdentifier(value: unknown) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return /^[A-Za-z0-9_-]{3,160}$/.test(trimmed) ? trimmed : ''
}
export function loadFeishuConfig(env: NodeJS.ProcessEnv): FeishuConfig | null
export function loadFeishuConfig(env: NodeJS.ProcessEnv, mode: 'primary'): FeishuBackupConfig | null
export function loadFeishuConfig(env: NodeJS.ProcessEnv, mode?: 'primary'): FeishuBackupConfig | null {
  if (env.NODE_ENV === 'production') {
    if (!env.FOLIO_FEISHU_CONFIG_PATH || !isAbsolute(env.FOLIO_FEISHU_CONFIG_PATH) || !/^cli_[A-Za-z0-9]{8,}$/.test(env.FOLIO_FEISHU_APP_ID?.trim() ?? '') || !env.FOLIO_FEISHU_APP_SECRET || env.FOLIO_FEISHU_APP_SECRET.trim().length < 24 || /example|placeholder|change.?me|synthetic|default/i.test(env.FOLIO_FEISHU_APP_SECRET)) throw new FeishuError('生产环境需要有效的飞书应用和绝对配置路径')
  }
  if (!env.FOLIO_FEISHU_CONFIG_PATH && !env.FOLIO_FEISHU_APP_ID && !env.FOLIO_FEISHU_APP_SECRET) return null
  if (!env.FOLIO_FEISHU_CONFIG_PATH || !env.FOLIO_FEISHU_APP_ID?.trim() || !env.FOLIO_FEISHU_APP_SECRET?.trim()) throw new FeishuError('飞书连接配置不完整')
  const raw = object(JSON.parse(readFileSync(env.FOLIO_FEISHU_CONFIG_PATH, 'utf8')))
  const tables = {} as FeishuBackupConfig['tables']
  const rawTables = object(raw.tables)
  const retiredSkuTableId = mode === 'primary' && Object.hasOwn(raw, 'retiredSkuTableId')
    ? identifier(raw.retiredSkuTableId, 'tbl')
    : undefined
  if (retiredSkuTableId && Object.hasOwn(rawTables, 'skus')) throw new FeishuError('飞书旧规格表配置冲突')
  for (const kind of FOLIO_KINDS) {
    if (kind === 'skus' && retiredSkuTableId) continue
    const table = object(rawTables[kind]); const fields: Record<string, string> = {}
    for (const [name, id] of Object.entries(object(table.fields))) {
      if (!name.trim() || ['__proto__', 'constructor', 'prototype'].includes(name)) throw new FeishuError('飞书字段配置不正确')
      fields[name] = identifier(id, 'fld')
    }
    let autoNumber: AutoNumberConfig | undefined
    if (mode === 'primary' && table.autoNumber !== undefined) {
      if (kind === 'skus') throw new FeishuError('飞书旧规格不支持自动编号')
      const options = object(table.autoNumber)
      const approvedChanges: Record<string, string> = {}
      const legacyPrefix = LEGACY_AUTO_NUMBER_PREFIXES[kind]
      for (const [old, next] of Object.entries(object(options.approvedChanges ?? {}))) {
        if (!legacyPrefix || !matchesAutoNumber(legacyPrefix, old)
          || typeof next !== 'string' || !matchesAutoNumber(FEISHU_AUTO_NUMBER_PREFIXES[kind], next)) {
          throw new FeishuError('飞书自动编号换号配置无效')
        }
        approvedChanges[old] = next
      }
      autoNumber = { fieldId: identifier(options.fieldId, 'fld'), approvedChanges }
    }
    tables[kind] = { tableId: identifier(table.tableId, 'tbl'), codeFieldId: identifier(table.codeFieldId, 'fld'), fields, ...(autoNumber ? { autoNumber } : {}) }
  }
  return { appId: env.FOLIO_FEISHU_APP_ID.trim(), appSecret: env.FOLIO_FEISHU_APP_SECRET.trim(), appToken: identifier(raw.appToken, ''), tables, ...(retiredSkuTableId ? { retiredSkuTableId } : {}) }
}

export function createFeishuClient<Config extends FeishuBackupConfig>(config: Config, fetcher: typeof fetch = fetch) {
  let token = ''; let expiresAt = 0
  async function tenantToken() {
    if (token && Date.now() < expiresAt) return token
    let response: Response
    try { response = await fetcher(`${API_ORIGIN}auth/v3/tenant_access_token/internal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }), signal: AbortSignal.timeout(15_000), redirect: 'error' }) }
    catch { throw new FeishuError('飞书连接失败，请重试') }
    const body = object(await response.json().catch(() => ({})))
    if (!response.ok || body.code !== 0 || typeof body.tenant_access_token !== 'string') throw new FeishuError('飞书应用认证失败，请检查应用配置')
    token = body.tenant_access_token; expiresAt = Date.now() + Math.max(30, Math.min(Number(body.expire) || 600, 7200) - 120) * 1000
    return token
  }
  async function request(path: string, init: RequestInit = {}) {
    const accessToken = await tenantToken(); const writing = init.method && init.method !== 'GET'
    let response: Response
    try { response = await fetcher(`${API_ORIGIN}${path}`, { ...init, headers: { authorization: `Bearer ${accessToken}`, ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...init.headers }, signal: AbortSignal.timeout(20_000), redirect: 'error' }) }
    catch { throw new FeishuError(writing ? '飞书写入结果尚未确认，请稍后核对' : '飞书读取失败，请重试', Boolean(writing)) }
    let body: Record<string, unknown>
    try { body = object(await response.json()) } catch { throw new FeishuError(writing ? '飞书写入回执不完整，请核对结果' : '飞书读取回执不完整', Boolean(writing)) }
    if (!response.ok || body.code !== 0) {
      if (response.status === 401 || body.code === 99991663 || body.code === 99991664) { token = ''; expiresAt = 0 }
      // Do not expose upstream messages: they can contain record contents or credentials.
      throw new FeishuError(`飞书请求失败（${response.status}/${typeof body.code === 'number' ? body.code : '无有效响应'}）`, Boolean(writing && (response.status >= 500 || body.code === undefined)), typeof body.code === 'number' ? body.code : undefined)
    }
    try { return object(body.data) } catch { throw new FeishuError(writing ? '飞书写入回执不完整，请核对结果' : '飞书读取回执不完整', Boolean(writing)) }
  }
  const tablesPath = `bitable/v1/apps/${encodeURIComponent(config.appToken)}/tables`
  const tableIdPath = (tableId: string) => `${tablesPath}/${encodeURIComponent(identifier(tableId, 'tbl'))}`
  const tablePath = (kind: FeishuKind) => {
    const table = config.tables[kind]
    if (!table) throw new FeishuError('飞书资料表已退役')
    return tableIdPath(table.tableId)
  }
  const getRecord = async (kind: FeishuKind, id: string) => object((await request(`${tablePath(kind)}/records/${encodeURIComponent(id)}`)).record) as unknown as ExternalRecord
  async function listAll<T>(path: string, pageSize = 500): Promise<T[]> {
    const result: T[] = []; const seen = new Set<string>(); let page = ''
    for (let index = 0; index < 100; index++) {
      const data = await request(`${path}?page_size=${pageSize}${page ? `&page_token=${encodeURIComponent(page)}` : ''}`)
      result.push(...pageItems(data) as T[])
      if (!data.has_more) return result
      if (typeof data.page_token !== 'string' || !data.page_token || seen.has(data.page_token)) throw new FeishuError('飞书分页结果重复，本次同步已停止')
      page = data.page_token; seen.add(page)
    }
    throw new FeishuError('飞书数据超过本次同步上限')
  }
  return {
    config,
    // Schema writes are only used by the explicitly invoked primary cutover setup.
    listTables: () => listAll<ExternalTable>(tablesPath, 100),
    listTableFields: (tableId: string) => listAll<ExternalField>(`${tableIdPath(tableId)}/fields`),
    async createTableField(tableId: string, field: FeishuFieldInput) {
      const data = await request(`${tableIdPath(tableId)}/fields`, { method: 'POST', body: JSON.stringify(field) })
      const result = object(data.field)
      if (typeof result.field_id !== 'string') throw new FeishuError('飞书字段新增回执不完整，请核对结果', true)
      return result as unknown as ExternalField
    },
    listFields: (kind: FeishuKind) => listAll<ExternalField>(`${tablePath(kind)}/fields`),
    listRecords: (kind: FeishuKind) => listAll<ExternalRecord>(`${tablePath(kind)}/records`),
    getRecord,
    async getRecordIfExists(kind: FeishuKind, id: string) {
      try { return await getRecord(kind, id) }
      catch (error) {
        if (error instanceof FeishuError && error.code === 1254043) return null
        throw error
      }
    },
    async createRecord(kind: FeishuKind, fields: Record<string, unknown>, operationId: string) {
      // Official SDK exposes client_token for this endpoint. Reuse the persisted UUID for one logical create.
      const result = await request(`${tablePath(kind)}/records?client_token=${encodeURIComponent(operationId)}`, { method: 'POST', body: JSON.stringify({ fields }) })
      let record: ExternalRecord
      try { record = object(result.record) as unknown as ExternalRecord } catch { throw new FeishuError('飞书新增回执不完整，请核对结果', true) }
      if (!record.record_id) throw new FeishuError('飞书新增结果尚未确认，请核对后重试', true)
      return record
    },
    async updateRecord(kind: FeishuKind, id: string, fields: Record<string, unknown>) {
      const result = await request(`${tablePath(kind)}/records/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ fields }) })
      return object(result.record) as unknown as ExternalRecord
    },
    async uploadAttachment(input: { data: Buffer; name: string; type: string }): Promise<UploadedAttachment> {
      const bytes = input.data
      const type = bytes.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf' : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png' : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null
      if (!type || !bytes.length || bytes.length > 10 * 1024 * 1024) throw new FeishuError('附件须为不超过 10 MB 的 PDF、PNG、JPG 或 WebP 文件')
      const name = [...input.name.trim()].map((char) => char.charCodeAt(0) < 32 || char === '/' || char === '\\' ? '_' : char).join('').slice(0, 200)
      if (!name) throw new FeishuError('附件名称不能为空')
      const form = new FormData(); form.set('file_name', name); form.set('parent_type', 'bitable_file'); form.set('parent_node', config.appToken); form.set('size', String(bytes.length)); form.set('file', new Blob([new Uint8Array(bytes)], { type }), name)
      const data = await request('drive/v1/medias/upload_all', { method: 'POST', body: form })
      if (typeof data.file_token !== 'string') throw new FeishuError('附件上传结果未确认', true)
      return { fileToken: data.file_token, name, size: bytes.length, type }
    },
    async downloadAttachment(fileToken: string) {
      const response = await fetcher(`${API_ORIGIN}drive/v1/medias/${encodeURIComponent(identifier(fileToken, ''))}/download`, { headers: { authorization: `Bearer ${await tenantToken()}` }, signal: AbortSignal.timeout(20_000), redirect: 'error' })
      if (!response.ok) throw new FeishuError('附件下载失败，请重试')
      const max = 10 * 1024 * 1024; let size = 0; const chunks: Uint8Array[] = []
      if (Number(response.headers.get('content-length')) > max) throw new FeishuError('附件超过下载大小上限')
      const reader = response.body?.getReader(); if (!reader) throw new FeishuError('附件内容为空')
      try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > max) throw new FeishuError('附件超过下载大小上限'); chunks.push(part.value) } } finally { await reader.cancel() }
      return { data: Buffer.concat(chunks), type: response.headers.get('content-type') || 'application/octet-stream', name: '附件' }
    },
    /**
     * Resolves only an ID supplied by a verified Feishu event.  The caller keeps
     * the original IDs even when Contact permissions are absent or the user has
     * since left the tenant.
     */
    async resolveUserName(operator: FeishuOperatorId): Promise<ResolvedFeishuUser> {
      // `open_id` is app-scoped and is sufficient for the name-only endpoint;
      // prefer it over tenant-wide user_id whenever Feishu provides both.
      const candidates: Array<[keyof FeishuOperatorId, 'open_id' | 'user_id' | 'union_id']> = [['openId', 'open_id'], ['userId', 'user_id'], ['unionId', 'union_id']]
      const candidate = candidates.find(([key]) => optionalUserIdentifier(operator[key]))
      const ids: FeishuOperatorId = {
        ...(optionalUserIdentifier(operator.openId) ? { openId: optionalUserIdentifier(operator.openId) } : {}),
        ...(optionalUserIdentifier(operator.userId) ? { userId: optionalUserIdentifier(operator.userId) } : {}),
        ...(optionalUserIdentifier(operator.unionId) ? { unionId: optionalUserIdentifier(operator.unionId) } : {}),
      }
      if (!candidate) return { ...ids, name: null }
      const [key, userIdType] = candidate
      try {
        // BasicBatch is the name-only API. It avoids fetching email, phone,
        // department, employment, or other Contact fields.
        const data = await request(`contact/v3/users/basic_batch?user_id_type=${userIdType}`, { method: 'POST', body: JSON.stringify({ user_ids: [optionalUserIdentifier(operator[key])] }) })
        if (!Array.isArray(data.users) || data.users.length !== 1) throw new Error('unexpected basic user result')
        const user = object(data.users[0])
        return {
          ...ids,
          name: typeof user.name === 'string' && user.name.trim() ? user.name.trim().slice(0, 200) : null,
        }
      } catch { return { ...ids, name: null } }
    },
    /**
     * A file subscription only enables delivery for this Base.  The request URL
     * and event type remain application-level settings in Feishu's console.
     */
    async subscribeDeletionEvents() {
      await request(`drive/v1/files/${encodeURIComponent(config.appToken)}/subscribe?file_type=bitable`, { method: 'POST' })
    },
    async getDeletionEventSubscriptionStatus() {
      const data = await request(`drive/v1/files/${encodeURIComponent(config.appToken)}/get_subscribe?file_type=bitable`)
      if (typeof data.is_subscribe !== 'boolean') throw new FeishuError('飞书订阅状态回执不完整')
      return { subscribed: data.is_subscribe }
    },
  }
}
export type FeishuClient = ReturnType<typeof createFeishuClient<FeishuConfig>>
