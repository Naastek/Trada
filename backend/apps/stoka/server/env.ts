import { z } from 'zod'
import {
  assertStrongProductionSecret,
  isProductionLikeEnvironment,
  parsePlatformAuthVerifyUrl,
} from '@trada/shared/moduleAccess'

const devSessionSecret = 'dev-session-secret'

function assertStrongCompatibilityPasswords(name: string, raw: string | undefined): void {
  if (!raw?.trim()) return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${name} must be a JSON object in a production-like environment`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object in a production-like environment`)
  }
  for (const [username, password] of Object.entries(parsed)) {
    assertStrongProductionSecret(`${name} password for ${username}`, typeof password === 'string' ? password : undefined)
  }
}

export function assertProductionFeishuAppId(name: string, value: string | null | undefined): string {
  const normalized = value?.trim() ?? ''

  if (!normalized) {
    throw new Error(`${name} is required in a production-like environment`)
  }

  const lower = normalized.toLowerCase()
  if (
    lower === 'change-me' ||
    lower === 'changeme' ||
    lower === 'replace-me' ||
    lower === 'test' ||
    lower === 'placeholder' ||
    lower.startsWith('replace-with')
  ) {
    throw new Error(`${name} must not use a known placeholder in a production-like environment`)
  }

  if (!normalized.startsWith('cli_') || normalized.length < 8) {
    throw new Error(`${name} must be a valid Feishu App ID starting with 'cli_' and containing at least 8 characters`)
  }

  return normalized
}

function envBoolean(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === '') {
      return undefined
    }
    if (typeof value === 'boolean') {
      return value
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) {
        return true
      }
      if (['false', '0', 'no', 'n', 'off'].includes(normalized)) {
        return false
      }
    }
    return value
  }, z.boolean().optional()).default(defaultValue)
}

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default('postgres://stoka:stoka@localhost:5432/stoka'),
  SESSION_SECRET: z.string().default(devSessionSecret),
  AUTH_BRIDGE_SECRET: z.string().optional(),
  TRADA_INTERNAL_TOKEN: z.string().optional(),
  FOLIO_SERVICE_TOKEN: z.string().optional(),
  FOLIO_API_BASE_URL: z.string().optional(),
  FOLIO_MANAGED_SOURCES_PATH: z.string().optional(),
  PLATFORM_AUTH_MODE: z.enum(['off', 'bridge', 'required']).default('bridge'),
  PLATFORM_AUTH_VERIFY_URL: z.string().optional(),
  PLATFORM_SESSION_COOKIE_NAME: z.string().default('passauth_session'),
  COMPAT_USER_PASSWORDS_JSON: z.string().optional(),
  STOKA_COMPAT_USER_PASSWORDS_JSON: z.string().optional(),
  SESSION_COOKIE_NAME: z.string().default('stoka_session'),
  SESSION_COOKIE_PATH: z.string().default('/'),
  SESSION_COOKIE_SECURE: envBoolean(false),
  TRUST_PROXY: envBoolean(false),
  INITIAL_ADMIN_PASSWORD: z.string().optional(),
  BACKUP_DIR: z.string().default('./backups'),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  BACKUP_CRON: z.string().default('0 2 * * *'),
  FRONTEND_DIST_PATH: z.string().optional(),
  STOKA_FEISHU_APP_ID: z.string().optional(),
  STOKA_FEISHU_APP_SECRET: z.string().optional(),
  STOKA_FEISHU_BITABLE_MODE: z.enum(['live', 'mock']).default('live'),
  STOKA_FEISHU_OPEN_API_BASE_URL: z.string().default('https://open.feishu.cn'),
})

