// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const originalSessionCookieSecure = process.env.SESSION_COOKIE_SECURE
const originalTrustProxy = process.env.TRUST_PROXY
const originalSessionCookieName = process.env.SESSION_COOKIE_NAME
const originalSessionCookiePath = process.env.SESSION_COOKIE_PATH
const originalSessionSecret = process.env.SESSION_SECRET
const originalAuthBridgeSecret = process.env.AUTH_BRIDGE_SECRET
const originalInternalToken = process.env.TRADA_INTERNAL_TOKEN
const originalInitialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD
const originalPlatformAuthMode = process.env.PLATFORM_AUTH_MODE
const originalPlatformAuthVerifyUrl = process.env.PLATFORM_AUTH_VERIFY_URL
const originalCompatUserPasswordsJson = process.env.COMPAT_USER_PASSWORDS_JSON
const originalStokaCompatUserPasswordsJson = process.env.STOKA_COMPAT_USER_PASSWORDS_JSON
const originalBackupRetentionDays = process.env.BACKUP_RETENTION_DAYS
const originalNodeEnv = process.env.NODE_ENV
const originalFeishuAppId = process.env.STOKA_FEISHU_APP_ID
const originalFeishuAppSecret = process.env.STOKA_FEISHU_APP_SECRET
const originalFeishuBitableMode = process.env.STOKA_FEISHU_BITABLE_MODE
const strongSessionSecret = 'stoka-session-secret-32-bytes-minimum'
const strongBridgeSecret = 'stoka-bridge-secret-32-bytes-minimum'
const strongInternalToken = 'stoka-internal-token-32-bytes-minimum'
const platformAuthVerifyUrl = 'http://127.0.0.1:5176'

afterEach(() => {
  if (originalSessionCookieSecure === undefined) {
    delete process.env.SESSION_COOKIE_SECURE
  } else {
    process.env.SESSION_COOKIE_SECURE = originalSessionCookieSecure
  }
  if (originalTrustProxy === undefined) {
    delete process.env.TRUST_PROXY
  } else {
    process.env.TRUST_PROXY = originalTrustProxy
  }
  if (originalSessionCookieName === undefined) {
    delete process.env.SESSION_COOKIE_NAME
  } else {
    process.env.SESSION_COOKIE_NAME = originalSessionCookieName
  }
  if (originalSessionCookiePath === undefined) {
    delete process.env.SESSION_COOKIE_PATH
  } else {
    process.env.SESSION_COOKIE_PATH = originalSessionCookiePath
  }
  if (originalSessionSecret === undefined) {
    delete process.env.SESSION_SECRET
  } else {
    process.env.SESSION_SECRET = originalSessionSecret
  }
  if (originalAuthBridgeSecret === undefined) {
    delete process.env.AUTH_BRIDGE_SECRET
  } else {
    process.env.AUTH_BRIDGE_SECRET = originalAuthBridgeSecret
  }
  if (originalInternalToken === undefined) {
    delete process.env.TRADA_INTERNAL_TOKEN
  } else {
    process.env.TRADA_INTERNAL_TOKEN = originalInternalToken
  }
  if (originalInitialAdminPassword === undefined) {
    delete process.env.INITIAL_ADMIN_PASSWORD
  } else {
    process.env.INITIAL_ADMIN_PASSWORD = originalInitialAdminPassword
  }
  if (originalPlatformAuthMode === undefined) {
    delete process.env.PLATFORM_AUTH_MODE
  } else {
    process.env.PLATFORM_AUTH_MODE = originalPlatformAuthMode
  }
  if (originalPlatformAuthVerifyUrl === undefined) {
    delete process.env.PLATFORM_AUTH_VERIFY_URL
  } else {
    process.env.PLATFORM_AUTH_VERIFY_URL = originalPlatformAuthVerifyUrl
  }
  if (originalCompatUserPasswordsJson === undefined) {
    delete process.env.COMPAT_USER_PASSWORDS_JSON
  } else {
    process.env.COMPAT_USER_PASSWORDS_JSON = originalCompatUserPasswordsJson
  }
  if (originalStokaCompatUserPasswordsJson === undefined) {
    delete process.env.STOKA_COMPAT_USER_PASSWORDS_JSON
  } else {
    process.env.STOKA_COMPAT_USER_PASSWORDS_JSON = originalStokaCompatUserPasswordsJson
  }
  if (originalBackupRetentionDays === undefined) {
    delete process.env.BACKUP_RETENTION_DAYS
  } else {
    process.env.BACKUP_RETENTION_DAYS = originalBackupRetentionDays
  }
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV
  } else {
    process.env.NODE_ENV = originalNodeEnv
  }
  if (originalFeishuAppId === undefined) {
    delete process.env.STOKA_FEISHU_APP_ID
  } else {
    process.env.STOKA_FEISHU_APP_ID = originalFeishuAppId
  }
  if (originalFeishuAppSecret === undefined) {
    delete process.env.STOKA_FEISHU_APP_SECRET
  } else {
    process.env.STOKA_FEISHU_APP_SECRET = originalFeishuAppSecret
  }
  if (originalFeishuBitableMode === undefined) {
    delete process.env.STOKA_FEISHU_BITABLE_MODE
  } else {
    process.env.STOKA_FEISHU_BITABLE_MODE = originalFeishuBitableMode
  }
  vi.resetModules()
})

