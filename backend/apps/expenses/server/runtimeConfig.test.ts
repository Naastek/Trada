import { describe, expect, it } from 'vitest'
import { loadRuntimeConfig } from './runtimeConfig.js'

describe('Expenses runtime config', () => {
  const token = 'expenses-internal-token-32-bytes-minimum'
  it('uses localhost and shared topology defaults', () => {
    const config = loadRuntimeConfig({ NODE_ENV: 'development' }, '/tmp/expenses')
    expect(config).toMatchObject({ host: '127.0.0.1', port: 8794, platformAuthMode: 'required', storageDir: '/tmp/expenses/data/uploads' })
    expect(config.platformAuthVerifyUrl).toBe('http://127.0.0.1:5176')
  })
  it('fails closed when NODE_ENV is unset', () => {
    expect(() => loadRuntimeConfig({}, '/tmp/expenses')).toThrow(/TRADA_INTERNAL_TOKEN/)
  })

  it('fails closed for production secrets and auth mode', () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production' }, '/tmp/expenses')).toThrow(/TRADA_INTERNAL_TOKEN/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token }, '/tmp/expenses')).toThrow(/EXPENSES_FEISHU_SECRET_KEY/)
    const feishuSecret = 'expenses-feishu-secret-32-bytes-minimum'
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, EXPENSES_FEISHU_SECRET_KEY: feishuSecret }, '/tmp/expenses')).toThrow(/PLATFORM_AUTH_MODE/)
    expect(() => loadRuntimeConfig({ NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, EXPENSES_FEISHU_SECRET_KEY: feishuSecret, PLATFORM_AUTH_MODE: 'required' }, '/tmp/expenses')).toThrow(/PLATFORM_AUTH_VERIFY_URL/)
    const production = { NODE_ENV: 'production', TRADA_INTERNAL_TOKEN: token, EXPENSES_FEISHU_SECRET_KEY: feishuSecret, PLATFORM_AUTH_MODE: 'required', PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176' }
    expect(() => loadRuntimeConfig(production, '/tmp/expenses')).toThrow(/EXPENSES_STORAGE_DIR/)
    expect(() => loadRuntimeConfig({ ...production, EXPENSES_STORAGE_DIR: 'data/uploads' }, '/tmp/expenses')).toThrow(/发布目录/)
    expect(() => loadRuntimeConfig({ ...production, EXPENSES_STORAGE_DIR: '..uploads' }, '/tmp/expenses')).toThrow(/发布目录/)
    expect(() => loadRuntimeConfig({ ...production, EXPENSES_STORAGE_DIR: '../expenses-uploads' }, '/tmp/expenses')).not.toThrow()
    expect(() => loadRuntimeConfig({ ...production, EXPENSES_STORAGE_DIR: '/var/lib/trada/expenses/uploads' }, '/tmp/expenses')).not.toThrow()
  })
})
