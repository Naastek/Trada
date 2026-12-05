import { createHmac } from 'node:crypto'
import { HttpError } from './httpError.js'
import { object, text } from './feishuDefinitionModel.js'
import type { FeishuConnection } from './feishuIntegration.js'

const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
const MAX_INSTANCE_QUERY_CACHE_ENTRIES = 100
const MAX_CONTACT_CACHE_ENTRIES = 500
const CONTACT_CACHE_TTL_MS = 30 * 60 * 1000
const CONTACT_PERMISSION_DENIED_TTL_MS = 5 * 60 * 1000
const FEISHU_INSTANCE_CREATE_TIMEOUT_MS = 120_000
const FEISHU_INSTANCE_RECOVERY_BUDGET_MS = 30_000
const MAX_INSTANCE_RECOVERY_CANDIDATES = 500

export interface FeishuContactUser {
  userId: string
  name: string
  departmentIds: string[]
}

export interface FeishuContactDepartment {
  departmentId: string
  name: string
}

export interface FeishuContactLookupResult<T> {
  data: T | null
  permissionDenied: boolean
  missingScopes?: string[]
}

export interface FeishuApi {
  getApprovalDefinition(connection: FeishuConnection): Promise<Record<string, unknown>>
  getApprovalInstance(connection: FeishuConnection, instanceCode: string): Promise<Record<string, unknown>>
  queryApprovalInstances(connection: FeishuConnection, userId: string): Promise<Record<string, unknown>[]>
  getContactUser?(connection: FeishuConnection, userId: string, options?: { userIdType?: 'user_id' | 'open_id' }): Promise<FeishuContactLookupResult<FeishuContactUser>>
  getContactDepartment?(connection: FeishuConnection, departmentId: string): Promise<FeishuContactLookupResult<FeishuContactDepartment>>
  subscribeApproval(connection: FeishuConnection): Promise<void>
  exchangeOauthCode(connection: FeishuConnection, code: string): Promise<string>
  getUserInfo(accessToken: string): Promise<Record<string, unknown>>
  uploadFile(connection: FeishuConnection, name: string, content: Buffer, mimeType: string): Promise<string>
  recoverInstance(connection: FeishuConnection, input: { userId: string; uuid: string; createdAt?: string }): Promise<string>
  createInstance(connection: FeishuConnection, input: { userId: string; uuid: string; createdAt?: string; form: unknown[] }): Promise<string>
  resubmitTask(connection: FeishuConnection, input: { approvalCode: string; instanceCode: string; userId: string; taskId: string; form: unknown[]; comment?: string }): Promise<void>
}

export function errorText(error: unknown) { return error instanceof Error ? error.message.slice(0, 500) : '飞书请求失败' }
function timeoutError(error: unknown) { return error instanceof Error && (error.name === 'TimeoutError' || /aborted due to timeout|timed out/iu.test(error.message)) }
export function queryInstanceCandidate(value: Record<string, unknown>) {
  const approval = object(value.approval) ? value.approval : {}
  const instance = object(value.instance) ? value.instance : {}
  return {
    definitionId: text(approval.approval_id),
    approvalCode: text(approval.code),
    approvalName: text(approval.name),
    instanceCode: text(instance.code),
    title: text(instance.title),
    serialId: text(instance.serial_id),
    status: text(instance.status),
    startTime: text(instance.start_time),
    endTime: text(instance.end_time),
    userId: text(instance.user_id),
    activityType: '',
    activityDescription: '',
    travelReason: '',
    travelItinerary: '',
  }
}

async function responseJson(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || !body || (typeof body.code === 'number' && body.code !== 0)) {
    const message = text(body?.msg) || fallback
    throw new HttpError(response.status >= 400 ? response.status : 502, message)
  }
  return body
}

export class FeishuCreateRejected extends HttpError {}