describe('env', () => {
  it('defaults missing boolean flags to false', async () => {
    vi.resetModules()
    delete process.env.SESSION_COOKIE_SECURE
    delete process.env.TRUST_PROXY

    const { env } = await import('../../server/env')

    expect(env.SESSION_COOKIE_SECURE).toBe(false)
    expect(env.TRUST_PROXY).toBe(false)
    expect(env.SESSION_COOKIE_NAME).toBe('stoka_session')
    expect(env.SESSION_COOKIE_PATH).toBe('/')
  })

  it('uses an explicit auth bridge secret or falls back to the session secret', async () => {
    vi.resetModules()
    process.env.SESSION_SECRET = 'session-secret'
    delete process.env.AUTH_BRIDGE_SECRET

    expect((await import('../../server/env')).env.AUTH_BRIDGE_SECRET).toBe('session-secret')

    vi.resetModules()
    process.env.AUTH_BRIDGE_SECRET = 'bridge-secret'

    expect((await import('../../server/env')).env.AUTH_BRIDGE_SECRET).toBe('bridge-secret')
  })

  it('parses string booleans explicitly', async () => {
    vi.resetModules()
    process.env.SESSION_COOKIE_SECURE = 'false'
    process.env.TRUST_PROXY = 'true'

    const { env } = await import('../../server/env')

    expect(env.SESSION_COOKIE_SECURE).toBe(false)
    expect(env.TRUST_PROXY).toBe(true)
  })

  it('reads session cookie name and path explicitly', async () => {
    vi.resetModules()
    process.env.SESSION_COOKIE_NAME = 'custom_stoka_session'
    process.env.SESSION_COOKIE_PATH = '/stoka'

    const { env } = await import('../../server/env')

    expect(env.SESSION_COOKIE_NAME).toBe('custom_stoka_session')
    expect(env.SESSION_COOKIE_PATH).toBe('/stoka')
  })

  it.each(['0', '-1', '1.5', 'not-a-number'])('rejects unsafe BACKUP_RETENTION_DAYS=%s at startup', async (retentionDays) => {
    process.env.BACKUP_RETENTION_DAYS = retentionDays
    vi.resetModules()

    await expect(import('../../server/env')).rejects.toThrow()
  })

  it('treats an unset NODE_ENV as production-like', async () => {
    vi.resetModules()
    delete process.env.NODE_ENV
    delete process.env.SESSION_SECRET
    delete process.env.AUTH_BRIDGE_SECRET
    delete process.env.TRADA_INTERNAL_TOKEN

    await expect(import('../../server/env')).rejects.toThrow()
  })

  it('requires explicit non-dev secrets in production', async () => {
    vi.resetModules()
    process.env.NODE_ENV = 'production'
    delete process.env.SESSION_SECRET
    delete process.env.AUTH_BRIDGE_SECRET

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_SECRET/)

    vi.resetModules()
    process.env.SESSION_SECRET = 'dev-session-secret'
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_SECRET/)

    vi.resetModules()
    process.env.SESSION_SECRET = strongSessionSecret
    delete process.env.AUTH_BRIDGE_SECRET

    await expect(import('../../server/env')).rejects.toThrow(/AUTH_BRIDGE_SECRET/)
  })

  it('rejects short and placeholder production secrets using UTF-8 byte length', async () => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'true'
    process.env.PLATFORM_AUTH_MODE = 'required'
    process.env.SESSION_SECRET = 'x'
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken

    await expect(import('../../server/env')).rejects.toThrow(/32/)

    vi.resetModules()
    process.env.SESSION_SECRET = strongSessionSecret
    process.env.AUTH_BRIDGE_SECRET = 'change-me'

    await expect(import('../../server/env')).rejects.toThrow(/placeholder/i)

    vi.resetModules()
    process.env.AUTH_BRIDGE_SECRET = 'replace-with-same-secret-as-formdesk'

    await expect(import('../../server/env')).rejects.toThrow(/placeholder/i)

    vi.resetModules()
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = 'replace-with-same-internal-token-as-passauth-and-formdesk'

    await expect(import('../../server/env')).rejects.toThrow(/placeholder/i)

    vi.resetModules()
    process.env.TRADA_INTERNAL_TOKEN = 'short-token'

    await expect(import('../../server/env')).rejects.toThrow(/32/)

    vi.resetModules()
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
    process.env.INITIAL_ADMIN_PASSWORD = 'replace-before-first-seed'

    await expect(import('../../server/env')).rejects.toThrow(/placeholder/i)

    vi.resetModules()
    delete process.env.INITIAL_ADMIN_PASSWORD
    process.env.SESSION_SECRET = '密'.repeat(11)
    process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl

    expect((await import('../../server/env')).env.SESSION_SECRET).toBe('密'.repeat(11))
  })

  it('requires PassAuth required mode in production', async () => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = strongSessionSecret
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'true'
    delete process.env.PLATFORM_AUTH_MODE

    await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_MODE/)

    vi.resetModules()
    process.env.PLATFORM_AUTH_MODE = 'bridge'

    await expect(import('../../server/env')).rejects.toThrow(/required/)
  })

  it.each(['bridge', 'off'] as const)('rejects production %s mode', async (platformAuthMode) => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = strongSessionSecret
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'true'
    process.env.PLATFORM_AUTH_MODE = platformAuthMode
    process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
    vi.resetModules()

    await expect(import('../../server/env')).rejects.toThrow(/required/)
  })

  it.each(['development', 'test', 'production'])(
    'requires a valid platform verifier URL in required mode for NODE_ENV=%s',
    async (nodeEnv) => {
      process.env.NODE_ENV = nodeEnv
      process.env.PLATFORM_AUTH_MODE = 'required'
      delete process.env.PLATFORM_AUTH_VERIFY_URL
      if (nodeEnv === 'production') {
        process.env.SESSION_SECRET = strongSessionSecret
        process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
        process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
        process.env.SESSION_COOKIE_SECURE = 'true'
        process.env.TRUST_PROXY = 'true'
      }

      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_VERIFY_URL/)

      process.env.PLATFORM_AUTH_VERIFY_URL = '   '
      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_VERIFY_URL/)

      process.env.PLATFORM_AUTH_VERIFY_URL = 'not a URL'
      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_VERIFY_URL/)

      process.env.PLATFORM_AUTH_VERIFY_URL = 'ftp://passauth.test'
      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_VERIFY_URL/)

      process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
      vi.resetModules()
      expect((await import('../../server/env')).env.PLATFORM_AUTH_VERIFY_URL).toBe(platformAuthVerifyUrl)
    },
  )

  it.each([
    ['development', 'bridge'],
    ['development', 'off'],
  ] as const)(
    'allows %s %s mode without a verifier URL but validates an explicitly configured URL',
    async (nodeEnv, platformAuthMode) => {
      process.env.NODE_ENV = nodeEnv
      process.env.PLATFORM_AUTH_MODE = platformAuthMode
      delete process.env.PLATFORM_AUTH_VERIFY_URL
      if (nodeEnv === 'production') {
        process.env.SESSION_SECRET = strongSessionSecret
        process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
        process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
        process.env.SESSION_COOKIE_SECURE = 'true'
        process.env.TRUST_PROXY = 'true'
      }

      vi.resetModules()
      expect((await import('../../server/env')).env.PLATFORM_AUTH_VERIFY_URL).toBeUndefined()

      process.env.PLATFORM_AUTH_VERIFY_URL = 'not a URL'
      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/PLATFORM_AUTH_VERIFY_URL/)

      process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
      vi.resetModules()
      expect((await import('../../server/env')).env.PLATFORM_AUTH_VERIFY_URL).toBe(platformAuthVerifyUrl)
    },
  )

  it('requires secure proxy-safe cookies in production', async () => {
    vi.resetModules()
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = strongSessionSecret
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
    process.env.PLATFORM_AUTH_MODE = 'required'
    process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
    process.env.SESSION_COOKIE_SECURE = 'false'
    process.env.TRUST_PROXY = 'true'

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_COOKIE_SECURE/)

    vi.resetModules()
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'false'

    await expect(import('../../server/env')).rejects.toThrow(/TRUST_PROXY/)
  })

  it.each(['staging', 'qa'])(
    'applies production secret, explicit auth, and secure-cookie guards in %s',
    async (nodeEnv) => {
      process.env.NODE_ENV = nodeEnv
      delete process.env.SESSION_SECRET
      delete process.env.AUTH_BRIDGE_SECRET
      delete process.env.TRADA_INTERNAL_TOKEN
      delete process.env.PLATFORM_AUTH_MODE
      delete process.env.PLATFORM_AUTH_VERIFY_URL
      delete process.env.SESSION_COOKIE_SECURE
      delete process.env.TRUST_PROXY

      vi.resetModules()
      await expect(import('../../server/env')).rejects.toThrow(/SESSION_SECRET/)

      process.env.SESSION_SECRET = strongSessionSecret
      process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
      process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
      process.env.PLATFORM_AUTH_MODE = 'required'
      process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
      process.env.SESSION_COOKIE_SECURE = 'true'
      process.env.TRUST_PROXY = 'true'
      vi.resetModules()

      await expect(import('../../server/env')).resolves.toMatchObject({
        env: expect.objectContaining({
          PLATFORM_AUTH_MODE: 'required',
          SESSION_COOKIE_SECURE: true,
          TRUST_PROXY: true,
        }),
      })
    },
  )

  it.each(['COMPAT_USER_PASSWORDS_JSON', 'STOKA_COMPAT_USER_PASSWORDS_JSON'] as const)(
    'rejects weak production compatibility passwords from %s without echoing them',
    async (variableName) => {
      process.env.NODE_ENV = 'production'
      process.env.SESSION_SECRET = strongSessionSecret
      process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
      process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
      process.env.PLATFORM_AUTH_MODE = 'required'
      process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
      process.env.SESSION_COOKIE_SECURE = 'true'
      process.env.TRUST_PROXY = 'true'
      const weakPassword = 'short-password'
      process.env[variableName] = JSON.stringify({ jessie: weakPassword })

      let failure: unknown
      try {
        await import('../../server/env')
      } catch (error) {
        failure = error
      }
      expect(failure).toBeInstanceOf(Error)
      expect(String((failure as Error).message)).toMatch(/32/)
      expect(String((failure as Error).message)).not.toContain(weakPassword)

      vi.resetModules()
      const placeholderPassword = 'replace-with-long-random-password'
      process.env[variableName] = JSON.stringify({ jessie: placeholderPassword })
      await expect(import('../../server/env')).rejects.toThrow(/placeholder/i)

      vi.resetModules()
      process.env[variableName] = JSON.stringify({ jessie: '强'.repeat(11) })
      await expect(import('../../server/env')).resolves.toBeDefined()
    },
  )

  it('rejects mock Feishu mode and weak Feishu secrets in production', async () => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = strongSessionSecret
    process.env.AUTH_BRIDGE_SECRET = strongBridgeSecret
    process.env.TRADA_INTERNAL_TOKEN = strongInternalToken
    process.env.PLATFORM_AUTH_MODE = 'required'
    process.env.PLATFORM_AUTH_VERIFY_URL = platformAuthVerifyUrl
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'true'
    process.env.STOKA_FEISHU_BITABLE_MODE = 'mock'
    vi.resetModules()
    await expect(import('../../server/env')).rejects.toThrow(/STOKA_FEISHU_BITABLE_MODE=mock/)

    vi.resetModules()
    process.env.STOKA_FEISHU_BITABLE_MODE = 'live'
    process.env.STOKA_FEISHU_APP_ID = 'replace-me'
    process.env.STOKA_FEISHU_APP_SECRET = 's'.repeat(32)
    await expect(import('../../server/env')).rejects.toThrow(/STOKA_FEISHU_APP_ID/)

    vi.resetModules()
    process.env.STOKA_FEISHU_APP_ID = 'invalid-no-prefix'
    await expect(import('../../server/env')).rejects.toThrow(/STOKA_FEISHU_APP_ID/)

    vi.resetModules()
    process.env.STOKA_FEISHU_APP_ID = 'cli_a1b2c3d4e5f67890'
    process.env.STOKA_FEISHU_APP_SECRET = 'secret-short'
    await expect(import('../../server/env')).rejects.toThrow(/STOKA_FEISHU_APP_SECRET/)

    vi.resetModules()
    process.env.STOKA_FEISHU_APP_ID = 'cli_a1b2c3d4e5f67890'
    process.env.STOKA_FEISHU_APP_SECRET = 's'.repeat(32)
    await expect(import('../../server/env')).resolves.toBeDefined()
  })

  it('validates production Feishu app id requirements', async () => {
    const { assertProductionFeishuAppId } = await import('../../server/env')
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', '')).toThrow(/required/)
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', '   ')).toThrow(/required/)
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', 'replace-me')).toThrow(/placeholder/)
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', 'test')).toThrow(/placeholder/)
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', 'not_cli_id')).toThrow(/must be a valid Feishu App ID starting with 'cli_'/)
    expect(() => assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', 'cli_12')).toThrow(/at least 8 characters/)
    expect(assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', 'cli_a1b2c3d4e5f67890')).toBe('cli_a1b2c3d4e5f67890')
  })
})
