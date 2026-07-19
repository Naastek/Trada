import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import { assertStrongProductionSecret, isProductionLikeEnvironment, parsePlatformAuthMode, parsePlatformAuthVerifyUrl, type PlatformAuthMode } from '@trada/shared/moduleAccess'
import { localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

export interface RuntimeConfig {
  host: string
  feishuConfigEncryptionKey: string
  internalPlatformToken: string
  platformAuthMode: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName: string
  port: number
  sqlitePath: string
  storageDir: string
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): RuntimeConfig {
  const port = Number.parseInt(env.PORT ?? String(TRADA_LOCAL_PORTS.expenses), 10)
  const internalPlatformToken = env.TRADA_INTERNAL_TOKEN?.trim()
  const configuredEnvironment = env.NODE_ENV?.trim().toLowerCase()
  const productionLike = isProductionLikeEnvironment(configuredEnvironment || 'development')
  const authModeValue = env.PLATFORM_AUTH_MODE?.trim()
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error(`无效端口: ${env.PORT ?? ''}`)
  if (productionLike) {
    assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalPlatformToken)
    assertStrongProductionSecret('EXPENSES_FEISHU_SECRET_KEY', env.EXPENSES_FEISHU_SECRET_KEY?.trim())
    if (!authModeValue) throw new Error('生产类环境（含 staging/qa）必须显式设置 PLATFORM_AUTH_MODE')
  }
  const platformAuthMode = parsePlatformAuthMode(authModeValue, 'required')
  if (platformAuthMode !== 'required') throw new Error('Expenses 仅支持 PassAuth required 模式')
  const implicitDevUrl = !productionLike && env.PLATFORM_AUTH_MODE === undefined && env.PLATFORM_AUTH_VERIFY_URL === undefined
    ? localHttpOrigin(TRADA_LOCAL_PORTS.passauth)
    : undefined
  const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(env.PLATFORM_AUTH_VERIFY_URL ?? implicitDevUrl, platformAuthMode)
  const configuredStorageDir = env.EXPENSES_STORAGE_DIR?.trim()
  const storageDir = isAbsolute(configuredStorageDir || '') ? configuredStorageDir! : resolve(cwd, configuredStorageDir || 'data/uploads')
  const storageRelativeToCwd = relative(cwd, storageDir)
  const storageOutsideCwd = storageRelativeToCwd === '..' || storageRelativeToCwd.startsWith(`..${sep}`) || isAbsolute(storageRelativeToCwd)
  const storageInsideCwd = !storageOutsideCwd
  if (productionLike && !configuredStorageDir) throw new Error('生产类环境（含 staging/qa）必须显式设置 EXPENSES_STORAGE_DIR')
  if (productionLike && storageInsideCwd) throw new Error('生产类环境（含 staging/qa）的 EXPENSES_STORAGE_DIR 不能位于发布目录内')
  return {
    host: env.HOST?.trim() || '127.0.0.1',
    feishuConfigEncryptionKey: env.EXPENSES_FEISHU_SECRET_KEY?.trim() || 'expenses-feishu-local-development-key',
    internalPlatformToken: internalPlatformToken || 'dev-internal-token',
    platformAuthMode,
    platformAuthVerifyUrl,
    platformSessionCookieName: env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
    port,
    sqlitePath: isAbsolute(env.SQLITE_PATH?.trim() || '') ? env.SQLITE_PATH!.trim() : resolve(cwd, env.SQLITE_PATH?.trim() || 'data/expenses.sqlite'),
    storageDir,
  }
}

export function ensureRuntimeDirectories(config: Pick<RuntimeConfig, 'sqlitePath' | 'storageDir'>) {
  mkdirSync(dirname(config.sqlitePath), { recursive: true })
  mkdirSync(config.storageDir, { recursive: true })
}