const parsedEnv = envSchema.parse(process.env)
const sessionSecret = process.env.SESSION_SECRET?.trim()
const authBridgeSecret = process.env.AUTH_BRIDGE_SECRET?.trim()
const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
const folioServiceToken = process.env.FOLIO_SERVICE_TOKEN?.trim()
const folioApiBaseUrl = process.env.FOLIO_API_BASE_URL?.trim()
const folioManagedSourcesPath = process.env.FOLIO_MANAGED_SOURCES_PATH?.trim()
const initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD?.trim()
const platformAuthMode = process.env.PLATFORM_AUTH_MODE?.trim()
const feishuAppId = process.env.STOKA_FEISHU_APP_ID?.trim()
const feishuAppSecret = process.env.STOKA_FEISHU_APP_SECRET?.trim()
const feishuBitableMode = parsedEnv.STOKA_FEISHU_BITABLE_MODE

if (isProductionLikeEnvironment(parsedEnv.NODE_ENV)) {
  assertStrongProductionSecret('SESSION_SECRET', sessionSecret)
  assertStrongProductionSecret('AUTH_BRIDGE_SECRET', authBridgeSecret)
  assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)
  if (folioServiceToken) assertStrongProductionSecret('FOLIO_SERVICE_TOKEN', folioServiceToken)
  if (folioServiceToken && !folioManagedSourcesPath) throw new Error('FOLIO_MANAGED_SOURCES_PATH 在启用 Folio 投影时必须配置')
  if (folioManagedSourcesPath && !folioManagedSourcesPath.startsWith('/')) throw new Error('FOLIO_MANAGED_SOURCES_PATH 在生产环境必须是绝对路径')

  if (initialAdminPassword) {
    assertStrongProductionSecret('INITIAL_ADMIN_PASSWORD', initialAdminPassword)
  }
  assertStrongCompatibilityPasswords('COMPAT_USER_PASSWORDS_JSON', parsedEnv.COMPAT_USER_PASSWORDS_JSON)
  assertStrongCompatibilityPasswords('STOKA_COMPAT_USER_PASSWORDS_JSON', parsedEnv.STOKA_COMPAT_USER_PASSWORDS_JSON)

  if (!platformAuthMode) {
    throw new Error('PLATFORM_AUTH_MODE must be set explicitly in a production-like environment')
  }
  if (platformAuthMode !== 'required') {
    throw new Error('PLATFORM_AUTH_MODE must be required in a production-like environment')
  }
  if (!parsedEnv.SESSION_COOKIE_SECURE) {
    throw new Error('SESSION_COOKIE_SECURE must be true in a production-like environment')
  }
  if (!parsedEnv.TRUST_PROXY) {
    throw new Error('TRUST_PROXY must be true in a production-like environment so secure cookies work behind TLS termination')
  }
  if (feishuBitableMode === 'mock') {
    throw new Error('STOKA_FEISHU_BITABLE_MODE=mock is not allowed in a production-like environment')
  }
  if (feishuAppId || feishuAppSecret) {
    assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', feishuAppId)
    assertStrongProductionSecret('STOKA_FEISHU_APP_SECRET', feishuAppSecret)
  }
}

const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(
  parsedEnv.PLATFORM_AUTH_VERIFY_URL,
  parsedEnv.PLATFORM_AUTH_MODE,
)

const compatUserPasswordsJson =
  parsedEnv.COMPAT_USER_PASSWORDS_JSON?.trim() || parsedEnv.STOKA_COMPAT_USER_PASSWORDS_JSON?.trim() || undefined

export const env = {
  ...parsedEnv,
  AUTH_BRIDGE_SECRET: parsedEnv.AUTH_BRIDGE_SECRET?.trim() || parsedEnv.SESSION_SECRET,
  TRADA_INTERNAL_TOKEN: parsedEnv.TRADA_INTERNAL_TOKEN?.trim() || 'dev-internal-token',
  FOLIO_SERVICE_TOKEN: folioServiceToken || undefined,
  FOLIO_API_BASE_URL: folioApiBaseUrl || undefined,
  FOLIO_MANAGED_SOURCES_PATH: folioManagedSourcesPath || undefined,
  PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
  COMPAT_USER_PASSWORDS_JSON: compatUserPasswordsJson,
  STOKA_FEISHU_APP_ID: feishuAppId || undefined,
  STOKA_FEISHU_APP_SECRET: feishuAppSecret || undefined,
}
