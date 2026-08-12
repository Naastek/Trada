import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createDeepSeekContractRecognizer, type ContractRecognitionResult, type ContractRecognizer, type DeepSeekContractRecognizerOptions } from './contractRecognition.js'
import { HttpError } from './httpError.js'

const AAD = Buffer.from('richer-api-settings:v1', 'utf8')

export type DeepSeekApiConfiguration = Omit<DeepSeekContractRecognizerOptions, 'fetchImpl'> & { enabled: boolean }

export type ApiSettingsStatus = {
  provider: 'deepseek'
  configured: boolean
  enabled: boolean
  baseUrl: string
  model: string
  timeoutMs: number
  source: 'system_settings' | 'environment' | 'none'
  updatedAt: string | null
}

export type ApiSettingsConnectionResult = {
  ok: true
  provider: 'deepseek'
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
  version: 1
  deepSeek: DeepSeekApiConfiguration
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
  getEffectiveDeepSeek(): Promise<DeepSeekApiConfiguration | null>
  updateDeepSeek(input: UpdateApiSettingsInput, actorAuthUserId: string): Promise<ApiSettingsStatus>
  testDeepSeek(input: UpdateApiSettingsInput): Promise<ApiSettingsConnectionResult>
}

function publicStatus(configuration: DeepSeekApiConfiguration | null, source: ApiSettingsStatus['source'], updatedAt: string | null): ApiSettingsStatus {
  return {
    provider: 'deepseek',
    configured: Boolean(configuration?.apiKey),
    enabled: Boolean(configuration?.enabled && configuration.apiKey),
    baseUrl: configuration?.baseUrl ?? 'https://api.deepseek.com',
    model: configuration?.model ?? 'deepseek-v4-flash',
    timeoutMs: configuration?.timeoutMs ?? 45_000,
    source,
    updatedAt,
  }
}

export function normalizeDeepSeekBaseUrl(value: string) {
  let baseUrl: URL
  try { baseUrl = new URL(value.trim()) } catch { throw new HttpError(400, 'API 地址必须是有效 URL') }
  const pathName = baseUrl.pathname.replace(/\/+$/u, '') || '/'
  if (
    baseUrl.protocol !== 'https:' ||
    baseUrl.hostname.toLowerCase() !== 'api.deepseek.com' ||
    baseUrl.port ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash ||
    !['/', '/v1'].includes(pathName)
  ) throw new HttpError(400, 'API 地址仅支持 DeepSeek 官方 HTTPS 地址')
  return `${baseUrl.origin}${pathName === '/' ? '' : pathName}`
}

function validateConfiguration(input: UpdateApiSettingsInput, currentApiKey: string) {
  const apiKey = input.apiKey?.trim() || currentApiKey
  if (apiKey && (apiKey.length < 16 || apiKey.length > 500 || /\s/u.test(apiKey))) throw new HttpError(400, 'API Key 格式无效')
  if (input.enabled && !apiKey) throw new HttpError(400, '启用 DeepSeek 前必须填写 API Key')
  const model = input.model.trim()
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(model)) throw new HttpError(400, '模型名称无效')
  if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 120_000) throw new HttpError(400, '超时时间必须在 1000 到 120000 毫秒之间')
  return { enabled: input.enabled, apiKey, baseUrl: normalizeDeepSeekBaseUrl(input.baseUrl), model, timeoutMs: input.timeoutMs }
}

export class EncryptedFileApiSettingsStore implements ApiSettingsStore {
  private readonly encryptionKey: Buffer

  constructor(
    private readonly filePath: string,
    encryptionSecret: string,
    private readonly environmentFallback: DeepSeekApiConfiguration | null,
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

  private decrypt(envelope: EncryptedEnvelope): StoredApiSettings {
    if (envelope.version !== 1 || !envelope.iv || !envelope.tag || !envelope.ciphertext) throw new Error('Richer API 设置文件格式无效')
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(envelope.iv, 'base64url'))
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'))
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(plaintext) as StoredApiSettings
    if (parsed.version !== 1 || !parsed.deepSeek || typeof parsed.updatedAt !== 'string') throw new Error('Richer API 设置内容无效')
    return parsed
  }

