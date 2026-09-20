import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'

import type { FeishuConfig, FeishuKind, FeishuOperatorId } from './feishuClient.js'
import { HttpError } from './httpError.js'

const EVENT_TYPE = 'drive.file.bitable_record_changed_v1'
const MAX_EVENT_BYTES = '256kb'

type ObjectValue = Record<string, unknown>
export interface FeishuDeletionEventConfig { verificationToken: string; encryptKey?: string }
export interface FeishuDeletionSnapshotField { fieldId: string; fieldValue: string }
export interface VerifiedFeishuRecordChange {
  eventId: string
  actionIndex: number
  appToken: string
  kind: FeishuKind
  tableId: string
  recordId: string
  action: 'record_added' | 'record_edited'
  operator: FeishuOperatorId | null
  updateTime: number | null
  beforeValue: FeishuDeletionSnapshotField[]
  afterValue: FeishuDeletionSnapshotField[]
}
export interface VerifiedFeishuDeletion {
  eventId: string
  actionIndex: number
  appToken: string
  kind: FeishuKind
  tableId: string
  recordId: string
  /**
   * The operator is optional in the upstream event schema. `null` means the
   * signed event did not provide a usable stable operator identity.
   */
  operator: FeishuOperatorId | null
  /**
   * Source edit timestamp in seconds when the signed payload supplies one.
   * It is deliberately never derived from header.create_time, which is only
   * the callback delivery timestamp.
   */
  updateTime: number | null
  beforeValue: FeishuDeletionSnapshotField[]
}
export interface FeishuDeletionEventRouterOptions {
  config: FeishuConfig | null
  verificationToken?: string
  encryptKey?: string
  onDeletion: (deletion: VerifiedFeishuDeletion) => Promise<void> | void
  onRecordChange?: (change: VerifiedFeishuRecordChange) => Promise<void> | void
  onIgnored?: (input: { eventId: string; reason: 'no_deleted_action' }) => void
}
export interface FeishuDeletionEventRouter extends express.Router {
  state: FeishuDeletionEventState
}
export interface FeishuDeletionEventState {
  configured: boolean
  encrypted: boolean
  reason: 'ready' | 'feishu_unconfigured' | 'verification_token_missing'
}

