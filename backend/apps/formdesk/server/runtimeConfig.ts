import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

import {
  assertStrongProductionSecret,
  isProductionLikeEnvironment,
  parsePlatformAuthMode,
  parsePlatformAuthVerifyUrl,
  type PlatformAuthMode,
} from '@trada/shared/moduleAccess'

export interface RuntimeConfig {
  authBridgeSecret: string
  host: string
  internalPlatformToken: string
  coreDatabaseUrl?: string
  port: number
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  sqlitePath: string
  evidenceDeduplicationEnabled: boolean
  sessionCookieName: string
  sessionCookiePath: string
  secureSessionCookie: boolean
}

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): RuntimeConfig {
  const evidenceDeduplicationValue = env.FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED?.trim().toLowerCase() ?? ''
  if (!['', '0', 'false', '1', 'true'].includes(evidenceDeduplicationValue)) {
    throw new Error('FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED must be true, false, 1 or 0')
  }
  const evidenceDeduplicationEnabled = evidenceDeduplicationValue === '1' || evidenceDeduplicationValue === 'true'
  const port = Number.parseInt(env.PORT ?? '8791', 10)
  const authBridgeSecret = env.AUTH_BRIDGE_SECRET?.trim()
  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()
  const coreDatabaseUrl = env.CORE_DATABASE_URL?.trim() || env.DATABASE_URL?.trim()
  const isProductionLike = isProductionLikeEnvironment(env.NODE_ENV)
  const platformAuthModeValue = env.PLATFORM_AUTH_MODE?.trim()
  const secureSessionCookie = env.SESSION_COOKIE_SECURE == null
    ? isProductionLike
    : ['1', 'true', 'yes', 'on'].includes(env.SESSION_COOKIE_SECURE.trim().toLowerCase())

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (isProductionLike) {
    assertStrongProductionSecret('AUTH_BRIDGE_SECRET', authBridgeSecret)
    assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalPlatformToken)
    if (!coreDatabaseUrl) {
      throw new Error('生产类环境（含 staging/qa）必须配置 CORE_DATABASE_URL 或 DATABASE_URL 连接统一核心 PostgreSQL 数据库')
    }

    if (!platformAuthModeValue) {
      throw new Error('生产类环境（含 staging/qa）必须显式设置 PLATFORM_AUTH_MODE')
    }
    if (platformAuthModeValue !== 'required') {
      throw new Error('生产类环境（含 staging/qa）PLATFORM_AUTH_MODE 必须为 required')
    }

    if (!secureSessionCookie) {
      throw new Error('生产类环境（含 staging/qa）SESSION_COOKIE_SECURE 必须启用')
    }
  }

  const platformAuthMode = parsePlatformAuthMode(platformAuthModeValue)
  const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(
    env.PLATFORM_AUTH_VERIFY_URL,
    platformAuthMode,
  )

  return {
    authBridgeSecret: authBridgeSecret || 'dev-session-secret',
    host: env.HOST?.trim() || '127.0.0.1',
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    coreDatabaseUrl,
    port,
    platformAuthMode,
    platformAuthVerifyUrl,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    evidenceDeduplicationEnabled,
    sqlitePath: resolveRuntimePath(cwd, env.SQLITE_PATH?.trim() || 'data/formdesk.sqlite'),
    sessionCookieName: env.SESSION_COOKIE_NAME?.trim() || 'formdesk_session',
    sessionCookiePath: env.SESSION_COOKIE_PATH?.trim() || '/',
    secureSessionCookie,
  }
}

export function ensureRuntimeDirectories(config: Pick<RuntimeConfig, 'sqlitePath'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
}
