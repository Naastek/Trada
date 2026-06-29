import { z } from 'zod'

const devSessionSecret = 'dev-session-secret'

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
  BACKUP_RETENTION_DAYS: z.coerce.number().default(30),
  BACKUP_CRON: z.string().default('0 2 * * *'),
  FRONTEND_DIST_PATH: z.string().optional(),
})

const parsedEnv = envSchema.parse(process.env)
const sessionSecret = process.env.SESSION_SECRET?.trim()
const authBridgeSecret = process.env.AUTH_BRIDGE_SECRET?.trim()
const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()

if (parsedEnv.NODE_ENV === 'production') {
  if (!sessionSecret || sessionSecret === devSessionSecret) {
    throw new Error('SESSION_SECRET is required in production and cannot use the development default')
  }
  if (!authBridgeSecret || authBridgeSecret === devSessionSecret) {
    throw new Error('AUTH_BRIDGE_SECRET is required in production and cannot use the development default')
  }
  if (!internalToken || internalToken === devSessionSecret || internalToken === 'dev-internal-token') {
    throw new Error('TRADA_INTERNAL_TOKEN is required in production and cannot use a development default')
  }
  if (!parsedEnv.SESSION_COOKIE_SECURE) {
    throw new Error('SESSION_COOKIE_SECURE must be true in production')
  }
  if (!parsedEnv.TRUST_PROXY) {
    throw new Error('TRUST_PROXY must be true in production so secure cookies work behind TLS termination')
  }
}

const compatUserPasswordsJson =
  parsedEnv.COMPAT_USER_PASSWORDS_JSON?.trim() || parsedEnv.STOKA_COMPAT_USER_PASSWORDS_JSON?.trim() || undefined

export const env = {
  ...parsedEnv,
  AUTH_BRIDGE_SECRET: parsedEnv.AUTH_BRIDGE_SECRET?.trim() || parsedEnv.SESSION_SECRET,
  TRADA_INTERNAL_TOKEN: parsedEnv.TRADA_INTERNAL_TOKEN?.trim() || 'dev-internal-token',
  COMPAT_USER_PASSWORDS_JSON: compatUserPasswordsJson,
}
