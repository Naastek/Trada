export type FeishuBitableClient = {
  listTables(appToken: string): Promise<Array<{ tableId: string; tableName: string }>>
  listFields(appToken: string, tableId: string): Promise<Array<{ fieldId: string; fieldName: string; type: string; options?: string[] }>>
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

  async function feishuGet(path: string): Promise<Record<string, unknown>> {
    const token = await tenantAccessToken()
    const response = await fetchImpl(`${baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const payload = jsonObject(await response.json().catch(() => null))
    if (!response.ok || Number(payload.code ?? 1) !== 0) {
      throw new Error(String(payload.msg ?? payload.message ?? `飞书接口失败（HTTP ${response.status}）`))
    }
    return jsonObject(payload.data)
  }

  return {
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
      const fields: Array<{ fieldId: string; fieldName: string; type: string; options: string[] }> = []
      let pageToken = ''
      for (let page = 0; page < 20; page += 1) {
        const query = new URLSearchParams({ page_size: '100' })
        if (pageToken) query.set('page_token', pageToken)
        const data = await feishuGet(
          `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields?${query.toString()}`,
        )
        const items = Array.isArray(data.items) ? data.items : []
        for (const item of items) {
          const row = jsonObject(item)
          const property = row.property && typeof row.property === 'object' ? (row.property as Record<string, unknown>) : null
          const rawOptions = property && Array.isArray(property.options) ? property.options : []
          const options = rawOptions
            .map((opt) => {
              if (!opt) return ''
              if (typeof opt === 'string') return opt.trim()
              if (typeof opt === 'object') {
                const record = opt as Record<string, unknown>
                return String(record.name ?? record.text ?? record.value ?? '').trim()
              }
              return ''
            })
            .filter(Boolean)
          fields.push({
            fieldId: String(row.field_id ?? row.fieldId ?? ''),
            fieldName: requiredString(row.field_name ?? row.fieldName, '多维表格字段名'),
            type: String(row.type ?? 'unknown'),
            options,
          })
        }
        if (data.has_more !== true) break
        pageToken = String(data.page_token ?? '')
        if (!pageToken) break
      }
      return fields
    },

    async listRecords(appToken, tableId) {
      const records: Array<{ recordId: string; fields: Record<string, unknown> }> = []
      let pageToken = ''
      for (let page = 0; page < 200; page += 1) {
        const query = new URLSearchParams({ page_size: '500' })
        if (pageToken) query.set('page_token', pageToken)
        const data = await feishuGet(
          `/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records?${query.toString()}`,
        )
        const items = Array.isArray(data.items) ? data.items : []
        for (const item of items) {
          const row = jsonObject(item)
          records.push({
            recordId: requiredString(row.record_id ?? row.id, '飞书记录 ID'),
            fields: jsonObject(row.fields),
          })
        }
        if (data.has_more !== true) break
        pageToken = String(data.page_token ?? '')
        if (!pageToken) break
      }
      return records
    },
  }
}
