import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createQwenContractRecognizer, type ContractRecognitionResult, type ContractRecognizer, type QwenContractRecognizerOptions } from './contractRecognition.js'
import { HttpError } from './httpError.js'
import { DEFAULT_QWEN_MODEL, QWEN_BASE_URL, QWEN_CONTRACT_MODEL_OPTIONS, QWEN_CONTRACT_MODELS, qwenThinkingParameter } from './qwenModels.js'

export { DEFAULT_QWEN_MODEL, QWEN_BASE_URL, QWEN_CONTRACT_MODEL_OPTIONS, QWEN_CONTRACT_MODELS } from './qwenModels.js'

// Keep the original AAD so an existing encrypted DeepSeek envelope can be read and safely retired.
const AAD = Buffer.from('richer-api-settings:v1', 'utf8')

export type QwenApiConfiguration = Omit<QwenContractRecognizerOptions, 'fetchImpl'> & { enabled: boolean }

export type ApiSettingsStatus = {
  provider: 'qwen'
  configured: boolean
  enabled: boolean
  baseUrl: string
  model: string
  timeoutMs: number
  source: 'system_settings' | 'environment' | 'none'
  updatedAt: string | null
  models: Array<{ id: string; label: string; family: string }>
}

export type ApiSettingsConnectionResult = {
  ok: true
  provider: 'qwen'
  model: string
  checkedAt: string
}

export type UpdateApiSettingsInput = {
  enabled: boolean
  apiKey?: string
  baseUrl: string
  model: string
  timeoutMs: number
}

type StoredApiSettings = {
  version: 2
  qwen: QwenApiConfiguration
  updatedAt: string
  updatedByAuthUserId: string
}

type LegacyStoredApiSettings = {
  version: 1
  deepSeek: unknown
  updatedAt: string
  updatedByAuthUserId: string
}

type EncryptedEnvelope = {
  version: 1
  iv: string
  tag: string
  ciphertext: string
}

export interface ApiSettingsStore {
  getStatus(): Promise<ApiSettingsStatus>
  getEffectiveQwen(): Promise<QwenApiConfiguration | null>
  updateQwen(input: UpdateApiSettingsInput, actorAuthUserId: string): Promise<ApiSettingsStatus>
  testQwen(input: UpdateApiSettingsInput): Promise<ApiSettingsConnectionResult>
}

function publicStatus(configuration: QwenApiConfiguration | null, source: ApiSettingsStatus['source'], updatedAt: string | null): ApiSettingsStatus {
  return {
    provider: 'qwen',
    configured: Boolean(configuration?.apiKey),
    enabled: Boolean(configuration?.enabled && configuration.apiKey),
    baseUrl: configuration?.baseUrl ?? QWEN_BASE_URL,
    model: configuration?.model ?? DEFAULT_QWEN_MODEL,
    timeoutMs: configuration?.timeoutMs ?? 45_000,
    source,
    updatedAt,
    models: QWEN_CONTRACT_MODEL_OPTIONS.map((option) => ({ ...option })),
  }
}

export function normalizeQwenBaseUrl(value: string) {
  let baseUrl: URL
  try { baseUrl = new URL(value.trim()) } catch { throw new HttpError(400, 'API 地址必须是有效 URL') }
  const pathName = baseUrl.pathname.replace(/\/+$/u, '')
  if (
    baseUrl.protocol !== 'https:' ||
    baseUrl.hostname.toLowerCase() !== 'dashscope.aliyuncs.com' ||
    baseUrl.port ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash ||
    pathName !== '/compatible-mode/v1'
  ) throw new HttpError(400, 'API 地址仅支持千问官方 OpenAI 兼容 HTTPS 地址')
  return `${baseUrl.origin}${pathName}`
}

function validateConfiguration(input: UpdateApiSettingsInput, currentApiKey: string) {
  const apiKey = input.apiKey?.trim() || currentApiKey
  if (apiKey && (apiKey.length < 16 || apiKey.length > 500 || /\s/u.test(apiKey))) throw new HttpError(400, 'API Key 格式无效')
  if (input.enabled && !apiKey) throw new HttpError(400, '启用千问前必须填写 API Key')
  const model = input.model.trim()
  if (!QWEN_CONTRACT_MODELS.includes(model)) throw new HttpError(400, '请选择当前支持视觉输入和结构化输出的千问模型')
  if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 120_000) throw new HttpError(400, '超时时间必须在 1000 到 120000 毫秒之间')
  return { enabled: input.enabled, apiKey, baseUrl: normalizeQwenBaseUrl(input.baseUrl), model, timeoutMs: input.timeoutMs }
}

export class EncryptedFileApiSettingsStore implements ApiSettingsStore {
  private readonly encryptionKey: Buffer

  constructor(
    private readonly filePath: string,
    encryptionSecret: string,
    private readonly environmentFallback: QwenApiConfiguration | null,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.encryptionKey = createHash('sha256').update(AAD).update('\0').update(encryptionSecret).digest()
  }

