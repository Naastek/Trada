import type { FeishuBitableField, FeishuBitableRecord } from './feishuBitableContract.js'

export type FeishuBitableClient = {
  listTables(appToken: string): Promise<Array<{ tableId: string; tableName: string }>>
  listFields(appToken: string, tableId: string): Promise<FeishuBitableField[]>
  getRecord?(appToken: string, tableId: string, recordId: string): Promise<FeishuBitableRecord>
  updateRecordWeight?(appToken: string, tableId: string, recordId: string, fieldName: string, weight: number): Promise<void>
  listRecords(appToken: string, tableId: string): Promise<Array<{ recordId: string; fields: Record<string, unknown> }>>
  resolveWikiBitableAppToken(wikiNodeToken: string): Promise<string>
}

type TokenCache = {
  token: string
  expiresAtMs: number
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function requiredString(value: unknown, label: string): string {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${label}缺失`)
  return text
}

function pagedItems(data: Record<string, unknown>, label: string): unknown[] {
  if (!Array.isArray(data.items)) {
    throw new Error(`${label}响应格式错误，无法确认已完整读取`)
  }
  return data.items
}

function nextPageToken(
  data: Record<string, unknown>,
  label: string,
  seen: Set<string>,
  requirePaginationFlag = false,
): string | null {
  if (requirePaginationFlag && typeof data.has_more !== 'boolean') {
    throw new Error(`${label}分页响应格式错误，无法确认已完整读取`)
  }
  if (data.has_more !== true) return null
  const token = String(data.page_token ?? '').trim()
  if (!token) throw new Error(`${label}分页不完整，无法确认已完整读取`)
  if (seen.has(token)) throw new Error(`${label}分页令牌重复，无法确认已完整读取`)
  seen.add(token)
  return token
}

export function isFeishuSelectionField(type: unknown): boolean {
  const value = String(type ?? '').trim()
  return value === '3' || value === '4' || value === 'singleSelect' || value === 'multiSelect'
}

function selectionOptionLabel(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const option = value as Record<string, unknown>
    for (const key of ['name', 'text', 'value']) {
      if (typeof option[key] === 'string' && option[key].trim()) return option[key].trim()
    }
  }
  throw new Error('飞书选择字段选项格式错误，无法确认已完整读取')
}

export function createLiveFeishuBitableClient(options: {
  appId: string
  appSecret: string
  openApiBaseUrl?: string
  fetchImpl?: typeof fetch
}): FeishuBitableClient {
  const fetchImpl = options.fetchImpl ?? fetch
  const baseUrl = (options.openApiBaseUrl?.trim() || 'https://open.feishu.cn').replace(/\/$/, '')
  let cache: TokenCache | null = null

  async function tenantAccessToken(): Promise<string> {
    if (cache && cache.expiresAtMs > Date.now() + 30_000) return cache.token
    const response = await fetchImpl(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: options.appId, app_secret: options.appSecret }),
    })
    const payload = jsonObject(await response.json().catch(() => null))
    if (!response.ok || Number(payload.code ?? 1) !== 0) {
      throw new Error(String(payload.msg ?? payload.message ?? `飞书鉴权失败（HTTP ${response.status}）`))
    }
    const token = requiredString(payload.tenant_access_token, '飞书 tenant_access_token')
    const expireSeconds = Number(payload.expire ?? 7_200)
    cache = {
      token,
      expiresAtMs: Date.now() + Math.max(60, expireSeconds) * 1_000,
    }
    return token
  }

  async function feishuGet(path: string, fields?: Record<string, number>): Promise<Record<string, unknown>> {
    const token = await tenantAccessToken()
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: fields ? 'PUT' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(fields ? { 'Content-Type': 'application/json' } : {}) },
      body: fields ? JSON.stringify({ fields }) : undefined,
    })
    const payload = jsonObject(await response.json().catch(() => null))
    if (!response.ok || Number(payload.code ?? 1) !== 0) {
      throw new Error(String(payload.msg ?? payload.message ?? `飞书接口失败（HTTP ${response.status}）`))
    }
    return jsonObject(payload.data)
  }

  function recordPath(appToken: string, tableId: string, recordId: string) {
    return `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/${encodeURIComponent(recordId)}`
  }

  return {
    async getRecord(appToken, tableId, recordId) {
      const data = await feishuGet(recordPath(appToken, tableId, recordId))
      const record = jsonObject(data.record)
      if (record.record_id !== recordId || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) {
        throw new Error('飞书记录读回格式错误')
      }
      return { recordId, fields: jsonObject(record.fields) }
    },
    async updateRecordWeight(appToken, tableId, recordId, fieldName, weight) {
      await feishuGet(recordPath(appToken, tableId, recordId), { [fieldName]: weight })
    },
    async resolveWikiBitableAppToken(wikiNodeToken) {
      const token = wikiNodeToken.trim()
      if (!token) throw new Error('知识库节点 token 缺失')
      try {
        const data = await feishuGet(`/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(token)}`)
        const node = jsonObject(data.node)
        if (String(node.obj_type ?? '') !== 'bitable') {
          throw new Error(`该知识库链接不是多维表格（当前类型：${String(node.obj_type ?? '未知')}）。请打开具体的多维表格页面再复制链接。`)
        }
        return requiredString(node.obj_token, '多维表格 app_token')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('不是多维表格') || message.includes('app_token')) throw error
        throw new Error(`无法从知识库链接识别多维表格。请给 Stoka 应用开通「查看知识空间节点信息」，发布后把应用加到该表格的文档应用。${message}`)
      }
    },

    async listTables(appToken) {
      const data = await feishuGet(`/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables?page_size=100`)
      const items = Array.isArray(data.items) ? data.items : []
      return items.map((item) => {
        const row = jsonObject(item)
        return {
          tableId: requiredString(row.table_id, '多维表格 table_id'),
          tableName: String(row.name ?? row.table_id).trim() || String(row.table_id),
        }
      })
    },

    async listFields(appToken, tableId) {
      const fields: FeishuBitableField[] = []
      let pageToken = ''
      const seenPageTokens = new Set<string>()
      for (let page = 0; page < 20; page += 1) {
        const query = new URLSearchParams({ page_size: '100' })
        if (pageToken) query.set('page_token', pageToken)
        const data = await feishuGet(
          `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields?${query.toString()}`,
        )
        const items = pagedItems(data, '飞书字段')
        for (const item of items) {
          const row = jsonObject(item)
          const type = String(row.type ?? 'unknown')
          const property = row.property && typeof row.property === 'object' ? (row.property as Record<string, unknown>) : null
          if (isFeishuSelectionField(type) && (!property || !Array.isArray(property.options))) {
            throw new Error('飞书选择字段选项格式错误，无法确认已完整读取')
          }
          const rawOptions = property && Array.isArray(property.options) ? property.options : []
          const options = isFeishuSelectionField(type)
            ? rawOptions.map(selectionOptionLabel)
            : rawOptions.flatMap((option) => typeof option === 'string' && option.trim() ? [option.trim()] : [])
          fields.push({
            fieldId: String(row.field_id ?? row.fieldId ?? ''),
            fieldName: requiredString(row.field_name ?? row.fieldName, '多维表格字段名'),
            type,
            options,
            ...(typeof property?.table_id === 'string' ? { table_id: property.table_id } : {}),
          })
        }
        const nextToken = nextPageToken(data, '飞书字段', seenPageTokens, true)
        if (!nextToken) return fields
        pageToken = nextToken
      }
      throw new Error('飞书字段分页超过上限，无法确认已完整读取')
    },

    async listRecords(appToken, tableId) {
      const records: Array<{ recordId: string; fields: Record<string, unknown> }> = []
      let pageToken = ''
      const seenPageTokens = new Set<string>()
      for (let page = 0; page < 200; page += 1) {
        const query = new URLSearchParams({ page_size: '500' })
        if (pageToken) query.set('page_token', pageToken)
        const data = await feishuGet(
          `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records?${query.toString()}`,
        )
        // Feishu represents an empty table with null items and an explicit zero total.
        const items = page === 0 && data.items === null && data.total === 0 && data.has_more === false
          ? []
          : pagedItems(data, '飞书记录')
        for (const item of items) {
          const row = jsonObject(item)
          if (!row.fields || typeof row.fields !== 'object' || Array.isArray(row.fields)) {
            throw new Error('飞书记录字段格式错误，无法确认已完整读取')
          }
          records.push({
            recordId: requiredString(row.record_id ?? row.id, '飞书记录 ID'),
            fields: row.fields as Record<string, unknown>,
          })
        }
        const nextToken = nextPageToken(data, '飞书记录', seenPageTokens, true)
        if (!nextToken) return records
        pageToken = nextToken
      }
      throw new Error('飞书记录分页超过上限，无法确认已完整读取')
    },
  }
}
