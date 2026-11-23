import type { IdentityBridge, IdentityConnection } from '@trada/feishu-identity'
import type {
  FeishuConnectionConfig,
  FeishuApiClient,
  FeishuFormWidget,
  FeishuApprovalInstance,
  FeishuApprovalDefinition,
  FeishuUserInfo,
} from './feishuIntegrationTypes.js'
import type { ProviderCredential } from './sealFeishuCredentialDao.js'
import type { CanonicalSealPromotionInput, VerifiedSealEvent } from './feishuStoreContracts.js'
import { verifyLegacyEvent, queueLegacyEvent, queueVerifiedEvent, processPendingVerifiedEvent, claimLegacyEventOwner } from './sealFeishuEventIngress.js'
import { sealFeishuAuthorizeUrl, parseSealFeishuBindingState } from './sealFeishuOAuthState.js'
import { prepareLegacyApplicantEvidence, verifyCutoverRecoveryApplicant, verifyOwnedNativeEvidence } from './sealFeishuLegacyIdentity.js'
import { resolveSharedApplicant } from './sealFeishuIdentityResolution.js'
import { listFeishuNotices, acknowledgeFeishuNotice } from './sealFeishuNoticeAccess.js'

export type { FeishuConnectionConfig, FeishuApiClient } from './feishuIntegrationTypes.js'

import { createHmac } from 'node:crypto'

import { UnsupportedContractFormatError, type PdfConverter } from './documentConverter.js'
import { FEISHU_SHARED_USER_ID_REQUIRED, HttpError } from './httpError.js'
import { stampRequirements } from './stampRequirements.js'
import type { Repository, SealActor } from './repository.js'
import type { FeishuStore, QueuedFeishuEvent } from './feishuStore.js'
import type { PreviewPdfRenderer } from './previewPdf.js'
import type {
  FeishuApprovalOptionControl,
  FeishuApprovalFieldMapping,
  FeishuCompanyOptionMapping,
  FeishuStampOptionMapping,
  FeishuStampApprovalProof,
} from '../shared/types.js'

class UnboundFeishuApplicantError extends HttpError {
  constructor(message: string) {
    super(409, message)
  }
}

class OfflineStampOnlyApproval extends Error {
  constructor(readonly stampOptionIds: string[], readonly stampNames: string[], readonly companyName: string, readonly sealReason: string) {
    super('审批仅包含线下用章，不导入 Seal')
  }
}

function approvalDefinitionWidgets(value: unknown): Array<Record<string, unknown>> {
  let candidate = value
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    candidate = (candidate as Record<string, unknown>).form_content
  }
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown
    } catch {
      throw new Error('飞书审批定义表单 JSON 无法解析')
    }
  }
  return Array.isArray(candidate)
    ? candidate.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : []
}

function approvalDefinitionOptionControls(definition: FeishuApprovalDefinition): FeishuApprovalOptionControl[] {
  return approvalDefinitionWidgets(definition.form).flatMap((widget) => {
    const optionsValue = Array.isArray(widget.option) ? widget.option : Array.isArray(widget.value) ? widget.value : []
    const options = optionsValue.flatMap((rawOption) => {
      if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) return []
      const option = rawOption as Record<string, unknown>
      const id = textValue(option.key ?? option.value ?? option.id)
      const label = textValue(option.text ?? option.name ?? option.label)
      return id && label ? [{ id, label }] : []
    })
    const id = textValue(widget.id ?? widget.custom_id)
    if (!id) return []
    return [{
      id,
      name: textValue(widget.name),
      type: textValue(widget.type),
      options,
    }]
  })
}

function requireSuccessfulResponse(payload: unknown, fallbackMessage: string): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(fallbackMessage)
  }
  const body = payload as Record<string, unknown>
  if (typeof body.code === 'number' && body.code !== 0) {
    throw new Error(typeof body.msg === 'string' ? body.msg : fallbackMessage)
  }
  return body
}

async function responseJson(response: Response, fallbackMessage: string) {
  if (!response.ok) {
    throw new Error(`${fallbackMessage}（HTTP ${response.status}）`)
  }
  return requireSuccessfulResponse(await response.json(), fallbackMessage)
}

function attachmentDescriptor(value: unknown): { name: string; token: string; url: string } {
  if (typeof value === 'string') {
    return value.startsWith('https://')
      ? { name: '', token: '', url: value }
      : { name: '', token: value, url: '' }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const item = value as Record<string, unknown>
    const url = typeof item.url === 'string' ? item.url : typeof item.file_url === 'string' ? item.file_url : ''
    const token = typeof item.file_token === 'string' ? item.file_token : typeof item.token === 'string' ? item.token : ''
    const name = typeof item.name === 'string' ? item.name : typeof item.file_name === 'string' ? item.file_name : ''
    if (url || token) return { name, token, url }
  }
  throw new HttpError(400, '飞书审批附件格式无法识别')
}

function contentDispositionFileName(value: string | null) {
  if (!value) return ''
  const encoded = value.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)?.[1]?.trim().replace(/^"|"$/g, '')
  if (encoded) {
    try {
      return decodeURIComponent(encoded)
    } catch {
      // Fall through to the plain filename form.
    }
  }
  return value.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i)?.slice(1).find(Boolean)?.trim() ?? ''
}

function assertFeishuAttachmentUrl(value: string) {
  const url = new URL(value)
  const allowed = url.protocol === 'https:' && (
    url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn') ||
    url.hostname === 'larksuite.com' || url.hostname.endsWith('.larksuite.com') ||
    url.hostname === 'feishucdn.com' || url.hostname.endsWith('.feishucdn.com') ||
    url.hostname === 'larksuitecdn.com' || url.hostname.endsWith('.larksuitecdn.com')
  )
  if (!allowed) {
    throw new HttpError(400, '飞书审批附件地址不受信任')
  }
  return url
}

const MAX_FEISHU_ATTACHMENT_BYTES = 50 * 1024 * 1024

async function boundedResponseBuffer(response: Response) {
  const declaredLength = Number(response.headers.get('content-length') ?? 0)
  if (declaredLength > MAX_FEISHU_ATTACHMENT_BYTES) throw new HttpError(413, '飞书审批附件不能超过 50MB')
  if (!response.body) return Buffer.from(await response.arrayBuffer())
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_FEISHU_ATTACHMENT_BYTES) {
      await reader.cancel()
      throw new HttpError(413, '飞书审批附件不能超过 50MB')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total)
}

