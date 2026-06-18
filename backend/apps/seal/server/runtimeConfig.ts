import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

import { parsePlatformAuthMode, type PlatformAuthMode } from '@trada/shared/moduleAccess'
import { TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

export interface RuntimeConfig {
  host: string
  internalPlatformToken: string
  libreOfficeBin: string
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  port: number
  secureSessionCookie: boolean
  sessionCookieName: string
  sessionCookiePath: string
  sqlitePath: string
  storageDir: string
}

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null) {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): RuntimeConfig {
  const port = Number.parseInt(env.PORT ?? String(TRADA_LOCAL_PORTS.seal), 10)
  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (
    env.NODE_ENV === 'production' &&
    (!internalPlatformToken || internalPlatformToken === 'dev-session-secret' || internalPlatformToken === 'dev-internal-token')
  ) {
    throw new Error('生产环境必须设置非默认 TRADA_INTERNAL_TOKEN')
  }

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    libreOfficeBin: env.LIBREOFFICE_BIN?.trim() || 'soffice',
    platformAuthMode: parsePlatformAuthMode(env.PLATFORM_AUTH_MODE),
    platformAuthVerifyUrl: env.PLATFORM_AUTH_VERIFY_URL?.trim() || undefined,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    port,
    secureSessionCookie: parseBoolean(env.SESSION_COOKIE_SECURE, env.NODE_ENV === 'production'),
    sessionCookieName: env.SESSION_COOKIE_NAME?.trim() || 'seal_session',
    sessionCookiePath: env.SESSION_COOKIE_PATH?.trim() || '/seal',
    sqlitePath: resolveRuntimePath(cwd, env.SQLITE_PATH?.trim() || 'data/seal.sqlite'),
    storageDir: resolveRuntimePath(cwd, env.SEAL_STORAGE_DIR?.trim() || 'data/files'),
  }
}

export function ensureRuntimeDirectories(config: Pick<RuntimeConfig, 'sqlitePath' | 'storageDir'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
  mkdirSync(config.storageDir, { recursive: true })
}
