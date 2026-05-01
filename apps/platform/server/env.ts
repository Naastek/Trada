import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

export interface PlatformConfig {
  host: string
  port: number
  sqlitePath: string
  sessionCookieName: string
  sessionCookiePath: string
  secureSessionCookie: boolean
  sessionSecret: string
  internalToken?: string
  formdeskInternalBaseUrl?: string
  stokaInternalBaseUrl?: string
  initialAdminUsername: string
  initialAdminPassword: string | null
}

const DEFAULT_SESSION_SECRET = 'dev-session-secret'
const DEFAULT_LIKE_SECRETS = new Set(['dev-session-secret', 'change-me', 'changeme', 'default-session-secret'])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null) {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

function parseAllowlist(value: string | undefined): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map((part) => Number.parseInt(part, 10))

  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false
  }

  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    parts[0] === 127
  )
}

function isInternalAdapterHost(hostname: string, allowlist: Set<string>): boolean {
  const normalized = hostname.toLowerCase()

  return (
    LOOPBACK_HOSTS.has(normalized) ||
    isPrivateIpv4(normalized) ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal') ||
    allowlist.has(normalized)
  )
}

function normalizeInternalAdapterBaseUrl(
  envName: 'FORMDESK_INTERNAL_BASE_URL' | 'STOKA_INTERNAL_BASE_URL',
  value: string | undefined,
  allowlist: Set<string>,
): string | undefined {
  if (!value) {
    return undefined
  }

  let url: URL

  try {
    url = new URL(value)
  } catch {
    throw new Error(`${envName} 必须是有效 URL`)
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${envName} 仅支持 http/https`)
  }

  if (url.username || url.password || url.hash) {
    throw new Error(`${envName} 不能包含凭据或 fragment`)
  }

  if (!isInternalAdapterHost(url.hostname, allowlist)) {
    throw new Error(`${envName} host 必须是本地/内网地址，或配置在 TRADA_INTERNAL_ADAPTER_HOST_ALLOWLIST`)
  }

  url.pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`

  return url.toString()
}

export function loadPlatformConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): PlatformConfig {
  const port = Number.parseInt(env.PORT ?? '5176', 10)
  const nodeEnv = env.NODE_ENV?.trim() ?? ''
  const isProduction = nodeEnv === 'production'
  const sessionSecret = env.PLATFORM_SESSION_SECRET?.trim() || DEFAULT_SESSION_SECRET
  const internalToken = env.TRADA_INTERNAL_TOKEN?.trim() || undefined
  const internalAdapterHostAllowlist = parseAllowlist(env.TRADA_INTERNAL_ADAPTER_HOST_ALLOWLIST)
  const formdeskInternalBaseUrl = normalizeInternalAdapterBaseUrl(
    'FORMDESK_INTERNAL_BASE_URL',
    env.FORMDESK_INTERNAL_BASE_URL?.trim() || undefined,
    internalAdapterHostAllowlist,
  )
  const stokaInternalBaseUrl = normalizeInternalAdapterBaseUrl(
    'STOKA_INTERNAL_BASE_URL',
    env.STOKA_INTERNAL_BASE_URL?.trim() || undefined,
    internalAdapterHostAllowlist,
  )
  const initialAdminUsername = env.PLATFORM_INITIAL_ADMIN_USERNAME?.trim() || 'admin'
  const initialAdminPassword = env.PLATFORM_INITIAL_ADMIN_PASSWORD?.trim() || null

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (isProduction && DEFAULT_LIKE_SECRETS.has(sessionSecret)) {
    throw new Error('生产环境必须设置非默认 PLATFORM_SESSION_SECRET')
  }

  if (isProduction && env.PLATFORM_INITIAL_ADMIN_USERNAME && !initialAdminPassword) {
    throw new Error('生产环境设置 PLATFORM_INITIAL_ADMIN_USERNAME 时必须同时设置 PLATFORM_INITIAL_ADMIN_PASSWORD')
  }

  if (isProduction && (formdeskInternalBaseUrl || stokaInternalBaseUrl)) {
    if (!internalToken || DEFAULT_LIKE_SECRETS.has(internalToken) || internalToken === 'dev-internal-token') {
      throw new Error('生产环境启用模块内部适配器时必须设置非默认 TRADA_INTERNAL_TOKEN')
    }
  }

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    sqlitePath: resolveRuntimePath(cwd, env.PLATFORM_SQLITE_PATH?.trim() || 'data/platform.sqlite'),
    sessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    sessionCookiePath: env.PLATFORM_SESSION_COOKIE_PATH?.trim() || '/',
    secureSessionCookie: parseBoolean(env.PLATFORM_SESSION_COOKIE_SECURE, isProduction),
    sessionSecret,
    internalToken,
    formdeskInternalBaseUrl,
    stokaInternalBaseUrl,
    initialAdminUsername,
    initialAdminPassword,
  }
}

export function ensurePlatformRuntimeDirectories(config: Pick<PlatformConfig, 'sqlitePath'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
}
