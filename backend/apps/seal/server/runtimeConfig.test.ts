import { describe, expect, it } from 'vitest'

import { loadRuntimeConfig } from './runtimeConfig.js'

describe('loadRuntimeConfig', () => {
  const strongInternalToken = 'seal-internal-token-32-bytes-minimum'
  const platformAuthVerifyUrl = 'http://127.0.0.1:5176'

  it('binds to localhost by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/seal').host).toBe('127.0.0.1')
  })

  it('disables demo asset seeding by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/seal').seedDemoAssets).toBe(false)
  })

  it('allows demo asset seeding only when explicitly enabled in development or test', () => {
    expect(loadRuntimeConfig({
      NODE_ENV: 'development',
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal').seedDemoAssets).toBe(true)
    expect(loadRuntimeConfig({
      NODE_ENV: 'test',
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal').seedDemoAssets).toBe(true)
  })

  it.each(['', ' ', ' true ', 'tru', '1', 'TRUE', 'FALSE'])(
    'rejects a non-canonical demo asset flag value: %j',
    (value) => {
      expect(() => loadRuntimeConfig({
        NODE_ENV: 'development',
        SEAL_SEED_DEMO_ASSETS: value,
      }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
    },
  )

  it('fails closed when demo asset seeding is enabled outside development or test', () => {
    expect(() => loadRuntimeConfig({
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      SEAL_SEED_DEMO_ASSETS: 'true',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'staging',
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'qa',
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'unknown',
      SEAL_SEED_DEMO_ASSETS: 'true',
    }, '/tmp/seal')).toThrow(/SEAL_SEED_DEMO_ASSETS/)
  })

  it('allows demo asset seeding to remain explicitly disabled in production', () => {
    expect(loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      SEAL_SEED_DEMO_ASSETS: 'false',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/seal').seedDemoAssets).toBe(false)
  })

  it('requires a strong non-placeholder internal token in production', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/seal')).toThrow(/TRADA_INTERNAL_TOKEN/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: 'short-token',
    }, '/tmp/seal')).toThrow(/32/)
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      TRADA_INTERNAL_TOKEN: 'change-me',
    }, '/tmp/seal')).toThrow(/placeholder/i)
    expect(loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/seal').internalPlatformToken).toBe(strongInternalToken)
    expect(loadRuntimeConfig({
      NODE_ENV: 'production',
      PLATFORM_AUTH_MODE: 'required',
      PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      TRADA_INTERNAL_TOKEN: '密'.repeat(11),
    }, '/tmp/seal').internalPlatformToken).toBe('密'.repeat(11))
  })

  it('requires explicit required auth in production and rejects unsupported bridge/off modes', () => {
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'production',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, '/tmp/seal')).toThrow(/PLATFORM_AUTH_MODE/)

    for (const platformAuthMode of ['bridge', 'off']) {
      expect(() => loadRuntimeConfig({
        NODE_ENV: 'production',
        PLATFORM_AUTH_MODE: platformAuthMode,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }, '/tmp/seal')).toThrow(/Seal.*required|required.*Seal/i)
    }
  })

  it.each(['staging', 'qa'])(
    'applies production token and explicit required-auth guards in %s',
    (nodeEnv) => {
      expect(() => loadRuntimeConfig({ NODE_ENV: nodeEnv }, '/tmp/seal')).toThrow(/TRADA_INTERNAL_TOKEN/)
      expect(() => loadRuntimeConfig({
        NODE_ENV: nodeEnv,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }, '/tmp/seal')).toThrow(/PLATFORM_AUTH_MODE/)

      expect(loadRuntimeConfig({
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }, '/tmp/seal')).toMatchObject({
        internalPlatformToken: strongInternalToken,
        platformAuthMode: 'required',
      })
    },
  )

  it.each(['development', 'test', 'production'])(
    'requires a valid platform verifier URL in required mode for NODE_ENV=%s',
    (nodeEnv) => {
      const baseEnv = {
        ...(nodeEnv === 'production'
          ? { TRADA_INTERNAL_TOKEN: strongInternalToken }
          : {}),
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
      }

      expect(() => loadRuntimeConfig(baseEnv, '/tmp/seal')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: '   ',
      }, '/tmp/seal')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: 'not a URL',
      }, '/tmp/seal')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(() => loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: 'ftp://passauth.test',
      }, '/tmp/seal')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
      expect(loadRuntimeConfig({
        ...baseEnv,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      }, '/tmp/seal').platformAuthVerifyUrl).toBe(platformAuthVerifyUrl)
    },
  )

  it.each(['bridge', 'off'] as const)(
    'rejects unsupported %s mode before Seal can health-start with unusable authentication',
    (platformAuthMode) => {
      expect(() => loadRuntimeConfig({
        PLATFORM_AUTH_MODE: platformAuthMode,
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
      }, '/tmp/seal')).toThrow(/Seal.*required|required.*Seal/i)
    },
  )

})
