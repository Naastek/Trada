import { mkdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  assertStrongProductionSecret,
  isProductionLikeEnvironment,
  parsePlatformAuthMode,
  parsePlatformAuthVerifyUrl,
  type PlatformAuthMode,
} from '@trada/shared/moduleAccess'
import { localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'
import type { FeishuConnectionConfig } from './feishuIntegration.js'

export interface RuntimeConfig {
  host: string
  internalPlatformToken: string
  libreOfficeBin: string
  pdftoppmBin: string
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  port: number
  protectExistingData: boolean
  seedDemoAssets: boolean
  sqlitePath: string
  storageDir: string
  feishuConnections: FeishuConnectionConfig[]
  feishuConfigEncryptionKey: string
  feishuFallbackAuthUserId?: string
}

function parseFeishuConnections(value: string | undefined): FeishuConnectionConfig[] {
  if (!value?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('SEAL_FEISHU_CONNECTIONS_JSON 不是有效 JSON')
  }
  if (!Array.isArray(parsed)) throw new Error('SEAL_FEISHU_CONNECTIONS_JSON 必须是数组')
  const ids = new Set<string>()
  return parsed.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`飞书连接 ${index + 1} 格式无效`)
    const connection = item as Partial<FeishuConnectionConfig>
    const required = [connection.id, connection.name, connection.appId, connection.appSecret, connection.verificationToken, connection.approvalCode, connection.oauthRedirectUrl]
    if (required.some((field) => typeof field !== 'string' || !field.trim())) throw new Error(`飞书连接 ${index + 1} 缺少必填配置`)
    if (ids.has(connection.id!)) throw new Error(`飞书连接 ID 重复: ${connection.id}`)
    ids.add(connection.id!)
    if (!connection.fields?.company || !connection.fields.stampTypes || !connection.fields.reason || !connection.fields.attachments) {
      throw new Error(`飞书连接 ${connection.id} 缺少审批控件 ID`)
    }
    if (!connection.companyOptions || (!connection.stampOptions && !connection.stampMappings)) throw new Error(`飞书连接 ${connection.id} 缺少公司或印章映射`)
    for (const [optionId, mapping] of Object.entries(connection.companyOptions)) {
      if (!optionId.trim() || !mapping.companyName?.trim() || !mapping.folderId?.trim()) {
        throw new Error(`飞书连接 ${connection.id} 的公司选项映射不完整`)
      }
    }
    for (const [optionId, mapping] of Object.entries(connection.stampOptions ?? {})) {
      if (!optionId.trim() || !mapping.assetId?.trim()) {
        throw new Error(`飞书连接 ${connection.id} 的印章选项映射不完整`)
      }
    }
    for (const [companyOptionId, mappings] of Object.entries(connection.stampMappings ?? {})) {
      if (!connection.companyOptions[companyOptionId]) throw new Error(`飞书连接 ${connection.id} 的印章矩阵引用了未知公司选项`)
      for (const [optionId, mapping] of Object.entries(mappings)) {
        if (!optionId.trim() || !mapping.assetId?.trim()) throw new Error(`飞书连接 ${connection.id} 的公司印章映射不完整`)
      }
    }
    return connection as FeishuConnectionConfig
  })
}

function resolveRuntimePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function parseDemoAssetSeedFlag(value: string | undefined): boolean {
  if (value === undefined) {
    return false
  }

  if (value === 'true') {
    return true
  }

  if (value === 'false') {
    return false
  }

  throw new Error('无效 SEAL_SEED_DEMO_ASSETS：仅允许 true 或 false')
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): RuntimeConfig {
  const port = Number.parseInt(env.PORT ?? String(TRADA_LOCAL_PORTS.seal), 10)
  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()
  const configuredRuntimeEnvironment = env.NODE_ENV?.trim().toLowerCase()
  const runtimeEnvironment = configuredRuntimeEnvironment || 'development'
  const isProductionLike = isProductionLikeEnvironment(runtimeEnvironment)
  const platformAuthModeValue = env.PLATFORM_AUTH_MODE?.trim()
  const seedDemoAssets = parseDemoAssetSeedFlag(env.SEAL_SEED_DEMO_ASSETS)
  const feishuConnections = parseFeishuConnections(env.SEAL_FEISHU_CONNECTIONS_JSON)
  const feishuConfigEncryptionKey = env.SEAL_FEISHU_CONFIG_ENCRYPTION_KEY?.trim() || internalPlatformToken || 'seal-feishu-local-development-key'

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`无效端口: ${env.PORT ?? ''}`)
  }

  if (
    seedDemoAssets &&
    configuredRuntimeEnvironment !== 'development' &&
    configuredRuntimeEnvironment !== 'test'
  ) {
    throw new Error('SEAL_SEED_DEMO_ASSETS 只能在 development 或 test 环境启用')
  }

  if (isProductionLike) {
    assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalPlatformToken)
    assertStrongProductionSecret('SEAL_FEISHU_CONFIG_ENCRYPTION_KEY', feishuConfigEncryptionKey)

    if (!platformAuthModeValue) {
      throw new Error('生产类环境（含 staging/qa）必须显式设置 PLATFORM_AUTH_MODE')
    }

    for (const connection of feishuConnections) {
      assertStrongProductionSecret(`SEAL_FEISHU_CONNECTIONS_JSON.${connection.id}.appSecret`, connection.appSecret)
      assertStrongProductionSecret(`SEAL_FEISHU_CONNECTIONS_JSON.${connection.id}.verificationToken`, connection.verificationToken)
      if (!connection.oauthRedirectUrl.startsWith('https://')) {
        throw new Error(`飞书连接 ${connection.id} 的 oauthRedirectUrl 在生产环境必须使用 HTTPS`)
      }
    }

  }

  const platformAuthMode = parsePlatformAuthMode(platformAuthModeValue, 'required')
  if (platformAuthMode !== 'required') {
    throw new Error('Seal 仅支持 PassAuth required 模式')
  }
  const implicitDevelopmentVerifierUrl =
    !isProductionLike && env.PLATFORM_AUTH_MODE === undefined && env.PLATFORM_AUTH_VERIFY_URL === undefined
      ? localHttpOrigin(TRADA_LOCAL_PORTS.passauth)
      : undefined
  const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(
    env.PLATFORM_AUTH_VERIFY_URL ?? implicitDevelopmentVerifierUrl,
    platformAuthMode,
  )

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    libreOfficeBin: env.LIBREOFFICE_BIN?.trim() || 'soffice',
    pdftoppmBin: env.PDFTOPPM_BIN?.trim() || 'pdftoppm',
    platformAuthMode,
    platformAuthVerifyUrl,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    port,
    protectExistingData: isProductionLike,
    seedDemoAssets,
    sqlitePath: resolveRuntimePath(cwd, env.SQLITE_PATH?.trim() || 'data/seal.sqlite'),
    storageDir: resolveRuntimePath(cwd, env.SEAL_STORAGE_DIR?.trim() || 'data/files'),
    feishuConnections,
    feishuConfigEncryptionKey,
    feishuFallbackAuthUserId: env.SEAL_FEISHU_FALLBACK_AUTH_USER_ID?.trim() || undefined,
  }
}

export function ensureRuntimeDirectories(config: Pick<RuntimeConfig, 'protectExistingData' | 'sqlitePath' | 'storageDir'>) {
  if (config.protectExistingData) {
    let sqliteStat
    try {
      sqliteStat = statSync(config.sqlitePath)
    } catch (error) {
      throw new Error(`Seal SQLite 数据库不存在，拒绝在生产环境创建新空库: ${config.sqlitePath}`, { cause: error })
    }
    if (!sqliteStat.isFile() || sqliteStat.size === 0) {
      throw new Error(`Seal SQLite 数据库不是非空普通文件，拒绝启动: ${config.sqlitePath}`)
    }

    const database = new DatabaseSync(config.sqlitePath, { readOnly: true })
    try {
      const identity = database
        .prepare("select name from sqlite_master where type = 'table' and name = 'seal_cases'")
        .get() as { name?: string } | undefined
      const quickCheck = database.prepare('pragma quick_check').get() as Record<string, unknown> | undefined
      if (identity?.name !== 'seal_cases') {
        throw new Error(`Seal SQLite 数据库缺少 seal_cases 表，拒绝启动: ${config.sqlitePath}`)
      }
      if (String(Object.values(quickCheck ?? {})[0] ?? '') !== 'ok') {
        throw new Error(`Seal SQLite 数据库完整性检查失败，拒绝启动: ${config.sqlitePath}`)
      }
    } finally {
      database.close()
    }
  }

  mkdirSync(dirname(config.sqlitePath), { recursive: true })
  mkdirSync(config.storageDir, { recursive: true })
}