export function createFeishuApiClient(fetchImpl: typeof fetch = fetch): FeishuApiClient {
  const tenantTokens = new Map<string, { token: string; expiresAt: number; credentialHash: string }>()

  async function tenantToken(connection: FeishuConnectionConfig) {
    const credentialHash = createHmac('sha256', connection.appSecret).update(connection.appId).digest('base64url')
    const cached = tenantTokens.get(connection.id)
    if (cached && cached.credentialHash === credentialHash && cached.expiresAt > Date.now() + 60_000) return cached.token
    const response = await fetchImpl('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: connection.appId, app_secret: connection.appSecret }),
    })
    const body = await responseJson(response, '获取飞书 tenant_access_token 失败')
    const token = typeof body.tenant_access_token === 'string' ? body.tenant_access_token : ''
    if (!token) throw new Error('飞书未返回 tenant_access_token')
    const expireSeconds = typeof body.expire === 'number' ? body.expire : 3600
    tenantTokens.set(connection.id, { token, expiresAt: Date.now() + expireSeconds * 1000, credentialHash })
    return token
  }

  return {
    async subscribeApproval(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}/subscribe`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
        body: '{}',
      })
      await responseJson(response, '订阅飞书审批事件失败')
    },
    async getApprovalDefinitionOptions(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(
        `https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}?locale=zh-CN&user_id_type=user_id`,
        { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' } },
      )
      const body = await responseJson(response, '获取飞书审批定义失败')
      const data = body.data
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('飞书审批定义响应缺少 data')
      return approvalDefinitionOptionControls(data as FeishuApprovalDefinition)
    },
    async getApprovalInstance(connection, instanceCode) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/instances/${encodeURIComponent(instanceCode)}?user_id_type=user_id`, {
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      })
      const body = await responseJson(response, '获取飞书审批实例失败')
      const data = body.data
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('飞书审批实例响应缺少 data')
      return data as FeishuApprovalInstance
    },
    async exchangeOauthCode(connection, code) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: connection.appId,
          client_secret: connection.appSecret,
          code,
          redirect_uri: connection.oauthRedirectUrl,
        }),
      })
      const body = await responseJson(response, '飞书用户授权失败')
      const token = typeof body.access_token === 'string' ? body.access_token : ''
      if (!token) throw new Error('飞书未返回 user_access_token')
      return token
    },
    async getUserInfo(userAccessToken) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { authorization: `Bearer ${userAccessToken}`, 'content-type': 'application/json; charset=utf-8' },
      })
      const body = await responseJson(response, '获取飞书用户信息失败')
      const data = body.data
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('飞书用户信息响应缺少 data')
      return data as FeishuUserInfo
    },
    async downloadAttachment(connection, value) {
      const descriptor = attachmentDescriptor(value)
      const accessToken = descriptor.token ? await tenantToken(connection) : ''
      let url = descriptor.token
        ? new URL(`https://open.feishu.cn/open-apis/drive/v1/files/${encodeURIComponent(descriptor.token)}/download`)
        : assertFeishuAttachmentUrl(descriptor.url)
      let response: Response | null = null
      for (let redirectCount = 0; redirectCount < 4; redirectCount += 1) {
        response = await fetchImpl(url, {
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
          headers: accessToken && url.hostname === 'open.feishu.cn' ? { authorization: `Bearer ${accessToken}` } : undefined,
        })
        if (response.status < 300 || response.status >= 400) break
        const location = response.headers.get('location')
        if (!location) throw new Error('飞书审批附件重定向缺少地址')
        url = assertFeishuAttachmentUrl(new URL(location, url).toString())
      }
      if (!response) throw new Error('下载飞书审批附件失败')
      if (!response.ok) throw new Error(`下载飞书审批附件失败（HTTP ${response.status}）`)
      return {
        buffer: await boundedResponseBuffer(response),
        originalName: descriptor.name || contentDispositionFileName(response.headers.get('content-disposition')) || '飞书审批附件.pdf',
        mimeType: response.headers.get('content-type') ?? 'application/octet-stream',
      }
    },
  }
}

function widgetValue(widgets: FeishuFormWidget[], id: string): unknown {
  return widgets.find((widget) => widget.id === id)?.value
}

function attachmentNames(value: unknown, attachmentCount: number): string[] {
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean)
  if (typeof value !== 'string') return []
  const trimmed = value.trim()
  const quote = trimmed[0]
  if (attachmentCount <= 1) {
    const name = (quote === "'" || quote === '"') && trimmed.endsWith(quote) ? trimmed.slice(1, -1).trim() : trimmed
    return name ? [name] : []
  }
  if ((quote === "'" || quote === '"') && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1).split(new RegExp(`${quote}\\s*,\\s*${quote}`)).map((name) => name.trim()).filter(Boolean)
  }
  return trimmed.split(',').map((name) => name.trim()).filter(Boolean)
}

function namedAttachmentValues(widget: FeishuFormWidget | undefined): unknown[] {
  const values = attachmentValues(widget?.value)
  const names = attachmentNames(widget?.ext, values.length)
  return values.map((value, index) => {
    const name = names[index]
    if (!name) return value
    if (typeof value === 'string') {
      return value.startsWith('https://') ? { name, url: value } : { name, file_token: value }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const item = value as Record<string, unknown>
      return item.name || item.file_name ? value : { ...item, name }
    }
    return value
  })
}

function optionIds(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(optionIds)
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>
    return optionIds(item.id ?? item.value ?? item.option_id)
  }
  return []
}

function namedMapping<T>(
  mappings: Record<string, T>,
  option: string,
  displayName: (mapping: T) => unknown,
): { optionId: string; mapping: T } | undefined {
  const direct = mappings[option]
  if (direct) return { optionId: option, mapping: direct }
  const matches = Object.entries(mappings).filter(([, mapping]) => textValue(displayName(mapping)) === option)
  if (matches.length !== 1) return undefined
  const [optionId, mapping] = matches[0]
  return { optionId, mapping }
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join('、')
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>
    return textValue(item.text ?? item.value ?? item.name)
  }
  return ''
}