function record(value: unknown): ObjectValue | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : null
}
function text(value: unknown, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
function eventId(value: unknown) {
  const id = text(value, 200)
  if (!/^[A-Za-z0-9_-]{3,200}$/.test(id)) throw new HttpError(400, '飞书事件格式无效')
  return id
}
function safeEqual(left: string, right: string) {
  const leftBytes = Buffer.from(left)
  const rightBytes = Buffer.from(right)
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}
function configuredState(config: FeishuConfig | null, verificationToken?: string, encryptKey?: string): FeishuDeletionEventState {
  if (!config) return { configured: false, encrypted: false, reason: 'feishu_unconfigured' }
  if (!text(verificationToken)) return { configured: false, encrypted: false, reason: 'verification_token_missing' }
  return { configured: true, encrypted: Boolean(text(encryptKey)), reason: 'ready' }
}
export function loadFeishuDeletionEventConfig(env: NodeJS.ProcessEnv): FeishuDeletionEventConfig | null {
  const verificationToken = text(env.FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN, 512)
  const encryptKey = text(env.FOLIO_FEISHU_EVENT_ENCRYPT_KEY, 512)
  const productionAppConfigured = env.NODE_ENV === 'production' && Boolean(text(env.FOLIO_FEISHU_APP_ID, 200))
  if (productionAppConfigured && (!verificationToken || !encryptKey)) throw new Error('生产环境已配置飞书应用时必须配置飞书事件 Verification Token 和 Encrypt Key')
  if (!verificationToken && !encryptKey) return null
  if (!verificationToken) throw new Error('FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN is required when Feishu deletion events are configured')
  if (env.NODE_ENV === 'production' && /example|placeholder|change.?me|synthetic|default/i.test(`${verificationToken} ${encryptKey}`)) throw new Error('生产环境需要有效的飞书事件 Verification Token 和 Encrypt Key')
  return { verificationToken, ...(encryptKey ? { encryptKey } : {}) }
}
export function getFeishuDeletionEventState(config: FeishuConfig | null, eventConfig: FeishuDeletionEventConfig | null | undefined) {
  return configuredState(config, eventConfig?.verificationToken, eventConfig?.encryptKey)
}
function decryptEnvelope(envelope: ObjectValue, encryptKey: string | undefined) {
  const encrypted = text(envelope.encrypt, 100_000)
  if (!encrypted) return envelope
  if (!encryptKey) throw new HttpError(401, '飞书事件校验失败')
  try {
    // Official EventDecrypt: SHA-256(Encrypt Key), with IV prefixed to the
    // Base64 ciphertext. The plaintext may retain CBC padding after the JSON.
    const ciphertext = Buffer.from(encrypted, 'base64')
    if (ciphertext.length < 32 || ciphertext.length % 16 !== 0) throw new Error('invalid ciphertext')
    const decipher = createDecipheriv('aes-256-cbc', createHash('sha256').update(encryptKey).digest(), ciphertext.subarray(0, 16))
    decipher.setAutoPadding(false)
    const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(16)), decipher.final()]).toString('utf8')
    const start = plaintext.indexOf('{'); const end = plaintext.lastIndexOf('}')
    if (start < 0 || end < start) throw new Error('invalid payload')
    const parsed = record(JSON.parse(plaintext.slice(start, end + 1)))
    if (!parsed) throw new Error('not an object')
    return parsed
  } catch { throw new HttpError(401, '飞书事件校验失败') }
}
function requestSignature(request: express.Request, encryptKey: string) {
  const timestamp = text(request.header('x-lark-request-timestamp'), 32)
  const nonce = text(request.header('x-lark-request-nonce'), 512)
  const signature = text(request.header('x-lark-signature'), 128).toLowerCase()
  const rawBody = (request as express.Request & { rawBody?: string }).rawBody ?? ''
  if (!/^\d{1,16}$/.test(timestamp) || !nonce || !/^[a-f0-9]{64}$/.test(signature) || !rawBody) throw new HttpError(401, '飞书事件签名校验失败')
  const expected = createHash('sha256').update(`${timestamp}${nonce}${encryptKey}${rawBody}`).digest('hex')
  if (!safeEqual(signature, expected)) throw new HttpError(401, '飞书事件签名校验失败')
}
function assertToken(payload: ObjectValue, verificationToken: string) {
  const header = record(payload.header)
  const token = text(header?.token ?? payload.token, 512)
  if (!token || !safeEqual(token, verificationToken)) throw new HttpError(401, '飞书事件校验失败')
  return header
}
function operator(value: unknown): FeishuOperatorId | null {
  const raw = record(value)
  const result: FeishuOperatorId = {
    ...(text(raw?.open_id) ? { openId: text(raw?.open_id, 160) } : {}),
    ...(text(raw?.user_id) ? { userId: text(raw?.user_id, 160) } : {}),
    ...(text(raw?.union_id) ? { unionId: text(raw?.union_id, 160) } : {}),
  }
  return result.openId || result.userId || result.unionId ? result : null
}
function sourceUpdateTime(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,11}$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 99_999_999_999 ? parsed : null
}
function snapshotValue(value: unknown) {
  if (!Array.isArray(value)) return []
  const fields: FeishuDeletionSnapshotField[] = []
  for (const item of value) {
    const field = record(item); const fieldId = text(field?.field_id, 160)
    if (!fieldId) throw new HttpError(400, '飞书事件字段快照无效')
    if (typeof field?.field_value !== 'string') throw new HttpError(400, '飞书事件字段快照无效')
    fields.push({ fieldId, fieldValue: field.field_value })
  }
  return fields
}
function deletionKind(config: FeishuConfig, tableId: string): FeishuKind {
  const entry = (Object.entries(config.tables) as Array<[FeishuKind, { tableId: string }]>).find(([, table]) => table.tableId === tableId)
  if (!entry) throw new HttpError(401, '飞书事件来源不匹配')
  return entry[0]
}
export function parseFeishuDeletionEvent(input: unknown, options: Pick<FeishuDeletionEventRouterOptions, 'config' | 'verificationToken' | 'encryptKey'>): { challenge?: string; deletions: VerifiedFeishuDeletion[]; changes: VerifiedFeishuRecordChange[]; eventId?: string } {
  const state = configuredState(options.config, options.verificationToken, options.encryptKey)
  if (!state.configured) throw new HttpError(503, '飞书删除事件尚未配置')
  const envelope = record(input)
  if (!envelope) throw new HttpError(400, '飞书事件格式无效')
  const encrypted = Boolean(text(envelope.encrypt, 100_000))
  const payload = decryptEnvelope(envelope, options.encryptKey)
  const header = assertToken(payload, options.verificationToken!)
  const challenge = text(payload.challenge, 10_000)
  if (challenge && text(payload.type) === 'url_verification') return { challenge, deletions: [], changes: [] }
  if (options.encryptKey && !encrypted) throw new HttpError(401, '飞书事件校验失败')
  if (payload.schema !== '2.0' || !header) throw new HttpError(400, '飞书事件格式无效')
  if (text(header.event_type) !== EVENT_TYPE || text(header.app_id) !== options.config!.appId) throw new HttpError(401, '飞书事件来源不匹配')
  const event = record(payload.event)
  if (!event || text(event.file_type) !== 'bitable' || text(event.file_token, 200) !== options.config!.appToken) throw new HttpError(401, '飞书事件来源不匹配')
  const tableId = text(event.table_id, 200)
  const kind = deletionKind(options.config!, tableId)
  const updateTime = sourceUpdateTime(event.update_time)
  const actions = event.action_list
  if (!Array.isArray(actions) || actions.length > 100) throw new HttpError(400, '飞书事件操作列表无效')
  const id = eventId(header.event_id)
  const sourceOperator = operator(event.operator_id)
  const validRecordId = (value: unknown) => {
    const recordId = text(value, 200)
    if (!/^[A-Za-z0-9_-]{3,200}$/.test(recordId)) throw new HttpError(400, '飞书事件记录无效')
    return recordId
  }
  const deletions = actions.flatMap((entry, actionIndex): VerifiedFeishuDeletion[] => {
    const action = record(entry)
    if (!action || text(action.action, 80) !== 'record_deleted') return []
    return [{ eventId: id, actionIndex, appToken: options.config!.appToken, kind, tableId, recordId: validRecordId(action.record_id), operator: sourceOperator, updateTime, beforeValue: snapshotValue(action.before_value) }]
  })
  const changes = actions.flatMap((entry, actionIndex): VerifiedFeishuRecordChange[] => {
    const action = record(entry); const name = text(action?.action, 80)
    if (!action || (name !== 'record_added' && name !== 'record_edited')) return []
    return [{ eventId: id, actionIndex, appToken: options.config!.appToken, kind, tableId, recordId: validRecordId(action.record_id), action: name, operator: sourceOperator, updateTime, beforeValue: snapshotValue(action.before_value), afterValue: snapshotValue(action.after_value) }]
  })
  return { deletions, changes, eventId: id }
}
export function createFeishuDeletionEventRouter(options: FeishuDeletionEventRouterOptions): FeishuDeletionEventRouter {
  const router = express.Router() as FeishuDeletionEventRouter
  router.state = configuredState(options.config, options.verificationToken, options.encryptKey)
  router.use(express.json({ limit: MAX_EVENT_BYTES, verify: (request, _response, body) => { (request as express.Request & { rawBody?: string }).rawBody = body.toString('utf8') } }))
  router.post('/', async (request, response, next) => {
    try {
      const parsed = parseFeishuDeletionEvent(request.body, options)
      if (parsed.challenge) { response.json({ challenge: parsed.challenge }); return }
      if (options.encryptKey) requestSignature(request, options.encryptKey)
      for (const deletion of parsed.deletions) await options.onDeletion(deletion)
      for (const change of parsed.changes) await options.onRecordChange?.(change)
      if (!parsed.deletions.length && !parsed.changes.length && parsed.eventId) options.onIgnored?.({ eventId: parsed.eventId, reason: 'no_deleted_action' })
      response.json({ code: 0 })
    } catch (error) { next(error) }
  })
  return router
}
