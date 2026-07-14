import { describe, expect, it } from 'vitest'
import { loadRuntimeConfig } from './runtimeConfig.js'

describe('Fapiao runtime config', () => {
  const token = 'fapiaorule-internal-token-32-bytes-minimum'
  it('uses localhost and shared topology defaults', () => {
    const config = loadRuntimeConfig({}, '/tmp/fapiaorule')
    expect(config).toMatchObject({ host: '127.0.0.1', port: 8793, platformAuthMode: 'required', storageDir: '/tmp/fapiaorule/data/uploads' })
    expect(config.platformAuthVerifyUrl).toBe('http://127.0.0.1:5176')
  })
  it('fails closed for production secrets and auth mode', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/fapiaorule')).toThrow(/TRADA_INTERNAL_TOKEN/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token }, '/tmp/fapiaorule')).toThrow(/PLATFORM_AUTH_MODE/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, PLATFORM_AUTH_MODE: 'required' }, '/tmp/fapiaorule')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
    const production = { NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, PLATFORM_AUTH_MODE: 'required', PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176' }
    expect(() => loadRuntimeConfig(production, '/tmp/fapiaorule')).toThrow(/FAPIAORULE_STORAGE_DIR/)
    expect(() => loadRuntimeConfig({ ...production, FAPIAORULE_STORAGE_DIR: 'data/uploads' }, '/tmp/fapiaorule')).toThrow(/发布目录/)
    expect(() => loadRuntimeConfig({ ...production, FAPIAORULE_STORAGE_DIR: '..uploads' }, '/tmp/fapiaorule')).toThrow(/发布目录/)
    expect(() => loadRuntimeConfig({ ...production, FAPIAORULE_STORAGE_DIR: '../fapiaorule-uploads' }, '/tmp/fapiaorule')).not.toThrow()
    expect(() => loadRuntimeConfig({ ...production, FAPIAORULE_STORAGE_DIR: '/var/lib/trada/fapiaorule/uploads' }, '/tmp/fapiaorule')).not.toThrow()
  })
})
