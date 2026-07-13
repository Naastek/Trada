import { describe, expect, it } from 'vitest'
import { loadRuntimeConfig } from './runtimeConfig.js'

describe('FapiaoRule runtime config', () => {
  const token = 'fapiaorule-internal-token-32-bytes-minimum'
  it('uses localhost and shared topology defaults', () => {
    const config = loadRuntimeConfig({}, '/tmp/fapiaorule')
    expect(config).toMatchObject({ host: '127.0.0.1', port: 8793, platformAuthMode: 'required' })
    expect(config.platformAuthVerifyUrl).toBe('http://127.0.0.1:5176')
  })
  it('fails closed for production secrets and auth mode', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/fapiaorule')).toThrow(/TRADA_INTERNAL_TOKEN/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token }, '/tmp/fapiaorule')).toThrow(/PLATFORM_AUTH_MODE/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, PLATFORM_AUTH_MODE: 'required' }, '/tmp/fapiaorule')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, PLATFORM_AUTH_MODE: 'required', PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176' }, '/tmp/fapiaorule')).not.toThrow()
  })
})
