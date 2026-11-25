import { describe, expect, it } from 'vitest'
import { loadRuntimeConfig as loadRuntimeConfigImpl } from './runtimeConfig'

const loadRuntimeConfig = (env: NodeJS.ProcessEnv, cwd?: string) => loadRuntimeConfigImpl({ NODE_ENV: 'development', ...env }, cwd)

describe('loadRuntimeConfig', () => {
  const strongBridgeSecret = 'formdesk-bridge-secret-32-bytes-minimum'
  const strongInternalToken = 'formdesk-internal-token-32-bytes-minimum'
  const platformAuthVerifyUrl = 'http://127.0.0.1:5176'
  const coreDatabaseUrl = 'postgresql://core:test@127.0.0.1:5432/core'

  it.each([undefined, '', '0', 'false', ' FALSE '])('keeps evidence deduplication off for %s', value => {
    expect(loadRuntimeConfig({ FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED: value }).evidenceDeduplicationEnabled).toBe(false)
  })

  it.each(['1', 'true', ' TRUE '])('enables new evidence deduplication explicitly with %s', value => {
    expect(loadRuntimeConfig({ FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED: value }).evidenceDeduplicationEnabled).toBe(true)
  })

  it.each(['yes', 'tru', '2'])('rejects ambiguous evidence configuration %s', value => {
    expect(() => loadRuntimeConfig({ FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED: value })).toThrow(/FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED/)
  })

  it('binds to localhost by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/formdesk').host).toBe('127.0.0.1')
  })

  it('allows an explicit host override', () => {
    expect(loadRuntimeConfig({ HOST: '0.0.0.0' }, '/tmp/formdesk').host).toBe('0.0.0.0')
  })

  it('fails closed when NODE_ENV is unset', () => {
    expect(() => loadRuntimeConfigImpl({}, '/tmp/formdesk')).toThrow(/AUTH_BRIDGE_SECRET/)
  })

  it('requires an explicit auth bridge secret in production', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/formdesk')).toThrow(
      /AUTH_BRIDGE_SECRET/,
    )
    expect(
      loadRuntimeConfig(
        {
          AUTH_BRIDGE_SECRET: strongBridgeSecret,
          CORE_DATABASE_URL: coreDatabaseUrl,
          NODE_ENV: 'production',
          PLATFORM_AUTH_MODE: 'required',
          PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
          TRADA_INTERNAL_TOKEN: strongInternalToken,
        },
        '/tmp/formdesk',
      ).authBridgeSecret,
    ).toBe(strongBridgeSecret)
  })

  it('requires an explicit internal platform token in production', () => {
    expect(() => loadRuntimeConfig({ AUTH_BRIDGE_SECRET: strongBridgeSecret, NODE_ENV: 'production' }, '/tmp/formdesk')).toThrow(
      /TRADA_INTERNAL_TOKEN/,
    )
  })

  it('requires CORE_DATABASE_URL or DATABASE_URL in production', () => {
    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: strongBridgeSecret,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/CORE_DATABASE_URL/)
  })

  it('rejects short and placeholder production secrets using UTF-8 byte length', () => {
    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: 'x',
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/32/)

    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: 'change-me',
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/placeholder/i)

    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: 'replace-with-same-secret-as-stoka',
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/placeholder/i)

    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: strongBridgeSecret,
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: 'short-token',
    }, '/tmp/formdesk')).toThrow(/32/)

    expect(loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: '密'.repeat(11),
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk').authBridgeSecret).toBe('密'.repeat(11))
  })

  it('requires PassAuth required mode in production', () => {
    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: strongBridgeSecret,
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_MODE/)

    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: strongBridgeSecret,
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'bridge',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/required/)
  })

  it.each(['development', 'test', 'production'])(
    'requires a valid platform verifier URL in required mode for NODE_ENV=%s',
    (nodeEnv) => {
      const baseEnv = {
        ...(nodeEnv === 'production'
          ? {
              AUTH_BRIDGE_SECRET: strongBridgeSecret,
              CORE_DATABASE_URL: coreDatabaseUrl,
              SESSION_COOKIE_SECURE: 'true',
              TRADA_INTERNAL_TOKEN: strongInternalToken,
            }
          : {}),
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
      }

      expect(() => loadRuntimeConfig(baseEnv, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: '   ',
      }, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: 'not a URL',
      }, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: 'ftp://passauth.test',
      }, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      }, '/tmp/formdesk').platformAuthVerifyUrl).toBe(platformAuthVerifyUrl)
    },
  )

  it.each(['bridge', 'off'] as const)(
    'allows %s mode without a verifier URL but validates an explicitly configured URL',
    (platformAuthMode) => {
      expect(loadRuntimeConfig({
        PLATFORM_AUTH_MODE: platformAuthMode,
      }, '/tmp/formdesk').platformAuthVerifyUrl).toBeUndefined()
      expect(() => loadRuntimeConfig({
        PLATFORM_AUTH_MODE: platformAuthMode,
        PLATFORM_AUTH_VERIFY_URL: 'not a URL',
      }, '/tmp/formdesk')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(loadRuntimeConfig({
        PLATFORM_AUTH_MODE: platformAuthMode,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      }, '/tmp/formdesk').platformAuthVerifyUrl).toBe(platformAuthVerifyUrl)
    },
  )

  it.each(['bridge', 'off'] as const)(
    'rejects production %s mode even when a verifier URL is configured',
    (platformAuthMode) => {
      const baseEnv = {
        AUTH_BRIDGE_SECRET: strongBridgeSecret,
        CORE_DATABASE_URL: coreDatabaseUrl,
        NODE_ENV: 'production',
        PLATFORM_AUTH_MODE: platformAuthMode,
        SESSION_COOKIE_SECURE: 'true',
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }

      expect(() => loadRuntimeConfig(baseEnv, '/tmp/formdesk')).toThrow(/required/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      }, '/tmp/formdesk')).toThrow(/required/)
    },
  )

  it('rejects an explicitly insecure session cookie in production', () => {
    expect(() => loadRuntimeConfig({
      AUTH_BRIDGE_SECRET: strongBridgeSecret,
      CORE_DATABASE_URL: coreDatabaseUrl,
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      SESSION_COOKIE_SECURE: 'false',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/formdesk')).toThrow(/SESSION_COOKIE_SECURE/)
  })

  it.each(['staging', 'qa'])(
    'applies production secret, explicit auth, and secure-cookie guards in %s',
    (nodeEnv) => {
      expect(() => loadRuntimeConfig({ NODE_ENV: nodeEnv }, '/tmp/formdesk')).toThrow(/AUTH_BRIDGE_SECRET/)

      const hardenedEnv = {
        AUTH_BRIDGE_SECRET: strongBridgeSecret,
        CORE_DATABASE_URL: coreDatabaseUrl,
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }
      expect(loadRuntimeConfig(hardenedEnv, '/tmp/formdesk')).toMatchObject({
        platformAuthMode: 'required',
        secureSessionCookie: true,
      })
      expect(() => loadRuntimeConfig({
        ...hardenedEnv,
        SESSION_COOKIE_SECURE: 'false',
      }, '/tmp/formdesk')).toThrow(/SESSION_COOKIE_SECURE/)
    },
  )

  it('reads the session cookie path explicitly', () => {
    expect(loadRuntimeConfig({ SESSION_COOKIE_PATH: '/formdesk' }, '/tmp/formdesk').sessionCookiePath).toBe(
      '/formdesk',
    )
  })

  it('rejects invalid platform auth mode values', () => {
    expect(() => loadRuntimeConfig({ PLATFORM_AUTH_MODE: 'requried' }, '/tmp/formdesk')).toThrow(
      /PLATFORM_AUTH_MODE/,
    )
  })
})
