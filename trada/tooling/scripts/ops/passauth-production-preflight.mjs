import { loadPlatformConfig } from '../../../../backend/apps/platform/dist-server/server/env.js'
import { inspectFeishuIdentityStorage } from './feishu-identity-storage.mjs'

const config = loadPlatformConfig(process.env, process.cwd())

if (!config.secureSessionCookie) {
  throw new Error('PassAuth production preflight failed: PLATFORM_SESSION_COOKIE_SECURE must be true or omitted')
}

if (config.trustProxy === false) {
  throw new Error('PassAuth production preflight failed: PLATFORM_TRUST_PROXY must trust the TLS reverse proxy')
}

const identityStorage = inspectFeishuIdentityStorage({
  enabled: process.env.TRADA_FEISHU_IDENTITY_ENABLED === '1',
  passauthSqlitePath: process.env.PLATFORM_SQLITE_PATH?.trim() || config.sqlitePath,
  sqlitePath: process.env.FEISHU_IDENTITY_SQLITE_PATH?.trim() || undefined,
  expectedUid: process.env.FEISHU_IDENTITY_SQLITE_OWNER_UID?.trim()
    ? Number(process.env.FEISHU_IDENTITY_SQLITE_OWNER_UID)
    : undefined,
})
console.log(`Feishu identity storage: ${identityStorage.state} (${identityStorage.path})`)
