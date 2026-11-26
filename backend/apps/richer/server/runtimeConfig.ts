import { assertStrongProductionSecret, isProductionLikeEnvironment } from '@trada/shared/moduleAccess'
import { parsePlatformAuthMode, parsePlatformAuthVerifyUrl, type PlatformAuthMode } from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import path from 'node:path'

import { DEFAULT_QWEN_MODEL, normalizeQwenBaseUrl, QWEN_BASE_URL, QWEN_CONTRACT_MODELS } from './apiSettings.js'

const definition = getTradaApp('richer')

export type RicherRuntimeConfig = {
  host: string
  port: number
  databaseUrl: string
  internalPlatformToken: string
  folioServiceToken?: string
  folioApiBaseUrl?: string
  folioManagedSourcesPath?: string
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl: string
  platformSessionCookieName: string
  storageDir: string
  folioStorageDir?: string
  backupDir: string
  apiSettingsFile: string
  apiSettingsEncryptionKey: string
  qwen: {
    apiKey: string
    baseUrl: string
    model: string
    timeoutMs: number
  } | null
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RicherRuntimeConfig {
  const port = Number.parseInt(env.PORT ?? String(definition.localPort), 10)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT 必须是有效端口')
  }

  const databaseUrl = env.RICHER_DATABASE_URL?.trim()
  if (!databaseUrl) throw new Error('RICHER_DATABASE_URL 不能为空')
  let parsedDatabaseUrl: URL
  try {
    parsedDatabaseUrl = new URL(databaseUrl)
  } catch {
    throw new Error('RICHER_DATABASE_URL 必须是有效 PostgreSQL URL')
  }
  if (parsedDatabaseUrl.protocol !== 'postgres:' && parsedDatabaseUrl.protocol !== 'postgresql:') {
    throw new Error('RICHER_DATABASE_URL 必须使用 PostgreSQL')
  }
  const expectedDatabaseName = env.RICHER_DATABASE_NAME?.trim()
  const expectedDatabaseUser = env.RICHER_DATABASE_USER?.trim()
  if (!expectedDatabaseName || !expectedDatabaseName.toLowerCase().includes('richer')) {
    throw new Error('RICHER_DATABASE_NAME 必须明确标识 Richer 独立数据库')
  }
  if (!expectedDatabaseUser || !expectedDatabaseUser.toLowerCase().includes('richer')) {
    throw new Error('RICHER_DATABASE_USER 必须明确标识 Richer 独立数据库用户')
  }
  const actualDatabaseName = decodeURIComponent(parsedDatabaseUrl.pathname.replace(/^\//, ''))
  const actualDatabaseUser = decodeURIComponent(parsedDatabaseUrl.username)
  if (actualDatabaseName !== expectedDatabaseName || actualDatabaseUser !== expectedDatabaseUser) {
    throw new Error('Richer 数据库 URL 与声明的独立数据库身份不一致')
  }

  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()
  const folioServiceToken = env.FOLIO_SERVICE_TOKEN?.trim()
  const folioApiBaseUrl = env.FOLIO_API_BASE_URL?.trim()
  const folioManagedSourcesPath = env.FOLIO_MANAGED_SOURCES_PATH?.trim()
  const platformAuthMode = parsePlatformAuthMode(env.PLATFORM_AUTH_MODE, 'required')
  if (platformAuthMode !== 'required') throw new Error('Richer 仅支持 PassAuth required 模式')
  const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(env.PLATFORM_AUTH_VERIFY_URL, platformAuthMode)!
  const storageDir = path.resolve(env.RICHER_STORAGE_DIR?.trim() || './data/richer/uploads')
  const rawFolioStorageDir = env.FOLIO_STORAGE_DIR?.trim()
  const folioStorageDir = rawFolioStorageDir ? path.resolve(rawFolioStorageDir) : undefined
  const backupDir = path.resolve(env.RICHER_BACKUP_DIR?.trim() || './data/richer/backups')
  const apiSettingsFile = path.resolve(env.RICHER_API_SETTINGS_FILE?.trim() || path.join(storageDir, '.api-settings.enc.json'))
  if (storageDir === backupDir || storageDir.startsWith(`${backupDir}${path.sep}`) || backupDir.startsWith(`${storageDir}${path.sep}`)) throw new Error('Richer 上传目录和备份目录必须隔离')
  if (folioStorageDir && (folioStorageDir === storageDir || folioStorageDir === backupDir)) throw new Error('FOLIO_STORAGE_DIR 不能与 Richer 上传目录或备份目录相同')
  const isProductionLike = isProductionLikeEnvironment(env.NODE_ENV)
  const qwenApiKey = env.QWEN_API_KEY?.trim()
  let qwen: RicherRuntimeConfig['qwen'] = null
  if (qwenApiKey) {
    const baseUrl = normalizeQwenBaseUrl(env.QWEN_BASE_URL?.trim() || QWEN_BASE_URL)
    const model = env.QWEN_MODEL?.trim() || DEFAULT_QWEN_MODEL
    if (!QWEN_CONTRACT_MODELS.includes(model)) throw new Error('QWEN_MODEL 无效')
    const timeoutMs = Number.parseInt(env.QWEN_TIMEOUT_MS?.trim() || '45000', 10)
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) throw new Error('QWEN_TIMEOUT_MS 必须在 1000 到 120000 之间')
    if (isProductionLike) assertStrongProductionSecret('QWEN_API_KEY', qwenApiKey)
    qwen = { apiKey: qwenApiKey, baseUrl, model, timeoutMs }
  }
  if (isProductionLike) {
    assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalPlatformToken)
    if (folioServiceToken) assertStrongProductionSecret('FOLIO_SERVICE_TOKEN', folioServiceToken)
    if (folioServiceToken && !folioManagedSourcesPath) throw new Error('FOLIO_MANAGED_SOURCES_PATH 在启用 Folio 投影时必须配置')
    if (folioManagedSourcesPath && !path.isAbsolute(folioManagedSourcesPath)) throw new Error('FOLIO_MANAGED_SOURCES_PATH 在生产环境必须是绝对路径')
    assertStrongProductionSecret('RICHER_DATABASE_URL password', decodeURIComponent(parsedDatabaseUrl.password))
    if (!env.RICHER_STORAGE_DIR?.trim() || !path.isAbsolute(env.RICHER_STORAGE_DIR.trim())) throw new Error('RICHER_STORAGE_DIR 在生产环境必须是显式绝对路径')
    if (rawFolioStorageDir && !path.isAbsolute(rawFolioStorageDir)) throw new Error('FOLIO_STORAGE_DIR 在生产环境必须是绝对路径')
    if (!env.RICHER_BACKUP_DIR?.trim() || !path.isAbsolute(env.RICHER_BACKUP_DIR.trim())) throw new Error('RICHER_BACKUP_DIR 在生产环境必须是显式绝对路径')
  }
  const explicitApiSettingsEncryptionKey = env.RICHER_API_SETTINGS_ENCRYPTION_KEY?.trim()
  if (isProductionLike && !explicitApiSettingsEncryptionKey) throw new Error('RICHER_API_SETTINGS_ENCRYPTION_KEY 在生产环境必须显式配置')
  const apiSettingsEncryptionKey = explicitApiSettingsEncryptionKey || internalPlatformToken || 'dev-internal-token'
  if (isProductionLike) assertStrongProductionSecret('RICHER_API_SETTINGS_ENCRYPTION_KEY', apiSettingsEncryptionKey)

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    databaseUrl,
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    folioServiceToken,
    folioApiBaseUrl,
    folioManagedSourcesPath,
    platformAuthMode,
    platformAuthVerifyUrl,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    storageDir,
    ...(folioStorageDir ? { folioStorageDir } : {}),
    backupDir,
    apiSettingsFile,
    apiSettingsEncryptionKey,
    qwen,
  }
}

export function ensureRuntimeDirectories(config: Pick<RicherRuntimeConfig, 'storageDir' | 'backupDir'>) {
  for (const directory of [config.storageDir, config.backupDir]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const identity = lstatSync(directory)
    if (!identity.isDirectory() || identity.isSymbolicLink()) throw new Error(`Richer 运行目录必须是真实目录: ${directory}`)
    chmodSync(directory, 0o700)
  }
}