function formWidgets(instance: FeishuApprovalInstance): FeishuFormWidget[] {
  if (Array.isArray(instance.form)) return instance.form
  if (typeof instance.form !== 'string') return []
  try {
    const parsed = JSON.parse(instance.form) as unknown
    return Array.isArray(parsed) ? parsed as FeishuFormWidget[] : []
  } catch {
    throw new HttpError(400, '飞书审批表单 JSON 无法解析')
  }
}

function attachmentValues(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value ? [value] : []
}

export class FeishuApprovalImporter {
  private readonly connections: FeishuConnectionConfig[]

  constructor(
    private readonly repository: Repository,
    private readonly store: FeishuStore,
    configuredConnections: FeishuConnectionConfig[],
    private readonly api: FeishuApiClient,
    private readonly pdfConverter: PdfConverter,
    private readonly previewPdfRenderer: PreviewPdfRenderer,
    private readonly identityBridge?: IdentityBridge,
    private readonly verifyLegacyRecipient?: (input: {tenantKey:string;userId:string;authUserId:string}) => Promise<boolean>,
  ) {
    const configuredById = new Map(configuredConnections.map((connection) => [connection.id, connection]))
    for (const stored of store.listConnectionConfigs()) {
      const bootstrapped = configuredById.get(stored.id)
      configuredById.set(stored.id, {
        ...bootstrapped,
        ...stored,
        fields: bootstrapped?.fields ?? { company: '', stampTypes: '', reason: '', attachments: '' },
        companyOptions: bootstrapped?.companyOptions ?? {},
        stampMappings: bootstrapped?.stampMappings,
        stampOptions: bootstrapped?.stampOptions,
        ignoredStampOptionIds: bootstrapped?.ignoredStampOptionIds,
        ignoredStampOptionLabels: bootstrapped?.ignoredStampOptionLabels,
      })
    }
    this.connections = Array.from(configuredById.values()).map((connection) => {
      const saved = store.getConnectionMapping(connection.id)
      return saved ? {
        ...connection,
        fields: saved.fields,
        companyOptions: saved.companyOptions,
        stampMappings: saved.stampMappings,
        ignoredStampOptionIds: saved.ignoredStampOptionIds,
        ignoredStampOptionLabels: saved.ignoredStampOptionLabels,
      } : connection
    })
  }

  publicConnections() { return this.connections.filter((connection) => connection.enabled !== false).map(({ id, name }) => ({ id, name })) }

  async subscribeAll() {
    for (const connection of this.connections.filter((item) => item.enabled !== false)) {
      try {
        await this.api.subscribeApproval(this.activeConnection(connection.id))
      } catch (error) {
        console.error('Seal 飞书审批订阅失败', {
          connectionId: connection.id,
          message: error instanceof Error ? error.message : '未知错误',
        })
      }
    }
  }

  async resumeQueuedEvents() {
    for (const event of this.store.listRetryableEvents()) {
      try {
        await this.processQueuedEvent(event)
      } catch (error) {
        console.error('Seal 飞书事件重试失败', {
          connectionId: event.connectionId,
          instanceCode: event.instanceCode,
          message: error instanceof Error ? error.message : '未知错误',
        })
      }
    }
  }

  async listTerminalImportFailures(actor: SealActor, options?: { includeAcknowledged?: boolean; allowPartial?: boolean; onPartial?:()=>void }) {
    return listFeishuNotices(this.store,actor,this.verifyLegacyRecipient,options)
  }

  async retryImportFailure(failureId: string, expectedUpdatedAt: string, actor: SealActor) {
    const blocked=this.store.retryBlockedVerifiedFailure(failureId,expectedUpdatedAt,actor)
    if (blocked) { void this.processPendingVerifiedEvent(failureId).catch(()=>undefined); return blocked }
    const recovery = this.store.cutoverFailureRecovery(failureId, expectedUpdatedAt, actor)
    const verifiedApplicant = await verifyCutoverRecoveryApplicant({recovery,api:this.api,legacyConnection:id=>{
      if (!recovery) return this.legacyWebhookConnection(id)
      const active=this.activeConnection(id)
      const owner=active.tenantKey && this.store.instanceOwner({connectionId:id,tenantKey:active.tenantKey,approvalCode:recovery.approvalCode,instanceCode:recovery.instanceCode})
      return owner ? this.instanceConnection(id,recovery.approvalCode,recovery.instanceCode,'instance') : this.legacyWebhookConnection(id)
    }})
    const event = this.store.retryImportFailure(failureId, expectedUpdatedAt, actor, verifiedApplicant)
    if (event.status === 'pending') void this.processQueuedEvent(event).catch(() => { /* Failure is persisted for the inbox. */ })
    return { failureId, status: event.status === 'pending' ? 'queued' : event.status, attempts: event.attempts, retryCount: event.retryCount, updatedAt: event.updatedAt }
  }

  approvalDefinitionOptions(connectionId: string) {
    return this.api.getApprovalDefinitionOptions(this.activeConnection(connectionId))
  }

  async acknowledgeImportFailure(batchId: string, actor: SealActor) {
    return acknowledgeFeishuNotice(this.store,batchId,actor,this.verifyLegacyRecipient)
  }

  listIdentityLinks(actor: SealActor) {
    return this.store.listIdentityLinks(actor)
  }

  sharedIdentityEnabled() {return Boolean(this.identityBridge)}
  personalIdentityConnections():IdentityConnection[] {
    return this.connections.map(c=>{
      const active=this.withProvider(this.configuredConnection(c.id),this.store.credentialForNew(c.id,'definition'))
      return {module:'seal' as const,connectionId:c.id,tenantKey:active.tenantKey??'',appId:active.appId,
        name:this.store.canonicalTenantName(c.id)||active.name,enabled:active.enabled!==false}
    })
  }
  sharedIdentityConnections():IdentityConnection[] {
    return this.personalIdentityConnections().filter(c=>Boolean(c.tenantKey))
  }
  async synchronizeSharedIdentity(actor:SealActor,cookie:string) {
    if (!this.identityBridge) return
    const connections=this.sharedIdentityConnections(), results=await this.identityBridge.resolve(cookie,connections)
    for (const c of connections) {
      const result=results.find(r=>r.connectionId===c.connectionId)
      if (!result) throw new HttpError(503,'共享身份响应不完整，请重试')
      this.store.applySharedIdentity(c,result.identity,actor)
    }
  }

