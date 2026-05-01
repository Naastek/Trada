import { createHmac, timingSafeEqual } from 'node:crypto'

export type AuthBridgeTarget = 'formdesk' | 'stoka'

export interface AuthBridgePayload {
  exp: number
  target: AuthBridgeTarget
  username: string
}

const BRIDGE_TOKEN_TTL_MS = 60_000

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

export function createAuthBridgeToken(
  input: Pick<AuthBridgePayload, 'target' | 'username'>,
  secret: string,
  now = Date.now(),
): string {
  const body = Buffer.from(
    JSON.stringify({
      exp: now + BRIDGE_TOKEN_TTL_MS,
      target: input.target,
      username: input.username,
    } satisfies AuthBridgePayload),
    'utf8',
  ).toString('base64url')

  return `${body}.${sign(body, secret)}`
}

export function verifyAuthBridgeToken(
  token: string,
  secret: string,
  expectedTarget: AuthBridgeTarget,
  now = Date.now(),
): AuthBridgePayload {
  const [body, signature, extra] = token.split('.')

  if (!body || !signature || extra || !constantTimeEqual(signature, sign(body, secret))) {
    throw new Error('无效登录桥接令牌')
  }

  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<AuthBridgePayload>

  if (
    !payload.username ||
    payload.target !== expectedTarget ||
    typeof payload.exp !== 'number' ||
    payload.exp < now
  ) {
    throw new Error('无效登录桥接令牌')
  }

  return payload as AuthBridgePayload
}