export function createExpensesFeishuApi(fetchImpl: typeof fetch = fetch, options: { instanceRecoveryBudgetMs?: number } = {}): FeishuApi {
  const tokens = new Map<string, { token: string; expiresAt: number; hash: string }>()
  const instanceQueries = new Map<string, { instances: Record<string, unknown>[]; expiresAt: number }>()
  const contactUserCache = new Map<string, { data: FeishuContactUser | null; permissionDenied: boolean; missingScopes?: string[]; expiresAt: number }>()
  const contactDepartmentCache = new Map<string, { data: FeishuContactDepartment | null; permissionDenied: boolean; missingScopes?: string[]; expiresAt: number }>()
  const contactPermissionDeniedUntil = new Map<string, { expiresAt: number; missingScopes: string[] }>()
  const instanceRecoveryBudgetMs = Math.max(1, Math.min(options.instanceRecoveryBudgetMs ?? FEISHU_INSTANCE_RECOVERY_BUDGET_MS, FEISHU_INSTANCE_RECOVERY_BUDGET_MS))
  function trimContactCache<T>(cache: Map<string, { expiresAt: number; data: T | null; permissionDenied: boolean; missingScopes?: string[] }>) {
    const now = Date.now()
    for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key)
    while (cache.size > MAX_CONTACT_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value
      if (typeof oldestKey !== 'string') break
      cache.delete(oldestKey)
    }
  }
  function extractMissingScopes(body: Record<string, unknown> | null): string[] {
    const errObj = body && object(body.error) ? body.error : null
    const violations = errObj && Array.isArray(errObj.permission_violations) ? errObj.permission_violations : []
    const scopes = new Set<string>()
    for (const item of violations) {
      if (object(item) && typeof item.subject === 'string' && item.subject.trim()) {
        scopes.add(item.subject.trim())
      }
    }
    if (scopes.size === 0 && typeof body?.msg === 'string') {
      const bracketMatch = body.msg.match(/\[([a-z0-9:._,\s-]+)\]/iu)
      if (bracketMatch?.[1]) {
        for (const raw of bracketMatch[1].split(',')) {
          const trimmed = raw.trim()
          if (trimmed.includes(':')) scopes.add(trimmed)
        }
      }
    }
    return [...scopes]
  }
  function isContactPermissionFailure(status: number, body: Record<string, unknown> | null) {
    if (status === 403) return true
    const code = body?.code
    if (typeof code === 'number' && [40004, 41050, 43003, 99991672, 99991679].includes(code)) return true
    if (extractMissingScopes(body).length > 0) return true
    return false
  }
  async function tenantToken(connection: FeishuConnection) {
    const hash = createHmac('sha256', connection.appSecret).update(connection.appId).digest('base64url')
    const cached = tokens.get(connection.id)
    if (cached && cached.hash === hash && cached.expiresAt > Date.now() + 60_000) return cached.token
    const response = await fetchImpl('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_id: connection.appId, app_secret: connection.appSecret }),
    })
    const body = await responseJson(response, '获取飞书 tenant_access_token 失败')
    const token = text(body.tenant_access_token)
    if (!token) throw new HttpError(502, '飞书未返回 tenant_access_token')
    tokens.set(connection.id, { token, expiresAt: Date.now() + (typeof body.expire === 'number' ? body.expire : 3600) * 1000, hash })
    return token
  }
  async function recoverInstanceCode(connection: FeishuConnection, token: string, input: { userId: string; uuid: string; createdAt?: string }) {
    const createdAt = Date.parse(input.createdAt ?? '')
    const deadline = Date.now() + instanceRecoveryBudgetMs
    const remainingTimeout = (maximum: number) => Math.max(1, Math.min(maximum, deadline - Date.now()))
    let pageToken = ''
    let candidateCount = 0
    do {
      if (Date.now() >= deadline) return ''
      const url = new URL('https://open.feishu.cn/open-apis/approval/v4/instances/query')
      url.searchParams.set('page_size', '100')
      url.searchParams.set('user_id_type', 'user_id')
      if (pageToken) url.searchParams.set('page_token', pageToken)
      const response = await fetchImpl(url, {
        method: 'POST', signal: AbortSignal.timeout(remainingTimeout(10_000)), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ user_id: input.userId, approval_code: connection.approvalCode, locale: 'zh-CN' }),
      })
      const body = await responseJson(response, '查询飞书审批实例以恢复提交回执失败')
      const data = object(body.data) ? body.data : {}
      const instances = Array.isArray(data.instance_list) ? data.instance_list.filter(object) : []
      candidateCount += instances.length
      const candidates = instances.map(queryInstanceCandidate)
        .filter((candidate) => candidate.instanceCode && (!candidate.userId || candidate.userId === input.userId))
        .sort((left, right) => {
          if (!Number.isFinite(createdAt)) return 0
          const leftTime = Number.parseInt(left.startTime, 10)
          const rightTime = Number.parseInt(right.startTime, 10)
          const leftDistance = Number.isFinite(leftTime) ? Math.abs(leftTime - createdAt) : Number.POSITIVE_INFINITY
          const rightDistance = Number.isFinite(rightTime) ? Math.abs(rightTime - createdAt) : Number.POSITIVE_INFINITY
          return leftDistance - rightDistance
        })
      for (const candidate of candidates) {
        if (Date.now() >= deadline) return ''
        try {
          const detailResponse = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/instances/${encodeURIComponent(candidate.instanceCode)}?user_id_type=user_id`, { signal: AbortSignal.timeout(remainingTimeout(10_000)), headers: { authorization: `Bearer ${token}` } })
          const detailBody = await responseJson(detailResponse, '读取飞书审批实例以恢复提交回执失败')
          const detail = object(detailBody.data) ? detailBody.data : {}
          if (text(detail.uuid) === input.uuid && text(detail.approval_code) === connection.approvalCode && text(detail.user_id || detail.open_id) === input.userId) return text(detail.instance_code) || candidate.instanceCode
        } catch { /* A stale candidate must not hide a later matching instance. */ }
      }
      pageToken = data.has_more === true ? text(data.page_token) : ''
    } while (pageToken && candidateCount < MAX_INSTANCE_RECOVERY_CANDIDATES)
    return ''
  }
  return {
    async getApprovalDefinition(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}`, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } })
      const body = await responseJson(response, '读取飞书审批定义失败')
      if (!object(body.data)) throw new HttpError(502, '飞书审批定义响应缺少 data')
      return body.data
    },
    async getApprovalInstance(connection, instanceCode) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/instances/${encodeURIComponent(instanceCode)}?user_id_type=user_id&locale=zh-CN`, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } })
      const body = await responseJson(response, '读取飞书审批实例失败')
      if (!object(body.data)) throw new HttpError(502, '飞书审批实例响应缺少 data')
      return body.data
    },
    async getContactUser(connection, userId, options) {
      const normalizedId = text(userId)
      if (!normalizedId) return { data: null, permissionDenied: false }
      const userIdType = options?.userIdType ?? (normalizedId.startsWith('ou_') ? 'open_id' : 'user_id')
      const scopeKey = `${connection.id}:${connection.appId}`
      const deniedEntry = contactPermissionDeniedUntil.get(`user:${scopeKey}`)
      if (deniedEntry && deniedEntry.expiresAt > Date.now()) {
        return { data: null, permissionDenied: true, ...(deniedEntry.missingScopes.length ? { missingScopes: deniedEntry.missingScopes } : {}) }
      }
      trimContactCache(contactUserCache)
      const cacheKey = `${scopeKey}:${userIdType}:${normalizedId}`
      const cached = contactUserCache.get(cacheKey)
      if (cached) {
        contactUserCache.delete(cacheKey)
        contactUserCache.set(cacheKey, cached)
        return { data: cached.data, permissionDenied: cached.permissionDenied, ...(cached.missingScopes?.length ? { missingScopes: cached.missingScopes } : {}) }
      }
      try {
        const token = await tenantToken(connection)
        const response = await fetchImpl(
          `https://open.feishu.cn/open-apis/contact/v3/users/${encodeURIComponent(normalizedId)}?user_id_type=${userIdType}&department_id_type=department_id`,
          { signal: AbortSignal.timeout(5_000), headers: { authorization: `Bearer ${token}` } },
        )
        const body = await response.json().catch(() => null) as Record<string, unknown> | null
        if (!response.ok || !body || (typeof body.code === 'number' && body.code !== 0)) {
          if (isContactPermissionFailure(response.status, body)) {
            const missingScopes = extractMissingScopes(body)
            contactPermissionDeniedUntil.set(`user:${scopeKey}`, { expiresAt: Date.now() + CONTACT_PERMISSION_DENIED_TTL_MS, missingScopes })
            return { data: null, permissionDenied: true, ...(missingScopes.length ? { missingScopes } : {}) }
          }
          return { data: null, permissionDenied: false }
        }
        const user = object(body.data) && object(body.data.user) ? body.data.user : null
        const name = user ? text(user.name) || text(user.en_name) : ''
        const departmentIds = user && Array.isArray(user.department_ids)
          ? user.department_ids.map((id) => text(id)).filter(Boolean)
          : []
        const result: FeishuContactUser | null = name || departmentIds.length ? { userId: normalizedId, name, departmentIds } : null
        contactUserCache.set(cacheKey, { data: result, permissionDenied: false, expiresAt: Date.now() + CONTACT_CACHE_TTL_MS })
        return { data: result, permissionDenied: false }
      } catch {
        return { data: null, permissionDenied: false }
      }
    },
    async getContactDepartment(connection, departmentId) {
      const normalizedId = text(departmentId)
      if (!normalizedId || normalizedId === '0') return { data: null, permissionDenied: false }
      const scopeKey = `${connection.id}:${connection.appId}`
      const deniedEntry = contactPermissionDeniedUntil.get(`dept:${scopeKey}`)
      if (deniedEntry && deniedEntry.expiresAt > Date.now()) {
        return { data: null, permissionDenied: true, ...(deniedEntry.missingScopes.length ? { missingScopes: deniedEntry.missingScopes } : {}) }
      }
      trimContactCache(contactDepartmentCache)
      const cacheKey = `${scopeKey}:${normalizedId}`
      const cached = contactDepartmentCache.get(cacheKey)
      if (cached) {
        contactDepartmentCache.delete(cacheKey)
        contactDepartmentCache.set(cacheKey, cached)
        return { data: cached.data, permissionDenied: cached.permissionDenied, ...(cached.missingScopes?.length ? { missingScopes: cached.missingScopes } : {}) }
      }
      try {
        const token = await tenantToken(connection)
        const response = await fetchImpl(
          `https://open.feishu.cn/open-apis/contact/v3/departments/${encodeURIComponent(normalizedId)}?department_id_type=department_id`,
          { signal: AbortSignal.timeout(5_000), headers: { authorization: `Bearer ${token}` } },
        )
        const body = await response.json().catch(() => null) as Record<string, unknown> | null
        if (!response.ok || !body || (typeof body.code === 'number' && body.code !== 0)) {
          if (isContactPermissionFailure(response.status, body)) {
            const missingScopes = extractMissingScopes(body)
            contactPermissionDeniedUntil.set(`dept:${scopeKey}`, { expiresAt: Date.now() + CONTACT_PERMISSION_DENIED_TTL_MS, missingScopes })
            return { data: null, permissionDenied: true, ...(missingScopes.length ? { missingScopes } : {}) }
          }
          return { data: null, permissionDenied: false }
        }
        const dept = object(body.data) && object(body.data.department) ? body.data.department : null
        const name = dept ? text(dept.name) : ''
        const result: FeishuContactDepartment | null = name ? { departmentId: normalizedId, name } : null
        contactDepartmentCache.set(cacheKey, { data: result, permissionDenied: false, expiresAt: Date.now() + CONTACT_CACHE_TTL_MS })
        return { data: result, permissionDenied: false }
      } catch {
        return { data: null, permissionDenied: false }
      }
    },
    async queryApprovalInstances(connection, userId) {
      const cacheKey = `${connection.id}:${connection.revision}:${userId}`
      const now = Date.now()
      for (const [key, entry] of instanceQueries) if (entry.expiresAt <= now) instanceQueries.delete(key)
      const cached = instanceQueries.get(cacheKey)
      if (cached) {
        instanceQueries.delete(cacheKey)
        instanceQueries.set(cacheKey, cached)
        return cached.instances
      }
      const token = await tenantToken(connection)
      const instances: Record<string, unknown>[] = []
      let pageToken = ''
      do {
        const url = new URL('https://open.feishu.cn/open-apis/approval/v4/instances/query')
        url.searchParams.set('page_size', '100')
        url.searchParams.set('user_id_type', 'user_id')
        if (pageToken) url.searchParams.set('page_token', pageToken)
        const response = await fetchImpl(url, {
          method: 'POST', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ user_id: userId, instance_status: 'APPROVED', locale: 'zh-CN' }),
        })
        const body = await responseJson(response, '查询飞书关联审批实例失败')
        const data = object(body.data) ? body.data : {}
        if (Array.isArray(data.instance_list)) instances.push(...data.instance_list.filter(object))
        pageToken = data.has_more === true ? text(data.page_token) : ''
      } while (pageToken && instances.length < 500)
      instanceQueries.set(cacheKey, { instances, expiresAt: Date.now() + 30_000 })
      while (instanceQueries.size > MAX_INSTANCE_QUERY_CACHE_ENTRIES) {
        const oldestKey = instanceQueries.keys().next().value
        if (typeof oldestKey !== 'string') break
        instanceQueries.delete(oldestKey)
      }
      return instances
    },
    async subscribeApproval(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}/subscribe`, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' } })
      await responseJson(response, '订阅飞书审批事件失败')
    },
    async exchangeOauthCode(connection, code) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', client_id: connection.appId, client_secret: connection.appSecret, code, redirect_uri: connection.oauthRedirectUrl }),
      })
      const body = await responseJson(response, '飞书用户授权失败')
      const token = text(body.access_token)
      if (!token) throw new HttpError(502, '飞书未返回 user_access_token')
      return token
    },
    async getUserInfo(accessToken) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v1/user_info', { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${accessToken}` } })
      const body = await responseJson(response, '获取飞书用户信息失败')
      if (!object(body.data)) throw new HttpError(502, '飞书用户信息响应缺少 data')
      return body.data
    },
    async uploadFile(connection, name, content, mimeType) {
      if (content.byteLength > MAX_ATTACHMENT_BYTES) throw new HttpError(413, `附件 ${name} 超过飞书 50 MB 限制`)
      try {
        const token = await tenantToken(connection)
        const form = new FormData()
        form.append('name', name)
        form.append('type', 'attachment')
        form.append('content', new Blob([content], { type: mimeType }), name)
        const response = await fetchImpl('https://www.feishu.cn/approval/openapi/v2/file/upload', { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${token}` }, body: form })
        const body = await responseJson(response, `上传飞书附件 ${name} 失败`)
        const code = object(body.data) ? text(body.data.code) : ''
        if (!code) throw new HttpError(502, `飞书未返回附件 ${name} 的 code`)
        return code
      } catch (error) {
        if (timeoutError(error) || (error instanceof HttpError && error.status === 504)) throw new HttpError(504, '飞书附件上传超时，请稍后重试')
        throw error
      }
    },
    async recoverInstance(connection, input) {
      return recoverInstanceCode(connection, await tenantToken(connection), input)
    },
    async createInstance(connection, input) {
      let token: string
      try { token = await tenantToken(connection) }
      catch (error) { throw new FeishuCreateRejected(409, `提交前获取飞书凭证失败：${errorText(error)}`) }
      try {
        const response = await fetchImpl('https://open.feishu.cn/open-apis/approval/v4/instances?user_id_type=user_id', {
          method: 'POST', signal: AbortSignal.timeout(FEISHU_INSTANCE_CREATE_TIMEOUT_MS), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ approval_code: connection.approvalCode, user_id: input.userId, uuid: input.uuid, form: JSON.stringify(input.form) }),
        })
        const raw = await response.json().catch(() => null) as Record<string, unknown> | null
        // A non-zero or malformed create response is not proof that no side
        // effect occurred. Only failures known to precede this request unlock.
        if (!response.ok || !raw || raw.code !== 0) throw new HttpError(504, '飞书提交结果待确认，请核对回执')
        const instanceCode = object(raw.data) ? text(raw.data.instance_code) : ''
        if (!instanceCode) throw new HttpError(502, '飞书未返回审批 instance_code')
        return instanceCode
      } catch (error) {
        if (error instanceof FeishuCreateRejected) throw error
        try { const recovered = await recoverInstanceCode(connection, token, input); if (recovered) return recovered } catch { /* Preserve the original creation error. */ }
        throw new HttpError(504, '飞书提交结果待确认，请核对回执')
      }
    },
    async resubmitTask(connection, input) {
      let token: string
      try { token = await tenantToken(connection) }
      catch (error) { throw new HttpError(409, `重新提交前获取飞书凭证失败：${errorText(error)}`) }
      try {
        const response = await fetchImpl('https://open.feishu.cn/open-apis/approval/v4/tasks/resubmit?user_id_type=user_id', {
          method: 'POST',
          signal: AbortSignal.timeout(FEISHU_INSTANCE_CREATE_TIMEOUT_MS),
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            approval_code: input.approvalCode,
            instance_code: input.instanceCode,
            user_id: input.userId,
            task_id: input.taskId,
            form: JSON.stringify(input.form),
            ...(input.comment ? { comment: input.comment } : {}),
          }),
        })
        const body = await response.json().catch(() => null) as Record<string, unknown> | null
        if (response.ok && body?.code === 0) return
        // A structured non-zero Feishu response means the API rejected the
        // operation. Network failures, 5xx responses, and malformed responses
        // may happen after Feishu accepted it, so callers must reconcile them
        // instead of sending the same task again.
        if (response.status < 500 && body && typeof body.code === 'number' && body.code !== 0) {
          throw new HttpError(409, text(body.msg) || '飞书拒绝重新提交审批任务')
        }
        throw new HttpError(504, '飞书重新提交结果待确认，请稍后刷新审批状态；为避免重复重提，当前修订暂不能再次提交')
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) throw error
        throw new HttpError(504, '飞书重新提交结果待确认，请稍后刷新审批状态；为避免重复重提，当前修订暂不能再次提交')
      }
    },
  }
}