  bindingStatuses(actor: SealActor) {
    return this.store.listBindingStatuses(this.publicConnections(), actor)
  }

  skipIdentityBinding(connectionId: string, actor: SealActor) {
    const connection = this.activeConnection(connectionId)
    if (connection.enabled === false) throw new HttpError(409, '飞书连接已停用')
    return {
      ...this.store.skipIdentityBinding(connection.id, actor),
      connectionName: connection.name,
    }
  }

  upsertIdentityLink(input: Parameters<FeishuStore['upsertIdentityLink']>[0], actor: SealActor) {
    return this.store.upsertIdentityLink(input, actor)
  }

  deleteIdentityLink(id: string, actor: SealActor) {
    return this.store.deleteIdentityLink(id, actor)
  }

  adminConnections() {
    return this.connections.map((connection) => ({
      id: connection.id,
      name: connection.name,
      appId: connection.appId,
      appSecretConfigured: Boolean(connection.appSecret),
      verificationTokenConfigured: Boolean(connection.verificationToken),
      tenantKey: connection.tenantKey ?? '',
      approvalCode: connection.approvalCode,
      oauthRedirectUrl: connection.oauthRedirectUrl,
      enabled: connection.enabled !== false,
      fields: connection.fields,
      companyOptions: connection.companyOptions,
      stampMappings: connection.stampMappings ?? Object.fromEntries(
        Object.keys(connection.companyOptions).map((companyOptionId) => [companyOptionId, connection.stampOptions ?? {}]),
      ),
      ignoredStampOptionIds: connection.ignoredStampOptionIds ?? [],
      updatedAt: this.store.getConnectionMapping(connection.id)?.updatedAt ?? '',
      connectionUpdatedAt: this.store.getConnectionConfig(connection.id)?.updatedAt ?? '',
    }))
  }

  adminConnectionDraft(actor: SealActor) {
    const draft = this.store.getConnectionDraft(actor)
    if (!draft) return null
    return {
      id: draft.id,
      name: draft.name,
      appId: draft.appId,
      appSecretConfigured: Boolean(draft.appSecret),
      verificationTokenConfigured: Boolean(draft.verificationToken),
      tenantKey: draft.tenantKey,
      approvalCode: draft.approvalCode,
      oauthRedirectUrl: draft.oauthRedirectUrl,
      enabled: draft.enabled,
      updatedAt: draft.updatedAt,
    }
  }

  saveConnectionDraft(input: {
    id: string
    name: string
    appId: string
    appSecret?: string
    verificationToken?: string
    tenantKey: string
    approvalCode: string
    oauthRedirectUrl: string
    enabled: boolean
  }, actor: SealActor) {
    this.store.saveConnectionDraft(input, actor)
    return this.adminConnectionDraft(actor)!
  }

