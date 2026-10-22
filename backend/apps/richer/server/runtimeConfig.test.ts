import { describe, expect, it } from 'vitest'

import { loadRuntimeConfig } from './runtimeConfig.js'

describe('Richer runtime config', () => {
  it('fails closed when NODE_ENV is unset', () => {
    expect(() => loadRuntimeConfig({
      RICHER_DATABASE_URL: 'postgresql://richer:secret@127.0.0.1:5432/richer',
      RICHER_DATABASE_NAME: 'richer',
      RICHER_DATABASE_USER: 'richer',
      PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access',
    })).toThrow(/TRADA_INTERNAL_TOKEN/)
  })

  it('requires an independent PostgreSQL URL', () => {
    expect(() => loadRuntimeConfig({})).toThrow('RICHER_DATABASE_URL')
    expect(() => loadRuntimeConfig({
      RICHER_DATABASE_URL: 'sqlite:///tmp/richer.sqlite',
      RICHER_DATABASE_NAME: 'richer',
      RICHER_DATABASE_USER: 'richer',
      PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access',
    })).toThrow('PostgreSQL')
  })

  it('rejects another Apps database identity even when it is PostgreSQL', () => {
    expect(() => loadRuntimeConfig({
      RICHER_DATABASE_URL: 'postgresql://stoka:secret@127.0.0.1:5432/stoka',
      RICHER_DATABASE_NAME: 'stoka',
      RICHER_DATABASE_USER: 'stoka',
    })).toThrow('RICHER_DATABASE_NAME')
    expect(() => loadRuntimeConfig({
      RICHER_DATABASE_URL: 'postgresql://stoka:secret@127.0.0.1:5432/stoka',
      RICHER_DATABASE_NAME: 'richer',
      RICHER_DATABASE_USER: 'richer',
      PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access',
    })).toThrow('身份不一致')
  })

  it('rejects weak production database credentials and internal tokens', () => {
    expect(() => loadRuntimeConfig({
      NODE_ENV: 'production',
      RICHER_DATABASE_URL: 'postgresql://richer:weak@127.0.0.1:5432/richer',
      RICHER_DATABASE_NAME: 'richer',
      RICHER_DATABASE_USER: 'richer',
      PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access',
      TRADA_INTERNAL_TOKEN: 'weak',
    })).toThrow()
  })

  it('loads explicit non-placeholder production secrets', () => {
    const config = loadRuntimeConfig({
      NODE_ENV: 'production',
      RICHER_DATABASE_URL: `postgresql://richer:${'D'.repeat(40)}@127.0.0.1:5432/richer`,
      RICHER_DATABASE_NAME: 'richer',
      RICHER_DATABASE_USER: 'richer',
      TRADA_INTERNAL_TOKEN: 'T'.repeat(40),
      PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access',
      RICHER_STORAGE_DIR: '/var/lib/richer/storage',
      RICHER_BACKUP_DIR: '/var/backups/richer',
      RICHER_API_SETTINGS_ENCRYPTION_KEY: 'E'.repeat(40),
    })
    expect(config.port).toBe(8795)
    expect(config.databaseUrl).toContain('/richer')
    expect(config.platformAuthMode).toBe('required')
  })

  it('fails closed without the PassAuth module-access endpoint', () => {
    expect(() => loadRuntimeConfig({ RICHER_DATABASE_URL: 'postgresql://richer:secret@127.0.0.1:5432/richer', RICHER_DATABASE_NAME: 'richer', RICHER_DATABASE_USER: 'richer' })).toThrow('PLATFORM_AUTH_VERIFY_URL')
  })

  it('keeps Qwen optional and validates configured provider settings', () => {
    const base = { NODE_ENV: 'development', RICHER_DATABASE_URL: 'postgresql://richer:secret@127.0.0.1:5432/richer', RICHER_DATABASE_NAME: 'richer', RICHER_DATABASE_USER: 'richer', PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176/internal/passauth/module-access' }
    expect(loadRuntimeConfig(base).qwen).toBeNull()
    expect(loadRuntimeConfig({ ...base, QWEN_API_KEY: 'development-key' }).qwen).toMatchObject({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max', timeoutMs: 45_000 })
    expect(loadRuntimeConfig({ ...base, QWEN_API_KEY: 'development-key', QWEN_MODEL: 'qwen3-vl-flash' }).qwen).toMatchObject({ model: 'qwen3-vl-flash' })
    expect(() => loadRuntimeConfig({ ...base, QWEN_API_KEY: 'development-key', QWEN_TIMEOUT_MS: '999' })).toThrow('QWEN_TIMEOUT_MS')
    expect(() => loadRuntimeConfig({ ...base, NODE_ENV: 'production', RICHER_DATABASE_URL: `postgresql://richer:${'D'.repeat(40)}@127.0.0.1:5432/richer`, TRADA_INTERNAL_TOKEN: 'T'.repeat(40), RICHER_STORAGE_DIR: '/var/lib/richer/storage', RICHER_BACKUP_DIR: '/var/backups/richer', QWEN_API_KEY: 'K'.repeat(40), QWEN_BASE_URL: 'http://dashscope.aliyuncs.com/compatible-mode/v1', RICHER_API_SETTINGS_ENCRYPTION_KEY: 'E'.repeat(40) })).toThrow('官方 OpenAI 兼容 HTTPS')
    expect(() => loadRuntimeConfig({ ...base, NODE_ENV: 'production', RICHER_DATABASE_URL: `postgresql://richer:${'D'.repeat(40)}@127.0.0.1:5432/richer`, TRADA_INTERNAL_TOKEN: 'T'.repeat(40), RICHER_STORAGE_DIR: '/var/lib/richer/storage', RICHER_BACKUP_DIR: '/var/backups/richer' })).toThrow('RICHER_API_SETTINGS_ENCRYPTION_KEY')
  })
})
