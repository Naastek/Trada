import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

const ISSUER = 'trada/expenses/feishu-oauth'
const MODULE = 'expenses'
const SIGNING_DOMAIN = 'trada:expenses:feishu-oauth-state:v2\0'
const STATE_TTL_MS = 10 * 60_000

export type ExpensesOauthPurpose = 'bind' | 'verify-own-identity'

export interface ExpensesOauthContext {
  authUserId: string
  connectionId: string
  appId: string
  tenantKey: string
  redirectUri: string
  connectionRevision: number
}

interface SignedState extends ExpensesOauthContext {
  iss: typeof ISSUER
  module: typeof MODULE
  purpose: ExpensesOauthPurpose
  credentialContext: string
  popup: boolean
  nonce: string
  exp: number
}

function nonempty(value: unknown): value is string { return typeof value === 'string' && value.trim() !== '' && value === value.trim() }

function credentialContext(context: ExpensesOauthContext) {
  return createHash('sha256').update([
    context.appId, context.tenantKey, context.connectionId, String(context.connectionRevision), context.redirectUri,
  ].join('\0')).digest('hex')
}

function sign(payload: string, appSecret: string) {
  return createHmac('sha256', appSecret).update(SIGNING_DOMAIN).update(payload).digest('base64url')
}

function assertContext(context: ExpensesOauthContext) {
  if (![context.authUserId, context.connectionId, context.appId, context.redirectUri].every(nonempty) ||
      typeof context.tenantKey !== 'string' || context.tenantKey !== context.tenantKey.trim() ||
      !Number.isSafeInteger(context.connectionRevision) || context.connectionRevision < 1) {
    throw new Error('Invalid Expenses OAuth credential context')
  }
}

export function issueExpensesOauthState(context: ExpensesOauthContext, appSecret: string, purpose: ExpensesOauthPurpose, popup: boolean, now = Date.now()) {
  assertContext(context)
  if (!nonempty(appSecret) || !['bind', 'verify-own-identity'].includes(purpose) || !Number.isFinite(now)) throw new Error('Invalid Expenses OAuth state input')
  const state: SignedState = {
    iss: ISSUER, module: MODULE, ...context, purpose, credentialContext: credentialContext(context),
    popup, nonce: randomUUID(), exp: now + STATE_TTL_MS,
  }
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url')
  return `${payload}.${sign(payload, appSecret)}`
}

/**
 * Reads only the untrusted connection ID before obtaining the expected current
 * Expenses context. The caller must invoke this before provider calls or writes.
 */
export function verifyExpensesOauthState(
  state: unknown,
  expectedContextFor: (connectionId: string) => { context: ExpensesOauthContext; appSecret: string },
  now = Date.now(),
): { connectionId: string; popup: boolean; purpose: ExpensesOauthPurpose } {
  if (typeof state !== 'string' || state.length > 8_192) throw new Error('Expenses OAuth state is invalid')
  const parts = state.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('Expenses OAuth state is invalid')
  const [payload, signature] = parts as [string, string]
  let parsed: Partial<SignedState>
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<SignedState> }
  catch { throw new Error('Expenses OAuth state is invalid') }
  if (!parsed || typeof parsed !== 'object' || !nonempty(parsed.connectionId) ||
      !/^[a-z][a-z0-9_-]{0,63}$/u.test(parsed.connectionId)) throw new Error('Expenses OAuth state is invalid')
  const { context, appSecret } = expectedContextFor(parsed.connectionId)
  assertContext(context)
  const actualSignature = Buffer.from(signature)
  const expectedSignature = Buffer.from(sign(payload, appSecret))
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) {
    throw new Error('Expenses OAuth state signature is invalid')
  }
  if (parsed.iss !== ISSUER || parsed.module !== MODULE ||
      !['bind', 'verify-own-identity'].includes(parsed.purpose as string) ||
      parsed.authUserId !== context.authUserId || parsed.connectionId !== context.connectionId ||
      parsed.appId !== context.appId || parsed.tenantKey !== context.tenantKey ||
      parsed.redirectUri !== context.redirectUri || parsed.connectionRevision !== context.connectionRevision ||
      parsed.credentialContext !== credentialContext(context) || !nonempty(parsed.nonce) ||
      typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp) || parsed.exp <= now ||
      parsed.exp > now + STATE_TTL_MS) {
    throw new Error('Expenses OAuth state context is invalid or expired')
  }
  return { connectionId: context.connectionId, popup: parsed.popup === true, purpose: parsed.purpose as ExpensesOauthPurpose }
}
