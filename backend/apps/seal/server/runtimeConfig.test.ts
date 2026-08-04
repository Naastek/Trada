import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vitest'

import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'

describe('loadRuntimeConfig', () => {
  const strongInternalToken = 'seal-internal-token-32-bytes-minimum'
  const platformAuthVerifyUrl = 'http://127.0.0.1:5176'

  it('binds to localhost by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/seal').host).toBe('127.0.0.1')
  })

  it('disables demo asset seeding by default', () => {
    expect(loadRuntimeConfig({}, '/tmp/seal').seedDemoAssets).toBe(false)
  })

  it('normalizes the optional Feishu fallback administrator identity', () => {
    expect(loadRuntimeConfig({}, '/tmp/seal').feishuFallbackAuthUserId).toBeUndefined()
    expect(loadRuntimeConfig({
      SEAL_FEISHU_FALLBACK_AUTH_USER_ID: '  auth-seal-admin  ',
    }, '/tmp/seal').feishuFallbackAuthUserId).toBe('auth-seal-admin')
  })

  it('parses multiple Feishu tenant connections and rejects incomplete mappings', () => {
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'test-app-secret',
      verificationToken: 'test-verification-token', approvalCode: 'approval-1',
      oauthRedirectUrl: 'http://127.0.0.1:8792/api/integrations/feishu/tenant-a/oauth/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: 'folder-a' } },
      stampOptions: { contract: { assetId: 'asset-a' } },
    }
    expect(loadRuntimeConfig({ SEAL_FEISHU_CONNECTIONS_JSON: JSON.stringify([connection, { ...connection, id: 'tenant-b', name: '租户 B' }]) }, '/tmp/seal').feishuConnections).toHaveLength(2)
    expect(() => loadRuntimeConfig({ SEAL_FEISHU_CONNECTIONS_JSON: JSON.stringify([{ ...connection, fields: {} }]) }, '/tmp/seal')).toThrow(/审批控件 ID/)
  })

  it('refuses to create a new empty SQLite database in production-like environments', () => {
    const runtimeDir = mkdtempSync(join(os.tmpdir(), 'seal-runtime-guard-'))
    const sqlitePath = join(runtimeDir, 'data', 'seal.sqlite')
    const storageDir = join(runtimeDir, 'files')

    expect(() => ensureRuntimeDirectories({
      protectExistingData: true,
      sqlitePath,
      storageDir,
    })).toThrow(/Seal SQLite.*不存在/)

    mkdirSync(join(runtimeDir, 'data'))
    writeFileSync(sqlitePath, '')
    expect(() => ensureRuntimeDirectories({
      protectExistingData: true,
      sqlitePath,
      storageDir,
    })).toThrow(/Seal SQLite.*非空普通文件/)

    const database = new DatabaseSync(sqlitePath)
    database.exec('create table seal_cases (id text primary key)')
    database.close()
    expect(() => ensureRuntimeDirectories({
      protectExistingData: true,
      sqlitePath,
      storageDir,
    })).not.toThrow()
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

  it.each(['production', 'staging', 'qa'])(
    'requires a strong Feishu configuration encryption key in %s when explicitly configured',
    (nodeEnv) => {
      expect(() => loadRuntimeConfig({
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
        SEAL_FEISHU_CONFIG_ENCRYPTION_KEY: 'weak',
      }, '/tmp/seal')).toThrow(/SEAL_FEISHU_CONFIG_ENCRYPTION_KEY/)

      expect(loadRuntimeConfig({
        NODE_ENV: nodeEnv,
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: platformAuthVerifyUrl,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
        SEAL_FEISHU_CONFIG_ENCRYPTION_KEY: 'seal-feishu-encryption-key-32-bytes',
      }, '/tmp/seal').feishuConfigEncryptionKey).toBe('seal-feishu-encryption-key-32-bytes')
    },
  )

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
