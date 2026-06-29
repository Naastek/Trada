// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const originalSessionCookieSecure = process.env.SESSION_COOKIE_SECURE
const originalTrustProxy = process.env.TRUST_PROXY
const originalSessionCookieName = process.env.SESSION_COOKIE_NAME
const originalSessionCookiePath = process.env.SESSION_COOKIE_PATH
const originalSessionSecret = process.env.SESSION_SECRET
const originalAuthBridgeSecret = process.env.AUTH_BRIDGE_SECRET
const originalInternalToken = process.env.TRADA_INTERNAL_TOKEN
const originalNodeEnv = process.env.NODE_ENV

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
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV
  } else {
    process.env.NODE_ENV = originalNodeEnv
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

  it('requires explicit non-dev secrets in production', async () => {
    vi.resetModules()
    process.env.NODE_ENV = 'production'
    delete process.env.SESSION_SECRET
    delete process.env.AUTH_BRIDGE_SECRET

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_SECRET/)

    vi.resetModules()
    process.env.SESSION_SECRET = 'dev-session-secret'
    process.env.AUTH_BRIDGE_SECRET = 'production-bridge-secret'

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_SECRET/)

    vi.resetModules()
    process.env.SESSION_SECRET = 'production-session-secret'
    delete process.env.AUTH_BRIDGE_SECRET

    await expect(import('../../server/env')).rejects.toThrow(/AUTH_BRIDGE_SECRET/)
  })

  it('requires secure proxy-safe cookies in production', async () => {
    vi.resetModules()
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = 'production-session-secret'
    process.env.AUTH_BRIDGE_SECRET = 'production-bridge-secret'
    process.env.TRADA_INTERNAL_TOKEN = 'production-internal-token'
    process.env.SESSION_COOKIE_SECURE = 'false'
    process.env.TRUST_PROXY = 'true'

    await expect(import('../../server/env')).rejects.toThrow(/SESSION_COOKIE_SECURE/)

    vi.resetModules()
    process.env.SESSION_COOKIE_SECURE = 'true'
    process.env.TRUST_PROXY = 'false'

    await expect(import('../../server/env')).rejects.toThrow(/TRUST_PROXY/)
  })
})