  async updateConnection(input: {
    id: string
    expectedUpdatedAt: string
    name: string
    appId: string
    appSecret?: string
    verificationToken?: string
    tenantKey?: string
    approvalCode: string
    oauthRedirectUrl: string
    enabled: boolean
  }, actor: SealActor) {
    const id = textValue(input.id)
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(id)) throw new HttpError(400, '连接 ID 只能包含字母、数字、下划线和连字符')
    const existing = this.connections.find((connection) => connection.id === id)
    if (existing && this.store.canonicalPromotionPlan(id).alreadyVersioned) throw new HttpError(409,'该连接已启用凭据谱系，请使用受控运维入口维护应用凭据')
    const draft = this.store.getConnectionDraft(actor)
    const matchingDraft = draft?.id === id ? draft : null
    const candidate: FeishuConnectionConfig = {
      id,
      name: textValue(input.name),
      appId: textValue(input.appId),
      appSecret: textValue(input.appSecret) || existing?.appSecret || matchingDraft?.appSecret || '',
      verificationToken: textValue(input.verificationToken) || existing?.verificationToken || matchingDraft?.verificationToken || '',
      tenantKey: textValue(input.tenantKey),
      approvalCode: textValue(input.approvalCode),
      oauthRedirectUrl: textValue(input.oauthRedirectUrl),
      enabled: input.enabled,
      fields: existing?.fields ?? { company: '', stampTypes: '', reason: '', attachments: '' },
      companyOptions: existing?.companyOptions ?? {},
      stampMappings: existing?.stampMappings ?? {},
      ignoredStampOptionIds: existing?.ignoredStampOptionIds ?? [],
      ignoredStampOptionLabels: existing?.ignoredStampOptionLabels ?? {},
    }
    if (!candidate.name || !candidate.appId || !candidate.appSecret || !candidate.verificationToken || !candidate.approvalCode || !candidate.oauthRedirectUrl) {
      throw new HttpError(400, '请完整填写飞书连接信息')
    }
    let redirectUrl: URL
    try {
      redirectUrl = new URL(candidate.oauthRedirectUrl)
    } catch {
      throw new HttpError(400, 'OAuth 回调地址无效')
    }
    if (redirectUrl.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(redirectUrl.hostname)) {
      throw new HttpError(400, 'OAuth 回调地址必须使用 HTTPS')
    }
    await this.api.subscribeApproval(candidate)
    const stored = this.store.saveConnectionConfig({
      id,
      expectedUpdatedAt: textValue(input.expectedUpdatedAt),
      name: candidate.name,
      appId: candidate.appId,
      appSecret: candidate.appSecret,
      verificationToken: candidate.verificationToken,
      tenantKey: candidate.tenantKey,
      approvalCode: candidate.approvalCode,
      oauthRedirectUrl: candidate.oauthRedirectUrl,
      enabled: candidate.enabled !== false,
      consumeDraft: Boolean(matchingDraft),
    }, actor)
    const next = { ...candidate, ...stored }
    const index = this.connections.findIndex((connection) => connection.id === id)
    if (index === -1) this.connections.push(next)
    else this.connections[index] = next
    return this.adminConnections().find((connection) => connection.id === id)!
  }

  async updateConnectionMapping(connectionId: string, input: {
    expectedUpdatedAt: string
    fields: FeishuApprovalFieldMapping
    companyOptions: Record<string, FeishuCompanyOptionMapping>
    stampMappings: Record<string, Record<string, FeishuStampOptionMapping>>
    ignoredStampOptionIds?: string[]
  }, actor: SealActor) {
    const connection = this.activeConnection(connectionId)
    const fields = {
      company: textValue(input.fields?.company),
      stampTypes: textValue(input.fields?.stampTypes),
      reason: textValue(input.fields?.reason),
      attachments: textValue(input.fields?.attachments),
      title: textValue(input.fields?.title) || undefined,
    }
    if (!fields.company || !fields.stampTypes || !fields.reason || !fields.attachments) {
      throw new HttpError(400, '公司、印章类型、用印事由和附件控件 ID 不能为空')
    }
    const approvalControls = await this.api.getApprovalDefinitionOptions(connection)
    const controlById = new Map(approvalControls.map((control) => [control.id, control]))
    const requiredFields = [
      ['company', '公司主体'],
      ['stampTypes', '印章类型'],
      ['reason', '用印事由'],
      ['attachments', '附件'],
    ] as const
    for (const [field, label] of requiredFields) {
      if (!controlById.has(fields[field])) {
        throw new HttpError(409, `飞书审批定义中已找不到当前${label}控件，请重新选择控件`)
      }
    }
    if (fields.title && !controlById.has(fields.title)) {
      throw new HttpError(409, '飞书审批定义中已找不到当前用印标题控件，请重新选择控件')
    }
    const companyControl = controlById.get(fields.company)!
    const liveCompanyOptions = new Map(companyControl.options.map((option) => [option.id, option.label]))
    if (liveCompanyOptions.size === 0) {
      throw new HttpError(409, '当前公司主体控件没有可用飞书选项，请重新选择控件')
    }
    const stampControl = approvalControls.find((control) => control.id === fields.stampTypes)
    const liveStampOptions = new Map(stampControl!.options.map((option) => [option.id, option.label]))
    if (liveStampOptions.size === 0) {
      throw new HttpError(409, '当前印章类型控件没有可用飞书选项，请重新选择控件')
    }
    const ignoredStampOptionIds = Array.from(new Set(
      (Array.isArray(input.ignoredStampOptionIds) ? input.ignoredStampOptionIds : []).map(textValue).filter(Boolean),
    ))
    for (const optionId of ignoredStampOptionIds) {
      if (!liveStampOptions.has(optionId)) {
        throw new HttpError(400, '线下用章选项必须选择当前飞书印章类型控件中的选项')
      }
    }
    const ignoredStampOptionLabels = Object.fromEntries(
      ignoredStampOptionIds.map((optionId) => [optionId, liveStampOptions.get(optionId)!]),
    )
    const ignoredStampOptionIdSet = new Set(ignoredStampOptionIds)
    const folders = new Map(this.repository.listAssetFolders(actor).map((folder) => [folder.id, folder]))
    const assets = this.repository.listAssets(actor)
    const companyOptions: Record<string, FeishuCompanyOptionMapping> = {}
    for (const [rawOptionId, rawMapping] of Object.entries(input.companyOptions ?? {})) {
      const optionId = rawOptionId.trim()
      const companyName = liveCompanyOptions.get(optionId)
      const folderId = textValue(rawMapping?.folderId)
      if (!optionId || !companyName || !folders.has(folderId)) throw new HttpError(400, '公司主体映射必须选择当前飞书选项和有效的 Seal 文件夹')
      companyOptions[optionId] = { companyName, folderId }
    }
    if (Object.keys(companyOptions).length === 0) throw new HttpError(400, '至少配置一个公司主体映射')

    const stampMappings: Record<string, Record<string, FeishuStampOptionMapping>> = {}
    for (const [companyOptionId, company] of Object.entries(companyOptions)) {
      const mappings = input.stampMappings?.[companyOptionId] ?? {}
      const normalized: Record<string, FeishuStampOptionMapping> = {}
      for (const [rawStampOptionId, rawMapping] of Object.entries(mappings)) {
        const stampOptionId = rawStampOptionId.trim()
        const assetId = textValue(rawMapping?.assetId)
        const liveStampName = liveStampOptions.get(stampOptionId)
        if (ignoredStampOptionIdSet.has(stampOptionId)) {
          throw new HttpError(400, `公司 ${company.companyName} 的线下用章选项不能同时映射到 Seal 印章`)
        }
        const matchingAsset = assets.find((asset) =>
          asset.kind === 'stamp' && asset.enabled && asset.assetId === assetId && asset.folderId === company.folderId,
        )
        if (!stampOptionId || !liveStampName || !matchingAsset) {
          throw new HttpError(400, `公司 ${company.companyName} 的印章映射必须选择该公司文件夹内启用的印章`)
        }
        normalized[stampOptionId] = { assetId, stampName: liveStampName }
      }
      if (Object.keys(normalized).length === 0 && liveStampOptions.size !== ignoredStampOptionIds.length) {
        throw new HttpError(400, `公司 ${company.companyName} 至少配置一个电子用章印章映射`)
      }
      stampMappings[companyOptionId] = normalized
    }

    const saved = this.store.saveConnectionMapping({
      connectionId, expectedUpdatedAt: textValue(input.expectedUpdatedAt), fields, companyOptions, stampMappings, ignoredStampOptionIds, ignoredStampOptionLabels,
    }, actor)
    Object.assign(connection, {
      fields: saved.fields,
      companyOptions: saved.companyOptions,
      stampMappings: saved.stampMappings,
      ignoredStampOptionIds: saved.ignoredStampOptionIds,
      ignoredStampOptionLabels: saved.ignoredStampOptionLabels,
    })
    return this.adminConnections().find((item) => item.id === connectionId)!
  }

  canReceiveApproval(authUserId: string) {
    const profile = this.repository.getProfileByAuthUserId(authUserId)
    if (!profile || profile.status !== 'active') return false
    const effective = new Set(this.repository.getPermissionState(authUserId).effectivePermissions as string[])
    return [
      'page.workbench', 'page.drafts', 'case.read', 'case.layers.manage', 'case.finalize',
      'case.download_pdf', 'asset.read', 'asset.stamp.use',
    ].every((permission) => effective.has(permission))
  }

  connection(id: string) {
    const connection = this.configuredConnection(id)
    if (connection.enabled === false) throw new HttpError(409, '飞书连接已停用')
    return connection
  }
  private configuredConnection(id: string) {
    const configured = this.connections.find((item) => item.id === id)
    if (!configured) throw new HttpError(404, '飞书连接不存在')
    const saved = this.store.getConnectionConfig(id)
    const mapping = this.store.getConnectionMapping(id)
    const connection = Object.assign(configured, saved, mapping ? { fields: mapping.fields, companyOptions: mapping.companyOptions, stampMappings: mapping.stampMappings, ignoredStampOptionIds: mapping.ignoredStampOptionIds, ignoredStampOptionLabels: mapping.ignoredStampOptionLabels } : {})
    return connection
  }

  private withProvider(base: FeishuConnectionConfig, credential: ProviderCredential | null): FeishuConnectionConfig {
    return credential ? { ...base, appId: credential.appId, appSecret: credential.appSecret,
      verificationToken: credential.verificationToken, tenantKey: credential.tenantKey, approvalCode: credential.approvalCode } : base
  }
  private activeConnection(id: string): FeishuConnectionConfig {
    return this.withProvider(this.connection(id), this.store.credentialForNew(id,'definition'))
  }
  private legacyWebhookConnection(id: string): FeishuConnectionConfig {
    return this.withProvider(this.connection(id), this.store.legacyWebhookCredential(id))
  }
  legacyEventConnection(id: string): FeishuConnectionConfig { return this.legacyWebhookConnection(id) }
  private instanceConnection(id: string, approvalCode: string, instanceCode: string, purpose: 'instance'|'attachment'|'batch-task'|'event'): FeishuConnectionConfig {
    const base=this.connection(id)
    const tenantKey=this.activeConnection(id).tenantKey??''
    return this.withProvider(base,this.store.credentialForInstance({connectionId:id,tenantKey,approvalCode,instanceCode},purpose))
  }

  verifyEvent(connection: FeishuConnectionConfig, body: unknown) { return verifyLegacyEvent(connection,body) }

  async importEvent(connectionId: string, body: unknown) {
    const queued = this.queueEvent(connectionId, body)
    return queued ? this.processQueuedEvent(queued) : null
  }

  queueEvent(connectionId: string, body: unknown) { return queueLegacyEvent(this.store,this.legacyWebhookConnection(connectionId),body) }

  canonicalEventTargets() { return {schemaVersion:1 as const,targets:this.store.canonicalEventTargets()} }
  canonicalPromotionPlan(connectionId: string) { return this.store.canonicalPromotionPlan(connectionId) }
  promoteCanonical(input: CanonicalSealPromotionInput) { return this.store.promoteCanonical(input) }

  queueVerifiedEvent(input: VerifiedSealEvent) { return queueVerifiedEvent(this.store,input) }
  private eventWorkerContext() {
    return {store:this.store,api:this.api,connection:(id:string)=>this.connection(id),
      processQueuedEvent:(event:QueuedFeishuEvent)=>this.processQueuedEvent(event)}
  }
  processPendingVerifiedEvent(idempotencyKey:string) { return processPendingVerifiedEvent(this.eventWorkerContext(),idempotencyKey) }
  async resumePendingVerifiedEvents() {
    for (const item of this.store.listPendingVerifiedInbox())
      await this.processPendingVerifiedEvent(item.idempotencyKey).catch(()=>undefined)
  }

  async processQueuedEvent(event: QueuedFeishuEvent) {
    if (!this.store.claimEvent(event.id)) return null
    try {
      await claimLegacyEventOwner(this.eventWorkerContext(),event)
      const connection = this.instanceConnection(event.connectionId,event.approvalCode,event.instanceCode,'event')
      if (connection.approvalCode !== event.approvalCode) throw new HttpError(409, '飞书审批定义已变更，无法重新导入原审批')
      const result = await this.importInstance(connection, event.instanceCode, event.applicantFeishuUserId)
      if (result.batch.status !== 'imported') {
        throw new HttpError(409, '飞书审批任务正在由其他请求导入，稍后重试')
      }
      this.store.markEventResult(event.id)
      return result
    } catch (error) {
      if (error instanceof OfflineStampOnlyApproval) {
        this.store.markEventSkipped(event.id, {
          connectionId: event.connectionId,
          instanceCode: event.instanceCode,
          stampOptionIds: error.stampOptionIds,
          stampNames: error.stampNames, companyName: error.companyName, sealReason: error.sealReason,
        })
        return null
      }
      const terminal = error instanceof UnsupportedContractFormatError || error instanceof UnboundFeishuApplicantError ||
        error instanceof Error && (error.message.includes('blocked') || error.message.includes('conflict'))
      this.store.markEventResult(event.id, error, { retryable: !terminal })
      throw error
    }
  }

  private async approvalSelection(connection: FeishuConnectionConfig, instanceCode: string, fallbackApplicant = '', requireDefinition = false) {
    const connectionSnapshot = JSON.stringify(connection)
    const storedConfigSnapshot = JSON.stringify(this.store.getConnectionConfig(connection.id))
    const storedMappingSnapshot = JSON.stringify(this.store.getConnectionMapping(connection.id))
    const validateCurrentSource = () => {
      if (JSON.stringify(this.instanceConnection(connection.id,connection.approvalCode,instanceCode,'instance')) !== connectionSnapshot || JSON.stringify(this.store.getConnectionConfig(connection.id)) !== storedConfigSnapshot || JSON.stringify(this.store.getConnectionMapping(connection.id)) !== storedMappingSnapshot) throw new HttpError(409, '飞书连接或映射已变更，请重新导入')
    }
    const instance = await this.api.getApprovalInstance(connection, instanceCode)
    validateCurrentSource()
    if (textValue(instance.status).toUpperCase() !== 'APPROVED') throw new HttpError(409, '飞书审批尚未通过')
    if (instance.approval_code !== connection.approvalCode) throw new HttpError(409, '飞书审批定义不匹配')
    await verifyOwnedNativeEvidence({store:this.store,api:this.api,connection,active:this.activeConnection(connection.id),instanceCode,instance,validateCurrentSource})
    const applicantFeishuUserId = textValue(instance.user_id || instance.open_id)
    if (fallbackApplicant && applicantFeishuUserId !== fallbackApplicant) throw new HttpError(409, '飞书审批申请人已变更，无法重新导入')
    if (!requireDefinition) this.store.rememberApplicant(connection.id, instanceCode, applicantFeishuUserId)
    const validateSharedRecipient=await resolveSharedApplicant({bridge:this.identityBridge,connection,active:this.activeConnection(connection.id),
      identityConnection:()=>this.sharedIdentityConnections().find(c=>c.connectionId===connection.id)!,userId:textValue(instance.user_id),store:this.store,repository:this.repository,validateCurrentSource})
    const widgets = formWidgets(instance)
    const companyOptionIds = optionIds(widgetValue(widgets, connection.fields.company))
    if (companyOptionIds.length !== 1) throw new HttpError(409, '每个飞书用印审批必须且只能选择一个公司主体')
    const resolvedCompany = namedMapping(connection.companyOptions, companyOptionIds[0], (mapping) => mapping.companyName)
    const sealReason = textValue(widgetValue(widgets, connection.fields.reason)) || '飞书用印审批已通过'
    const rawStampOptionIds = optionIds(widgetValue(widgets, connection.fields.stampTypes))
    const ignoredStampOptionIds = new Set(connection.ignoredStampOptionIds ?? [])
    let stampOptionIds = rawStampOptionIds
    let currentStampOptionLabels = new Map<string, string>()
    let stampControl: FeishuApprovalOptionControl | undefined
    const configuredStampOptionIds = new Set([
      ...ignoredStampOptionIds,
      ...Object.keys(connection.stampOptions ?? {}),
      ...Object.values(connection.stampMappings ?? {}).flatMap((mappings) => Object.keys(mappings)),
    ])
    if (requireDefinition || ignoredStampOptionIds.size > 0 || rawStampOptionIds.length > 1) {
      const controls = await this.api.getApprovalDefinitionOptions(connection)
      validateCurrentSource()
      stampControl = controls.find((control) => control.id === connection.fields.stampTypes)
      if (!stampControl) throw new HttpError(409, '无法核验当前飞书审批中的印章类型选项，请重新保存映射')
      const originalType = textValue(widgets.find((widget) => widget.id === connection.fields.stampTypes)?.type)
      if (originalType && (!['checkbox', 'checkboxV2', 'radio', 'radioV2'].includes(originalType) || originalType.startsWith('checkbox') !== stampControl.type.startsWith('checkbox'))) throw new HttpError(409, '审批用章控件类型已变更，无法核验原选项')
      const currentStampControl = stampControl
      stampOptionIds = rawStampOptionIds.map((optionId) => {
        const idMatches = currentStampControl.options.filter((option) => option.id === optionId)
        if (idMatches.length === 1) {
          if (!configuredStampOptionIds.has(optionId)) {
            throw new HttpError(409, '飞书审批中的印章类型选项尚未配置映射')
          }
          return idMatches[0]!.id
        }
        if (idMatches.length > 1) {
          throw new HttpError(409, '飞书审批中的印章类型选项无法唯一识别，请重新保存映射')
        }
        const matchingOptions = currentStampControl.options.filter((option) => option.label === optionId)
        if (matchingOptions.length !== 1) {
          throw new HttpError(409, '飞书审批中的印章类型选项无法唯一识别，请重新保存映射')
        }
        const resolvedOptionId = matchingOptions[0]!.id
        if (!configuredStampOptionIds.has(resolvedOptionId)) {
          throw new HttpError(409, '飞书审批中的印章类型选项尚未配置映射')
        }
        return resolvedOptionId
      })
      currentStampOptionLabels = new Map(stampControl.options.map((option) => [option.id, option.label]))
      for (const optionId of stampOptionIds) {
        const liveLabel = currentStampOptionLabels.get(optionId)
        if (!liveLabel) throw new HttpError(409, '飞书审批中的印章类型选项无法唯一识别，请重新保存映射')
        if (ignoredStampOptionIds.has(optionId) && connection.ignoredStampOptionLabels?.[optionId] !== liveLabel) {
          throw new HttpError(409, '飞书审批中的线下用章选项已变更，请重新保存映射')
        }
      }
    }
    stampOptionIds = [...new Set(stampOptionIds)]
    const offlineStampOptionIds = stampOptionIds.filter((id) => ignoredStampOptionIds.has(id))
    const electronicStampOptionIds = stampOptionIds.filter((id) => !ignoredStampOptionIds.has(id))
    if (offlineStampOptionIds.length > 0 && electronicStampOptionIds.length === 0) {
      if (requireDefinition) throw new HttpError(409, '当前审批仅含线下用章，无法核验原电子用章任务')
      throw new OfflineStampOnlyApproval(offlineStampOptionIds, offlineStampOptionIds.map(id => currentStampOptionLabels.get(id)!), resolvedCompany?.mapping.companyName ?? '', sealReason)
    }
    if (!resolvedCompany) throw new HttpError(409, '飞书审批中的公司主体尚未配置映射')
    const { optionId: companyOption, mapping: company } = resolvedCompany
    const companyStampMappings = connection.stampMappings?.[companyOption]
    const electronicStampMappings = electronicStampOptionIds.map((optionId) => ({
      optionId,
      mapping: connection.stampMappings
        ? namedMapping(companyStampMappings ?? {}, optionId, (mapping) => mapping.stampName)?.mapping
        : namedMapping(connection.stampOptions ?? {}, optionId, (mapping) => mapping.stampName)?.mapping,
    }))
    if (ignoredStampOptionIds.size > 0) {
      for (const { optionId, mapping } of electronicStampMappings) {
        if (!mapping?.stampName || currentStampOptionLabels.get(optionId) !== mapping.stampName) {
          throw new HttpError(409, '飞书审批中的电子用章选项已变更，请重新保存映射')
        }
      }
    }
    const allowedStampAssetIds = electronicStampMappings
      .map(({ mapping }) => mapping?.assetId)
      .filter((id): id is string => Boolean(id))
    if (allowedStampAssetIds.length !== electronicStampOptionIds.length) {
      throw new HttpError(409, '飞书审批中的印章类型尚未完整配置映射')
    }
    if (allowedStampAssetIds.length === 0) throw new HttpError(409, '飞书审批中的印章类型尚未完整配置映射')
    validateCurrentSource()
    const stampApprovalProof: FeishuStampApprovalProof | undefined = stampControl ? {
      version: 1, source: 'approval_definition', widgetId: stampControl.id, controlType: stampControl.type,
      selectedElectronicOptions: electronicStampMappings.map(({ optionId, mapping }) => ({ optionId, assetId: mapping!.assetId })),
    } : undefined
    if (stampApprovalProof && stampRequirements({ feishuStampApproval: stampApprovalProof }, allowedStampAssetIds).stampRequirementStatus !== 'verified') throw new HttpError(409, '无法核验审批用章映射，请检查所选印章配置')
    const legacyEvidence = await prepareLegacyApplicantEvidence({connection,active:this.activeConnection(connection.id),instance,instanceCode,
      store:this.store,api:this.api,legacyConnection:()=>this.legacyWebhookConnection(connection.id),validateCurrentSource,verifyLegacyRecipient:this.verifyLegacyRecipient})
    return {
      connectionId: connection.id, approvalCode: connection.approvalCode, instanceCode, applicantFeishuUserId,
      companyName: company.companyName, companyFolderId: company.folderId ?? '',
      title: connection.fields.title ? textValue(widgetValue(widgets, connection.fields.title)) : `飞书用印审批 ${instanceCode}`,
      sealReason, allowedStampAssetIds, offlineStampOptionIds, stampApprovalProof, ...legacyEvidence, validateCurrentSource, validateSharedRecipient,
      attachmentValues: namedAttachmentValues(widgets.find((widget) => widget.id === connection.fields.attachments)),
    }
  }

  async importInstance(connection: FeishuConnectionConfig, instanceCode: string, fallbackApplicant = '') {
    const { attachmentValues, ...selection } = await this.approvalSelection(connection, instanceCode, fallbackApplicant)
    const applicantFailure = this.store.recordUnboundApprovalIfNeeded(selection)
    if (applicantFailure) throw new UnboundFeishuApplicantError(applicantFailure)
    const attachments = await Promise.all(attachmentValues.map((value) => this.api.downloadAttachment(connection, value)))
    return this.store.importApproval({
      ...selection, attachments, pdfConverter: this.pdfConverter, previewPdfRenderer: this.previewPdfRenderer,
    })
  }

  async verifyStampRequirements(caseId: string, actor: SealActor) {
    const context = this.store.stampVerificationContext(caseId, actor)
    const connection = this.instanceConnection(context.connectionId,context.approvalCode,context.instanceCode,'batch-task')
    if (connection.approvalCode !== context.approvalCode) throw new HttpError(409, '审批流程已变更，无法核验历史用章任务')
    const selection = await this.approvalSelection(connection, context.instanceCode, context.applicantFeishuUserId, true)
    selection.validateCurrentSource()
    return this.store.confirmStampRequirements(context, selection, actor)
  }

  authorizeUrl(connectionId: string, actor: SealActor, popup = false) {
    const connection=this.activeConnection(connectionId)
    const context=this.store.credentialForNew(connection.id,'oauth')?.versionId??'legacy-unversioned'
    return sealFeishuAuthorizeUrl(connection,actor.authUserId,context,popup,Boolean(this.store.canonicalTenantName(connection.id)))
  }

  isPopupBindingState(connectionId: string, state: string): boolean {
    try { return this.parseBindingState(this.activeConnection(connectionId), state).popup === true }
    catch { return false }
  }

  private parseBindingState(connection: FeishuConnectionConfig, state: string) {
    const context=this.store.credentialForNew(connection.id,'oauth')?.versionId??'legacy-unversioned'
    return parseSealFeishuBindingState(connection,context,state)
  }

  async completeBinding(connectionId: string, code: string, state: string, currentActor: SealActor, cookie = '') {
    const connection = this.activeConnection(connectionId)
    if (connection.enabled === false) throw new HttpError(409, '飞书连接已停用')
    const parsed = this.parseBindingState(connection, state)
    const authUserId = textValue(parsed.authUserId)
    if (!authUserId) throw new HttpError(401, '飞书绑定已过期')
    if (authUserId !== currentActor.authUserId) throw new HttpError(403, '飞书绑定状态与当前 Seal 登录用户不匹配')
    const profile = this.repository.getProfileByAuthUserId(authUserId)
    if (!profile || profile.status !== 'active') throw new HttpError(403, 'Seal 用户不存在或已停用')
    const accessToken = await this.api.exchangeOauthCode(connection, code)
    const user = await this.api.getUserInfo(accessToken)
    if (connection.tenantKey && user.tenant_key !== connection.tenantKey) throw new HttpError(409, '飞书用户不属于当前连接的租户')
    if (this.identityBridge && connection.tenantKey && !textValue(user.user_id)) throw new HttpError(409, '飞书未返回可跨应用复用的 user_id，请检查应用权限后重新绑定', FEISHU_SHARED_USER_ID_REQUIRED)
    const feishuUserId = textValue(user.user_id || user.open_id)
    if (!feishuUserId) throw new HttpError(409, '飞书未返回可绑定的用户 ID')
    if (this.identityBridge && connection.tenantKey && user.tenant_key===connection.tenantKey && textValue(user.user_id)) {
      const proof={module:'seal' as const,connectionId:connection.id,appId:connection.appId,tenantKey:connection.tenantKey,name:this.store.canonicalTenantName(connection.id)||connection.name,enabled:true,idType:'user_id' as const,userId:textValue(user.user_id),displayName:textValue(user.name)||'飞书用户',verification:'oauth-user-info' as const}
      const shared=await this.identityBridge.record(cookie,proof)
      this.store.applySharedIdentity(proof,shared,currentActor)
    }
    return this.store.upsertIdentityLink({
      connectionId: connection.id,
      feishuUserId,
      feishuUserName: textValue(user.name),
      authUserId,
    }, { authUserId, username: profile.username, displayName: profile.displayName }, { selfService: true })
  }
}
