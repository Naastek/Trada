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

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null) {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

export function loadPlatformConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): PlatformConfig {
  const port = Number.parseInt(env.PORT ?? '5176', 10)
  const nodeEnv = env.NODE_ENV?.trim() ?? ''
  const isProduction = nodeEnv === 'production'
  const sessionSecret = env.PLATFORM_SESSION_SECRET?.trim() || DEFAULT_SESSION_SECRET
  const internalToken = env.TRADA_INTERNAL_TOKEN?.trim() || undefined
  const formdeskInternalBaseUrl = env.FORMDESK_INTERNAL_BASE_URL?.trim() || undefined
  const stokaInternalBaseUrl = env.STOKA_INTERNAL_BASE_URL?.trim() || undefined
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