  private encrypt(settings: StoredApiSettings): EncryptedEnvelope {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv)
    cipher.setAAD(AAD)
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(settings), 'utf8'), cipher.final()])
    return { version: 1, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ciphertext: ciphertext.toString('base64url') }
  }

  private decrypt(envelope: EncryptedEnvelope): StoredApiSettings | LegacyStoredApiSettings {
    if (envelope.version !== 1 || !envelope.iv || !envelope.tag || !envelope.ciphertext) throw new Error('Richer API 设置文件格式无效')
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(envelope.iv, 'base64url'))
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'))
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(plaintext) as StoredApiSettings | LegacyStoredApiSettings
    if (parsed.version === 2 && parsed.qwen && typeof parsed.updatedAt === 'string') return parsed
    if (parsed.version === 1 && parsed.deepSeek && typeof parsed.updatedAt === 'string') return parsed
    throw new Error('Richer API 设置内容无效')
  }

  private async readStored(): Promise<StoredApiSettings | LegacyStoredApiSettings | null> {
    try {
      return this.decrypt(JSON.parse(await readFile(this.filePath, 'utf8')) as EncryptedEnvelope)
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  }

  private qwenConfiguration(stored: StoredApiSettings | LegacyStoredApiSettings | null) {
    return stored?.version === 2 ? stored.qwen : null
  }

  async getStatus() {
    const stored = await this.readStored()
    const qwen = this.qwenConfiguration(stored)
    if (qwen) return publicStatus(qwen, 'system_settings', stored!.updatedAt)
    return publicStatus(this.environmentFallback, this.environmentFallback ? 'environment' : 'none', null)
  }

  async getEffectiveQwen() {
    const stored = await this.readStored()
    const configuration = this.qwenConfiguration(stored) ?? this.environmentFallback
    return configuration?.enabled && configuration.apiKey ? configuration : null
  }

  async updateQwen(input: UpdateApiSettingsInput, actorAuthUserId: string) {
    const stored = await this.readStored()
    const current = this.qwenConfiguration(stored) ?? this.environmentFallback
    const qwen = validateConfiguration(input, current?.apiKey ?? '')
    const updatedAt = new Date().toISOString()
    const payload: StoredApiSettings = { version: 2, qwen, updatedAt, updatedByAuthUserId: actorAuthUserId }
    const parent = path.dirname(this.filePath)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const temporaryPath = path.join(parent, `.${path.basename(this.filePath)}.${randomUUID()}.tmp`)
    await writeFile(temporaryPath, JSON.stringify(this.encrypt(payload)), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, this.filePath)
    await chmod(this.filePath, 0o600)
    return publicStatus(qwen, 'system_settings', updatedAt)
  }

  async testQwen(input: UpdateApiSettingsInput): Promise<ApiSettingsConnectionResult> {
    const stored = await this.readStored()
    const current = this.qwenConfiguration(stored) ?? this.environmentFallback
    const configuration = validateConfiguration({ ...input, enabled: true }, current?.apiKey ?? '')
    const endpoint = new URL('chat/completions', `${configuration.baseUrl}/`)
    let response: Response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(configuration.timeoutMs),
        headers: { authorization: `Bearer ${configuration.apiKey}`, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: configuration.model,
          messages: [{ role: 'user', content: '仅回复 OK' }],
          ...qwenThinkingParameter(configuration.model),
          max_tokens: 8,
          stream: false,
        }),
      })
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError' || /timeout|timed out/iu.test(error.message))) throw new HttpError(504, '千问连接测试超时，请稍后重试')
      throw new HttpError(502, '无法连接千问，请检查 API 地址或网络')
    }
    if (response.status === 401 || response.status === 403) throw new HttpError(502, '千问 API 鉴权失败，请检查 API Key')
    if (response.status === 429) throw new HttpError(503, '千问请求过于频繁，请稍后重试')
    if (!response.ok) throw new HttpError(502, '千问服务暂不可用，请稍后重试')
    let payload: unknown
    try { payload = await response.json() } catch { throw new HttpError(502, '千问返回了无法解析的连接测试结果') }
    const choices = typeof payload === 'object' && payload !== null && Array.isArray((payload as { choices?: unknown }).choices)
      ? (payload as { choices: unknown[] }).choices
      : []
    if (!choices.length) throw new HttpError(502, '千问未返回有效的连接测试结果')
    return { ok: true, provider: 'qwen', model: configuration.model, checkedAt: new Date().toISOString() }
  }
}

export class SettingsBackedContractRecognizer implements ContractRecognizer {
  constructor(private readonly settings: ApiSettingsStore) {}

  async isConfigured() { return Boolean(await this.settings.getEffectiveQwen()) }

  async recognize(input: Parameters<ContractRecognizer['recognize']>[0]): Promise<ContractRecognitionResult> {
    const configuration = await this.settings.getEffectiveQwen()
    if (!configuration) throw new HttpError(503, '千问合同识别尚未配置')
    return createQwenContractRecognizer(configuration).recognize(input)
  }
}
