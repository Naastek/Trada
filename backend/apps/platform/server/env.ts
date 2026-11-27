import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { assertStrongProductionSecret, isProductionLikeEnvironment } from '@trada/shared/moduleAccess'
import { defaultModuleInternalBaseUrl, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

export interface PlatformConfig {
  host: string
  port: number
  sqlitePath: string
  sessionCookieName: string
  sessionCookiePath: string
  secureSessionCookie: boolean
  trustProxy: false | number
  sessionSecret: string
  internalToken: string
  formdeskInternalBaseUrl: string
  stokaInternalBaseUrl: string
  sealInternalBaseUrl: string
  richerInternalBaseUrl: string
  pactaInternalBaseUrl: string
  initialAdminUsername: string
  initialAdminPassword: string | null
}

const DEFAULT_SESSION_SECRET = 'dev-session-secret'

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null) {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

function parseTrustProxy(value: string | undefined, fallback: false | number): false | number {
  if (value == null || value.trim() === '') {
    return fallback
  }

  const normalized = value.trim().toLowerCase()

  if (['false', 'no', 'off'].includes(normalized)) {
    return false
  }

  if (['true', 'yes', 'on'].includes(normalized)) {
    throw new Error('PLATFORM_TRUST_PROXY 必须是数字代理跳数，不能设置为 true')
  }

  if (!/^\d+$/.test(normalized)) {
    throw new Error(`无效 PLATFORM_TRUST_PROXY: ${value}`)
  }

  const hopCount = Number.parseInt(normalized, 10)

  return hopCount === 0 ? false : hopCount
}

export function loadPlatformConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): PlatformConfig {
  const port = Number.parseInt(env.PORT ?? String(TRADA_LOCAL_PORTS.passauth), 10)
  const nodeEnv = env.NODE_ENV?.trim() ?? ''
  const isProductionLike = isProductionLikeEnvironment(nodeEnv)
  const sessionSecret = env.PLATFORM_SESSION_SECRET?.trim() || DEFAULT_SESSION_SECRET
  const internalToken = env.TRADA_INTERNAL_TOKEN?.trim() || ''
  const initialAdminUsername = env.PLATFORM_INITIAL_ADMIN_USERNAME === undefined
    ? 'admin'
    : env.PLATFORM_INITIAL_ADMIN_USERNAME.trim()
  const initialAdminPassword = env.PLATFORM_INITIAL_ADMIN_PASSWORD?.trim() || null
  const secureSessionCookie = parseBoolean(env.PLATFORM_SESSION_COOKIE_SECURE, isProductionLike)
  const trustProxy = parseTrustProxy(env.PLATFORM_TRUST_PROXY, isProductionLike ? 1 : false)

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (isProductionLike) {
    assertStrongProductionSecret('PLATFORM_SESSION_SECRET', sessionSecret)
    assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)
  }

  if (initialAdminPassword && !initialAdminUsername) {
    throw new Error('设置 PLATFORM_INITIAL_ADMIN_PASSWORD 时必须同时设置非空 PLATFORM_INITIAL_ADMIN_USERNAME')
  }

  if (isProductionLike && initialAdminPassword) {
    assertStrongProductionSecret('PLATFORM_INITIAL_ADMIN_PASSWORD', initialAdminPassword)
  }

  if (isProductionLike && !secureSessionCookie) {
    throw new Error('生产类环境（含 staging/qa）必须启用 PLATFORM_SESSION_COOKIE_SECURE')
  }

  if (isProductionLike && trustProxy === false) {
    throw new Error('生产类环境（含 staging/qa）必须设置 PLATFORM_TRUST_PROXY 为正整数代理跳数')
  }

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    sqlitePath: resolveRuntimePath(cwd, env.PLATFORM_SQLITE_PATH?.trim() || 'data/platform.sqlite'),
    sessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    sessionCookiePath: env.PLATFORM_SESSION_COOKIE_PATH?.trim() || '/',
    secureSessionCookie,
    trustProxy,
    sessionSecret,
    internalToken,
    formdeskInternalBaseUrl: env.FORMDESK_INTERNAL_BASE_URL?.trim() || defaultModuleInternalBaseUrl('formdesk'),
    stokaInternalBaseUrl: env.STOKA_INTERNAL_BASE_URL?.trim() || defaultModuleInternalBaseUrl('stoka'),
    sealInternalBaseUrl: env.SEAL_INTERNAL_BASE_URL?.trim() || defaultModuleInternalBaseUrl('seal'),
    richerInternalBaseUrl: env.RICHER_INTERNAL_BASE_URL?.trim() || defaultModuleInternalBaseUrl('richer'),
    pactaInternalBaseUrl: env.PACTA_INTERNAL_BASE_URL?.trim() || defaultModuleInternalBaseUrl('pacta'),
    initialAdminUsername,
    initialAdminPassword,
  }
}

export function ensurePlatformRuntimeDirectories(config: Pick<PlatformConfig, 'sqlitePath'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
}
