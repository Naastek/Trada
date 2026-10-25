import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import type { IngressOrganization } from './config.js'

export type EventVersion = '1.0' | '2.0'
export type JsonObject = Record<string, unknown>

export interface VerifiedProviderEvent {
  eventVersion: EventVersion
  eventId: string
  eventType: 'approval_instance'
  approvalCode: string
  instanceCode: string
  event: JsonObject
}

export type ProviderResult =
  | { kind: 'challenge'; challenge: string }
  | { kind: 'event'; value: VerifiedProviderEvent }

export class IngressReject extends Error {
  constructor(readonly status: number) { super('Feishu ingress request rejected') }
}

const SKEW_SECONDS = 300
const MAX_BODY_BYTES = 256 * 1024

function reject(status: number): never { throw new IngressReject(status) }
function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null
}
function text(value: unknown, max = 256): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}
function equal(a: string, b: string): boolean {
  const left = Buffer.from(a); const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
function optionalIdentity(value: unknown, expected: string) {
  if (value !== undefined && value !== expected) reject(401)
}

function decrypt(rawBody: Buffer, encryptKey: string): JsonObject {
  try {
    const envelope = object(JSON.parse(rawBody.toString('utf8')))
    const encrypted = text(envelope?.encrypt, MAX_BODY_BYTES)
    if (!envelope || Object.keys(envelope).length !== 1 || !encrypted ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encrypted)) reject(401)
    const bytes = Buffer.from(encrypted, 'base64')
    if (bytes.length < 32 || (bytes.length - 16) % 16 !== 0) reject(401)
    const decipher = createDecipheriv('aes-256-cbc', createHash('sha256').update(encryptKey).digest(), bytes.subarray(0, 16))
    const payload = object(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]).toString('utf8')))
    if (!payload) reject(401)
    return payload
  } catch { reject(401) }
}

function verifySignature(rawBody: Buffer, headers: Record<string, string | undefined>, encryptKey: string, nowSeconds: number) {
  const timestamp = headers['x-lark-request-timestamp'] ?? ''
  const nonce = headers['x-lark-request-nonce'] ?? ''
  const signature = headers['x-lark-signature'] ?? ''
  const timestampSeconds = Number(timestamp)
  if (!/^\d{1,16}$/.test(timestamp) || !Number.isSafeInteger(timestampSeconds) ||
      !/^[\x21-\x7e]{1,128}$/.test(nonce) || !/^[a-fA-F0-9]{64}$/.test(signature) ||
      Math.abs(nowSeconds - timestampSeconds) > SKEW_SECONDS) reject(401)
  // Feishu's event signature is SHA-256 over this ordered byte sequence, not HMAC.
  const expected = createHash('sha256').update(timestamp).update(nonce).update(encryptKey).update(rawBody).digest('hex')
  if (!equal(signature.toLowerCase(), expected)) reject(401)
}

function verifiedEvent(payload: JsonObject, app: IngressOrganization): VerifiedProviderEvent {
  const isV2 = payload.schema === '2.0'
  const event = object(payload.event)
  if (!event) reject(400)
  let eventType: string
  let eventId: string
  if (isV2) {
    const header = object(payload.header)
    if (!header || !equal(text(header.token, 512), app.verificationToken) ||
        text(header.app_id) !== app.appId || text(header.tenant_key) !== app.tenantKey) reject(401)
    for (const layer of [payload, event]) {
      optionalIdentity(layer.app_id, app.appId)
      optionalIdentity(layer.tenant_key, app.tenantKey)
      optionalIdentity(layer.token, app.verificationToken)
    }
    eventType = text(header.event_type)
    optionalIdentity(event.type, eventType)
    eventId = text(header.event_id ?? payload.trace_id)
  } else {
    if (payload.type !== 'event_callback' || !equal(text(payload.token, 512), app.verificationToken) ||
        text(event.app_id) !== app.appId || text(event.tenant_key) !== app.tenantKey) reject(401)
    optionalIdentity(payload.app_id, app.appId)
    optionalIdentity(payload.tenant_key, app.tenantKey)
    optionalIdentity(event.token, app.verificationToken)
    eventType = text(event.type)
    eventId = text(payload.uuid)
  }
  if (eventType !== 'approval_instance') reject(400)
  const approvalCode = text(event.approval_code)
  const instanceCode = text(event.instance_code)
  if (!/^[A-Za-z0-9_-]{3,256}$/.test(eventId) || !approvalCode || !instanceCode) reject(400)
  return { eventVersion: isV2 ? '2.0' : '1.0', eventId, eventType: 'approval_instance', approvalCode, instanceCode, event }
}

/** Derived from the independently reviewed candidate; pure provider authentication. */
export function verifyProviderRequest(
  rawBody: Buffer,
  headers: Record<string, string | undefined>,
  app: IngressOrganization,
  nowSeconds: number,
): ProviderResult {
  if (rawBody.length === 0 || rawBody.length > MAX_BODY_BYTES) reject(400)
  const supplied = ['x-lark-request-timestamp', 'x-lark-request-nonce', 'x-lark-signature']
    .filter((name) => headers[name] !== undefined)
  if (supplied.length > 0) {
    if (supplied.length !== 3) reject(401)
    verifySignature(rawBody, headers, app.encryptKey, nowSeconds)
  }
  const payload = decrypt(rawBody, app.encryptKey)
  if (payload.type === 'url_verification') {
    if (Object.keys(payload).some((key) => !['type', 'token', 'challenge', 'app_id', 'tenant_key'].includes(key)) ||
        !equal(text(payload.token, 512), app.verificationToken)) reject(401)
    optionalIdentity(payload.app_id, app.appId)
    optionalIdentity(payload.tenant_key, app.tenantKey)
    const challenge = text(payload.challenge, 4096)
    if (!challenge) reject(400)
    // Feishu's URL-verification request may omit signature headers. If any
    // signature header is supplied, all are required and validated.
    return { kind: 'challenge', challenge }
  }
  if (supplied.length === 0) reject(401)
  return { kind: 'event', value: verifiedEvent(payload, app) }
}
