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

export interface RuntimeConfig {
  host: string
  internalPlatformToken: string
  libreOfficeBin: string
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  port: number
  protectExistingData: boolean
  seedDemoAssets: boolean
  sqlitePath: string
  storageDir: string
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

    if (!platformAuthModeValue) {
      throw new Error('生产类环境（含 staging/qa）必须显式设置 PLATFORM_AUTH_MODE')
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
    platformAuthMode,
    platformAuthVerifyUrl,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    port,
    protectExistingData: isProductionLike,
    seedDemoAssets,
    sqlitePath: resolveRuntimePath(cwd, env.SQLITE_PATH?.trim() || 'data/seal.sqlite'),
    storageDir: resolveRuntimePath(cwd, env.SEAL_STORAGE_DIR?.trim() || 'data/files'),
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
