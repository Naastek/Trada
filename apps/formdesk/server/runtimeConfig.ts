import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

import { parsePlatformAuthMode, type PlatformAuthMode } from '@trada/shared/moduleAccess'

export interface RuntimeConfig {
  authBridgeSecret: string
  host: string
  internalPlatformToken: string
  port: number
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  sqlitePath: string
  sessionCookieName: string
  sessionCookiePath: string
  secureSessionCookie: boolean
}

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): RuntimeConfig {
  const port = Number.parseInt(env.PORT ?? '8791', 10)
  const authBridgeSecret = env.AUTH_BRIDGE_SECRET?.trim()
  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (!authBridgeSecret && env.NODE_ENV === 'production') {
    throw new Error('生产环境必须设置 AUTH_BRIDGE_SECRET')
  }

  if (
    env.NODE_ENV === 'production' &&
    (!internalPlatformToken || internalPlatformToken === 'dev-session-secret' || internalPlatformToken === 'dev-internal-token')
  ) {
    throw new Error('生产环境必须设置非默认 TRADA_INTERNAL_TOKEN')
  }

  return {
    authBridgeSecret: authBridgeSecret || 'dev-session-secret',
    host: env.HOST?.trim() || '127.0.0.1',
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    port,
    platformAuthMode: parsePlatformAuthMode(env.PLATFORM_AUTH_MODE),
    platformAuthVerifyUrl: env.PLATFORM_AUTH_VERIFY_URL?.trim() || undefined,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    sqlitePath: resolveRuntimePath(cwd, env.SQLITE_PATH?.trim() || 'data/formdesk.sqlite'),
    sessionCookieName: env.SESSION_COOKIE_NAME?.trim() || 'formdesk_session',
    sessionCookiePath: env.SESSION_COOKIE_PATH?.trim() || '/',
    secureSessionCookie:
      env.SESSION_COOKIE_SECURE == null
        ? env.NODE_ENV === 'production'
        : ['1', 'true', 'yes', 'on'].includes(env.SESSION_COOKIE_SECURE.toLowerCase()),
  }
}

export function ensureRuntimeDirectories(config: Pick<RuntimeConfig, 'sqlitePath'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
}
