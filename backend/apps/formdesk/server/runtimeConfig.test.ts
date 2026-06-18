import { describe, expect, it } from 'vitest'
import { loadRuntimeConfig } from './runtimeConfig'

describe('loadRuntimeConfig', () => {
  it('binds to localhost by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/formdesk').host).toBe('127.0.0.1')
  })

  it('allows an explicit host override', () => {
    expect(loadRuntimeConfig({ HOST: '0.0.0.0' }, '/tmp/formdesk').host).toBe('0.0.0.0')
  })

  it('requires an explicit auth bridge secret in production', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/formdesk')).toThrow(
      /AUTH_BRIDGE_SECRET/,
    )
    expect(
      loadRuntimeConfig(
        { AUTH_BRIDGE_SECRET: 'shared-secret', NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: 'internal-secret' },
        '/tmp/formdesk',
      ).authBridgeSecret,
    ).toBe('shared-secret')
  })

  it('requires an explicit internal platform token in production', () => {
    expect(() => loadRuntimeConfig({ AUTH_BRIDGE_SECRET: 'shared-secret', NODE_ENV: 'production' }, '/tmp/formdesk')).toThrow(
      /TRADA_INTERNAL_TOKEN/,
    )
  })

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