  private async readStored(): Promise<StoredApiSettings | null> {
    try {
      return this.decrypt(JSON.parse(await readFile(this.filePath, 'utf8')) as EncryptedEnvelope)
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  }

  async getStatus() {
    const stored = await this.readStored()
    if (stored) return publicStatus(stored.deepSeek, 'system_settings', stored.updatedAt)
    return publicStatus(this.environmentFallback, this.environmentFallback ? 'environment' : 'none', null)
  }

  async getEffectiveDeepSeek() {
    const stored = await this.readStored()
    const configuration = stored?.deepSeek ?? this.environmentFallback
    return configuration?.enabled && configuration.apiKey ? configuration : null
  }

  async updateDeepSeek(input: UpdateApiSettingsInput, actorAuthUserId: string) {
    const stored = await this.readStored()
    const current = stored?.deepSeek ?? this.environmentFallback
    const deepSeek = validateConfiguration(input, current?.apiKey ?? '')
    const updatedAt = new Date().toISOString()
    const payload: StoredApiSettings = { version: 1, deepSeek, updatedAt, updatedByAuthUserId: actorAuthUserId }
    const parent = path.dirname(this.filePath)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const temporaryPath = path.join(parent, `.${path.basename(this.filePath)}.${randomUUID()}.tmp`)
    await writeFile(temporaryPath, JSON.stringify(this.encrypt(payload)), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, this.filePath)
    await chmod(this.filePath, 0o600)
    return publicStatus(deepSeek, 'system_settings', updatedAt)
  }

  async testDeepSeek(input: UpdateApiSettingsInput): Promise<ApiSettingsConnectionResult> {
    const stored = await this.readStored()
    const current = stored?.deepSeek ?? this.environmentFallback
    const configuration = validateConfiguration({ ...input, enabled: true }, current?.apiKey ?? '')
    const endpoint = new URL('models', configuration.baseUrl.endsWith('/') ? configuration.baseUrl : `${configuration.baseUrl}/`)
    let response: Response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(configuration.timeoutMs),
        headers: { authorization: `Bearer ${configuration.apiKey}`, accept: 'application/json' },
      })
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError' || /timeout|timed out/iu.test(error.message))) throw new HttpError(504, 'DeepSeek 连接测试超时，请稍后重试')
      throw new HttpError(502, '无法连接 DeepSeek，请检查 API 地址或网络')
    }
    if (response.status === 401 || response.status === 403) throw new HttpError(502, 'DeepSeek API 鉴权失败，请检查 API Key')
    if (response.status === 429) throw new HttpError(503, 'DeepSeek 请求过于频繁，请稍后重试')
    if (!response.ok) throw new HttpError(502, 'DeepSeek 服务暂不可用，请稍后重试')
    let payload: unknown
    try { payload = await response.json() } catch { throw new HttpError(502, 'DeepSeek 返回了无法解析的连接测试结果') }
    const models = typeof payload === 'object' && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : []
    const modelAvailable = models.some((entry) => typeof entry === 'object' && entry !== null && (entry as { id?: unknown }).id === configuration.model)
    if (!modelAvailable) throw new HttpError(400, `当前 DeepSeek 账号不可用模型 ${configuration.model}`)
    return { ok: true, provider: 'deepseek', model: configuration.model, checkedAt: new Date().toISOString() }
  }
}

export class SettingsBackedContractRecognizer implements ContractRecognizer {
  constructor(private readonly settings: ApiSettingsStore) {}

  async isConfigured() { return Boolean(await this.settings.getEffectiveDeepSeek()) }

  async recognize(input: Parameters<ContractRecognizer['recognize']>[0]): Promise<ContractRecognitionResult> {
    const configuration = await this.settings.getEffectiveDeepSeek()
    if (!configuration) throw new HttpError(503, 'DeepSeek 合同识别尚未配置')
    return createDeepSeekContractRecognizer(configuration).recognize(input)
  }
}
