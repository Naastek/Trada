import { randomBytes } from 'node:crypto'
import express from 'express'

import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { parseModuleKey, permissionDebugCookieName, type ModuleKey } from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS, tradaAuthRecoveryPath, withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import {
  PLATFORM_SESSION_IDLE_TIMEOUT_MS,
  toPublicAccount,
  type PlatformAccountStatus,
  type PlatformRepository,
} from './db/repository.js'
import {
  ModuleAdminHttpError,
  type ModuleAdminClient,
  type ModuleConnectionDiagnosticsProvider,
  type FormDeskRole,
  type StokaLocalStatus,
  type StokaRole,
} from './moduleAdminClient.js'
import { hashPasswordAsync } from './auth/password.js'
import { createLoginRateLimiter, type LoginRateLimiter } from './auth/loginRateLimiter.js'

type AccountType = 'standard' | 'platform_admin'
type TrustProxyConfig = boolean | number | string | string[]

interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
}

export interface CreateAppOptions {
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  moduleAdminClient?: ModuleAdminClient | null
  moduleConnectionDiagnostics?: ModuleConnectionDiagnosticsProvider
  loginRateLimiter?: LoginRateLimiter
  loginIpRateLimiter?: LoginRateLimiter
  trustProxy?: TrustProxyConfig
  allowedMutationOrigins?: string[]
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

type ModulePermissionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; message: string; category: string } }

type ModuleAccessLocalStatus = 'active' | 'inactive' | null

interface ModuleAccessStatus {
  moduleKey: ModuleKey
  grantEnabled: boolean
  profileLinked: boolean
  localStatus: ModuleAccessLocalStatus
  canOpen: boolean
  blockingReason: string | null
}

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function normalizeOrigin(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

function requestSelfOrigin(request: express.Request): string | null {
  const host = request.get('host')

  if (!host) {
    return null
  }

  return `${request.protocol}://${host}`
}

function isAllowedMutationOrigin(request: express.Request, configuredOrigins: readonly string[]): boolean {
  const selfOrigin = requestSelfOrigin(request)
  const allowedOrigins = new Set(configuredOrigins)

  if (selfOrigin) {
    allowedOrigins.add(selfOrigin)
  }

  const origin = request.get('origin')

  if (origin) {
    const normalizedOrigin = normalizeOrigin(origin)
    return normalizedOrigin !== null && allowedOrigins.has(normalizedOrigin)
  }

  const referer = request.get('referer')

  if (referer) {
    const normalizedReferer = normalizeOrigin(referer)
    return normalizedReferer !== null && allowedOrigins.has(normalizedReferer)
  }

  return true
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {}
  }

  const cookies: Record<string, string> = {}

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()

    if (!trimmed) {
      continue
    }

    const [name, ...valueParts] = trimmed.split('=')

    if (!name) {
      continue
    }

    try {
      cookies[name] = decodeURIComponent(valueParts.join('='))
    } catch {
      continue
    }
  }

  return cookies
}

function requireAccount(request: AuthenticatedRequest) {
  if (!request.currentAccount) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  return request.currentAccount
}

function requirePlatformAdmin(request: AuthenticatedRequest) {
  const account = requireAccount(request)

  if (!account.isPlatformAdmin) {
    throw new HttpError(403, '仅 PassAuth 管理员可管理模块授权')
  }

  if (account.mustChangePassword) {
    throw new HttpError(403, '请先修改临时密码')
  }

  return account
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]

  return typeof value === 'string' ? value : ''
}

function booleanField(payload: Record<string, unknown>, key: string): boolean {
  const value = payload[key]

  if (typeof value === 'boolean') {
    return value
  }

  throw new HttpError(400, '模块授权状态必须是布尔值')
}

function hasOwnField(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key)
}

function displayNameField(payload: Record<string, unknown>, key: string, fallback = ''): string {
  if (!hasOwnField(payload, key)) {
    return fallback
  }

  const value = payload[key]

  if (typeof value !== 'string') {
    throw new HttpError(400, '显示名必须是文本')
  }

  const displayName = value.trim()

  if (displayName.length > 60) {
    throw new HttpError(400, '显示名最多 60 个字符')
  }

  return displayName
}

function roleLabelField(payload: Record<string, unknown>, key: string): string | undefined {
  if (!hasOwnField(payload, key)) {
    return undefined
  }

  const value = payload[key]

  if (value == null) {
    return ''
  }

  if (typeof value !== 'string') {
    throw new HttpError(400, '模块角色文字必须是文本')
  }

  const roleLabel = value.trim()

  if (roleLabel.length > 40) {
    throw new HttpError(400, '模块角色文字最多 40 个字符')
  }

  return roleLabel
}

function accountTypeField(payload: Record<string, unknown>, key: string): AccountType | null {
  if (!hasOwnField(payload, key)) {
    return null
  }

  const value = payload[key]

  if (value === 'standard' || value === 'platform_admin') {
    return value
  }

  throw new HttpError(400, '账户类型必须是普通账号或平台管理员')
}

function accountTypeToIsPlatformAdmin(accountType: AccountType): boolean {
  return accountType === 'platform_admin'
}

function accountTypeFromPayload(payload: Record<string, unknown>): AccountType {
  const accountType = accountTypeField(payload, 'accountType')

  if (accountType) {
    return accountType
  }

  const isPlatformAdminValue = payload.isPlatformAdmin

  if (isPlatformAdminValue != null && typeof isPlatformAdminValue !== 'boolean') {
    throw new HttpError(400, '平台管理员标记必须是布尔值')
  }

  return isPlatformAdminValue === true ? 'platform_admin' : 'standard'
}

function accountStatusField(payload: Record<string, unknown>, key: string): PlatformAccountStatus {
  const value = payload[key]

  if (value === 'active' || value === 'disabled') {
    return value
  }

  throw new HttpError(400, '账号状态无效')
}

function stokaRoleField(payload: Record<string, unknown>, key: string): StokaRole {
  const value = payload[key]

  if (
    value === 'admin' ||
    value === 'planner' ||
    value === 'sales_assistant' ||
    value === 'key_account' ||
    value === 'upstream_china' ||
    value === 'upstream_singapore' ||
    value === 'dashboard_viewer'
  ) {
    return value
  }

  throw new HttpError(400, 'Stoka 角色无效')
}

function defaultStokaRoleForUsername(username: string): StokaRole {
  const normalized = username.trim().toLowerCase()
  const roleByUsername: Record<string, StokaRole> = {
    junyu: 'admin',
    aastar: 'upstream_china',
    kpnsg: 'upstream_singapore',
    jessie: 'sales_assistant',
    lizizhao: 'sales_assistant',
    liangpan: 'planner',
    johnson: 'key_account',
    wenjing: 'key_account',
  }

  return roleByUsername[normalized] ?? 'dashboard_viewer'
}

function stokaStatusField(payload: Record<string, unknown>, key: string): StokaLocalStatus | undefined {
  const value = payload[key]

  if (value == null || value === '') {
    return undefined
  }

  if (value === 'active' || value === 'inactive') {
    return value
  }

  throw new HttpError(400, 'Stoka 本地状态无效')
}

function formDeskRoleField(payload: Record<string, unknown>, key: string): FormDeskRole {
  const value = payload[key]

  if (value === 'admin' || value === 'user' || value === 'guest') {
    return value
  }

  throw new HttpError(400, 'FormDesk 角色无效')
}

function appRoleField(payload: Record<string, unknown>, key: string, appLabel: string): string {
  const value = payload[key]

  if (typeof value !== 'string') {
    throw new HttpError(400, `${appLabel} 角色必须是文本`)
  }

  const role = value.trim()

  if (!role || role.length > 60) {
    throw new HttpError(400, `${appLabel} 角色无效`)
  }

  return role
}

function stringArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '客户权限必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, '客户权限必须是字符串数组')
    }

    return item.trim()
  })
}

function permissionKeyArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '页面权限键必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, '页面权限键必须是字符串数组')
    }

    return item.trim()
  })
}

function moduleKeyFromParam(value: string): ModuleKey {
  const moduleKey = parseModuleKey(value)

  if (!moduleKey) {
    throw new HttpError(404, '模块不存在')
  }

  return moduleKey
}

function statusFromError(error: unknown): number | null {
  if (!isPlainObject(error)) {
    return null
  }

  const status = error.status ?? error.statusCode

  return typeof status === 'number' && status >= 400 && status < 500 ? status : null
}

function moduleErrorCategory(error: unknown) {
  const status = error instanceof ModuleAdminHttpError ? error.status : statusFromError(error)

  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 503) return 'unconfigured'
  if (status) return 'module_error'
  return 'connection'
}

function moduleErrorStatus(error: unknown) {
  return error instanceof ModuleAdminHttpError ? error.status : statusFromError(error) ?? 502
}

function moduleErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : '模块权限接口请求失败'
}

function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

function generateTemporaryPassword() {
  return randomBytes(16).toString('base64url')
}

async function modulePermissionResult<T>(request: () => Promise<T>): Promise<ModulePermissionResult<T>> {
  try {
    return { ok: true, data: await request() }
  } catch (error) {
    return {
      ok: false,
      error: {
        status: moduleErrorStatus(error),
        message: moduleErrorMessage(error),
        category: moduleErrorCategory(error),
      },
    }
  }
}

function moduleLabel(moduleKey: ModuleKey) {
  if (moduleKey === 'formdesk') return 'FormDesk'
  if (moduleKey === 'stoka') return 'Stoka'
  return 'Seal'
}

function permissionDebugCookiePath(moduleKey: ModuleKey) {
  return withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS[moduleKey])
}

function moduleLaunchUrl(moduleKey: ModuleKey, username: string) {
  return `${permissionDebugCookiePath(moduleKey)}/?passauthDebug=${encodeURIComponent(username)}`
}

function permissionDebugAccount(account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) {
  return {
    accountId: account.id,
    username: account.username,
    displayName: account.displayName.trim() || account.username,
  }
}

function moduleProfileProvisionInput(
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  return {
    username: account.username,
    displayName: account.displayName.trim() || account.username,
    actorAuthUserId: actor.id,
    actorUsername: actor.username,
    actorDisplayName: actor.displayName.trim() || actor.username,
  }
}

function modulePermissionContext(account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) {
  return {
    targetIsPlatformAdmin: account.isPlatformAdmin,
  }
}

function moduleMutationActorInput(
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  return {
    actorAuthUserId: actor.id,
    actorUsername: actor.username,
    actorDisplayName: actor.displayName.trim() || actor.username,
    targetIsPlatformAdmin: account.isPlatformAdmin,
  }
}

async function ensureFormDeskProfile(
  moduleAdminClient: ModuleAdminClient,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient.provisionFormDeskProfile) {
    throw new ModuleAdminHttpError(503, 'FormDesk profile 初始化接口未配置')
  }

  return moduleAdminClient.provisionFormDeskProfile(account.id, moduleProfileProvisionInput(account, actor))
}

async function ensureStokaProfile(
  moduleAdminClient: ModuleAdminClient,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient.provisionStokaProfile) {
    throw new ModuleAdminHttpError(503, 'Stoka profile 初始化接口未配置')
  }

  return moduleAdminClient.provisionStokaProfile(account.id, {
    ...moduleProfileProvisionInput(account, actor),
    defaultRole: defaultStokaRoleForUsername(account.username),
  })
}

async function ensureSealProfile(
  moduleAdminClient: ModuleAdminClient,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient.provisionSealProfile) {
    throw new ModuleAdminHttpError(503, 'Seal profile 初始化接口未配置')
  }

  return moduleAdminClient.provisionSealProfile(account.id, moduleProfileProvisionInput(account, actor))
}

async function ensureModuleProfile(
  moduleKey: ModuleKey,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient) {
    throw new ModuleAdminHttpError(503, `${moduleLabel(moduleKey)} 模块权限管理未配置`)
  }

  if (moduleKey === 'formdesk') {
    await ensureFormDeskProfile(moduleAdminClient, account, actor)
    return
  }

  if (moduleKey === 'seal') {
    await ensureSealProfile(moduleAdminClient, account, actor)
    return
  }

  await ensureStokaProfile(moduleAdminClient, account, actor)
}

async function ensureEnabledModuleProfiles(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  await Promise.all(
    repository
      .listModuleGrants(account.id)
      .filter((grant) => grant.enabled)
      .map((grant) => ensureModuleProfile(grant.moduleKey, moduleAdminClient, account, actor)),
  )
}

function moduleAccessStatus({
  accountStatus,
  moduleKey,
  grantEnabled,
  profileLinked,
  localStatus,
  moduleErrorMessage,
}: {
  accountStatus: PlatformAccountStatus
  moduleKey: ModuleKey
  grantEnabled: boolean
  profileLinked: boolean
  localStatus: ModuleAccessLocalStatus
  moduleErrorMessage?: string
}): ModuleAccessStatus {
  const label = moduleLabel(moduleKey)
  const blockingReason =
    accountStatus === 'disabled'
      ? '共享账号已停用'
      : !grantEnabled
        ? `${label} 共享访问开关未打开`
        : moduleErrorMessage
          ? moduleErrorMessage
          : !profileLinked
            ? `${label} 模块资料未初始化`
            : localStatus === 'inactive'
              ? `${label} 本地状态停用，模块仍不可进入`
              : null

  return {
    moduleKey,
    grantEnabled,
    profileLinked,
    localStatus,
    canOpen: blockingReason === null,
    blockingReason,
  }
}

async function formDeskAccessStatus(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const grantEnabled = repository.getModuleGrant(account.id, 'formdesk').enabled

  if (!moduleAdminClient) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'formdesk',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: 'FormDesk 模块权限管理未配置',
    })
  }

  if (grantEnabled && moduleAdminClient.provisionFormDeskProfile) {
    const provisionResult = await modulePermissionResult(() => ensureFormDeskProfile(moduleAdminClient, account, actor))

    if (!provisionResult.ok) {
      return moduleAccessStatus({
        accountStatus: account.status,
        moduleKey: 'formdesk',
        grantEnabled,
        profileLinked: false,
        localStatus: null,
        moduleErrorMessage: provisionResult.error.message,
      })
    }
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getFormDeskProfile
      ? moduleAdminClient.getFormDeskProfile(account.id)
      : moduleAdminClient.getFormDeskPermissions(account.id).then((permissions) => permissions.profile),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'formdesk',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const profileLinked = Boolean(result.data)

  return moduleAccessStatus({
    accountStatus: account.status,
    moduleKey: 'formdesk',
    grantEnabled,
    profileLinked,
    localStatus: profileLinked ? 'active' : null,
  })
}

async function stokaAccessStatus(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const grantEnabled = repository.getModuleGrant(account.id, 'stoka').enabled

  if (!moduleAdminClient) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'stoka',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: 'Stoka 模块权限管理未配置',
    })
  }

  if (grantEnabled && moduleAdminClient.provisionStokaProfile) {
    const provisionResult = await modulePermissionResult(() => ensureStokaProfile(moduleAdminClient, account, actor))

    if (!provisionResult.ok) {
      return moduleAccessStatus({
        accountStatus: account.status,
        moduleKey: 'stoka',
        grantEnabled,
        profileLinked: false,
        localStatus: null,
        moduleErrorMessage: provisionResult.error.message,
      })
    }
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getStokaProfile
      ? moduleAdminClient.getStokaProfile(account.id)
      : moduleAdminClient.getStokaPermissions(account.id).then((permissions) => permissions.profile),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'stoka',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const status = result.data?.status === 'inactive' ? 'inactive' : result.data ? 'active' : null

  return moduleAccessStatus({
    accountStatus: account.status,
    moduleKey: 'stoka',
    grantEnabled,
    profileLinked: Boolean(result.data),
    localStatus: status,
  })
}

async function sealAccessStatus(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const grantEnabled = repository.getModuleGrant(account.id, 'seal').enabled

  if (!moduleAdminClient) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'seal',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: 'Seal 模块权限管理未配置',
    })
  }

  if (grantEnabled && moduleAdminClient.provisionSealProfile) {
    const provisionResult = await modulePermissionResult(() => ensureSealProfile(moduleAdminClient, account, actor))

    if (!provisionResult.ok) {
      return moduleAccessStatus({
        accountStatus: account.status,
        moduleKey: 'seal',
        grantEnabled,
        profileLinked: false,
        localStatus: null,
        moduleErrorMessage: provisionResult.error.message,
      })
    }
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getSealProfile
      ? moduleAdminClient.getSealProfile(account.id)
      : moduleAdminClient.getSealPermissions
        ? moduleAdminClient.getSealPermissions(account.id).then((permissions) => permissions.profile)
        : Promise.reject(new ModuleAdminHttpError(503, 'Seal profile 查询接口未配置')),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'seal',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const status = result.data?.status === 'inactive' ? 'inactive' : result.data ? 'active' : null

  return moduleAccessStatus({
    accountStatus: account.status,
    moduleKey: 'seal',
    grantEnabled,
    profileLinked: Boolean(result.data),
    localStatus: status,
  })
}

function moduleAccessStatusForModule(
  moduleKey: ModuleKey,
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (moduleKey === 'formdesk') {
    return formDeskAccessStatus(repository, moduleAdminClient, account, actor)
  }

  if (moduleKey === 'seal') {
    return sealAccessStatus(repository, moduleAdminClient, account, actor)
  }

  return stokaAccessStatus(repository, moduleAdminClient, account, actor)
}

async function accountDisplayName(moduleAdminClient: ModuleAdminClient | null, account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) {
  const platformDisplayName = account.displayName.trim()

  if (platformDisplayName && platformDisplayName !== account.username) {
    return platformDisplayName
  }

  if (!moduleAdminClient?.getAccountDisplayName) {
    return platformDisplayName || account.username
  }

  try {
    return (await moduleAdminClient.getAccountDisplayName(account.id))?.trim() || platformDisplayName || account.username
  } catch {
    return platformDisplayName || account.username
  }
}

async function toCurrentAccount(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: ReturnType<PlatformRepository['getAccountById']>,
) {
  if (!account) {
    return null
  }

  return {
    ...toPublicAccount(account),
    displayName: await accountDisplayName(moduleAdminClient, account),
    grants: repository.listModuleGrants(account.id),
  }
}

export function createApp(repository: PlatformRepository, options: CreateAppOptions = {}) {
  const app = express()
  const sessionCookieName = options.sessionCookieName ?? 'passauth_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false
  const moduleAdminClient = options.moduleAdminClient ?? null
  const loginRateLimiter = options.loginRateLimiter ?? createLoginRateLimiter()
  const loginIpRateLimiter = options.loginIpRateLimiter ?? createLoginRateLimiter()
  const allowedMutationOrigins = (options.allowedMutationOrigins ?? []).map((origin) => {
    const normalizedOrigin = normalizeOrigin(origin)

    if (!normalizedOrigin) {
      throw new Error(`Invalid allowed mutation origin: ${origin}`)
    }

    return normalizedOrigin
  })
  const moduleConnectionDiagnostics =
    options.moduleConnectionDiagnostics ??
    (async () => [
      {
        moduleKey: 'formdesk' as const,
        label: 'FormDesk',
        configured: false,
        baseUrl: null,
        status: 'unconfigured' as const,
        errorCategory: 'unconfigured' as const,
        message: 'FormDesk 模块权限管理未配置',
        checkedAt: new Date().toISOString(),
      },
      {
        moduleKey: 'stoka' as const,
        label: 'Stoka',
        configured: false,
        baseUrl: null,
        status: 'unconfigured' as const,
        errorCategory: 'unconfigured' as const,
        message: 'Stoka 模块权限管理未配置',
        checkedAt: new Date().toISOString(),
      },
      {
        moduleKey: 'seal' as const,
        label: 'Seal',
        configured: false,
        baseUrl: null,
        status: 'unconfigured' as const,
        errorCategory: 'unconfigured' as const,
        message: 'Seal 模块权限管理未配置',
        checkedAt: new Date().toISOString(),
      },
    ])

  app.set('trust proxy', options.trustProxy ?? false)

  function setSessionCookie(response: express.Response, token: string) {
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: PLATFORM_SESSION_IDLE_TIMEOUT_MS,
    })
  }

  app.use(express.json({ limit: '1mb' }))

  app.use((request, response, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''
    const currentAccount = repository.getAccountBySessionToken(token)

    authRequest.sessionToken = token
    authRequest.currentAccount = currentAccount
    if (currentAccount) {
      repository.refreshSessionToken(token)
      setSessionCookie(response, token)
    }
    next()
  })

  app.use((request, _response, next) => {
    if (SAFE_HTTP_METHODS.has(request.method)) {
      next()
      return
    }

    if (!(request as AuthenticatedRequest).currentAccount) {
      next()
      return
    }

    if (!isAllowedMutationOrigin(request, allowedMutationOrigins)) {
      next(new HttpError(403, '请求来源无效'))
      return
    }

    next()
  })

  app.post('/api/auth/login', async (request, response) => {
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username')
    const password = stringField(payload, 'password')
    const clientIp = request.ip ?? request.socket.remoteAddress ?? ''
    const rateLimitKey = `${clientIp}\n${username.trim().toLowerCase()}`
    const ipRateLimitKey = clientIp

    const verdict = loginRateLimiter.check(rateLimitKey)
    const ipVerdict = loginIpRateLimiter.check(ipRateLimitKey)

    const blockedVerdict = !ipVerdict.allowed ? ipVerdict : !verdict.allowed ? verdict : null

    if (blockedVerdict) {
      response.setHeader('Retry-After', String(blockedVerdict.retryAfterSeconds))
      throw new HttpError(429, '登录尝试过于频繁，请稍后再试')
    }

    const account = await repository.authenticateAccount(username, password)

    if (!account) {
      loginRateLimiter.recordFailure(rateLimitKey)
      loginIpRateLimiter.recordFailure(ipRateLimitKey)
      const knownAccount = repository.getAccountByUsername(username)
      if (knownAccount) {
        repository.recordAuditLog({
          actorAccountId: knownAccount.id,
          targetAccountId: knownAccount.id,
          action: 'login_failed',
          detail: {
            username: knownAccount.username,
            userAgent: request.get('user-agent') ?? '',
          },
        })
      }
      throw new HttpError(401, '用户名或密码错误')
    }

    loginRateLimiter.reset(rateLimitKey)
    const token = repository.createSession(account.id)
    repository.recordAuditLog({
      actorAccountId: account.id,
      action: 'login_success',
      detail: {
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        userAgent: request.get('user-agent') ?? '',
      },
    })
    setSessionCookie(response, token)
    response.json({ account: await toCurrentAccount(repository, moduleAdminClient, account) })
  })

  app.post('/api/auth/logout', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    repository.revokeSessionToken(authRequest.sessionToken ?? '')
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/auth/me', async (request, response) => {
    const account = (request as AuthenticatedRequest).currentAccount
    response.json({ account: await toCurrentAccount(repository, moduleAdminClient, account ?? null) })
  })

  app.post('/api/auth/password', async (request, response) => {
    const account = requireAccount(request as AuthenticatedRequest)
    const payload = request.body

    if (!isPlainObject(payload)) {
      throw new HttpError(400, '请求内容无效')
    }

    const currentPassword = stringField(payload, 'currentPassword')
    const newPassword = stringField(payload, 'newPassword').trim()

    if ((await repository.authenticateAccount(account.username, currentPassword))?.id !== account.id) {
      throw new HttpError(400, '当前密码错误')
    }

    if (newPassword.length < 8) {
      throw new HttpError(400, '新密码至少需要 8 个字符')
    }

    await repository.setAccountPassword(account.id, newPassword, { mustChangePassword: false })
    repository.recordAuditLog({
      actorAccountId: account.id,
      targetAccountId: account.id,
      action: 'change_own_shared_password',
      detail: {
        username: account.username,
        mustChangePassword: false,
      },
    })
    repository.revokeSessionsForAccount(account.id)
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/passauth/accounts', async (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)
    const accounts = await Promise.all(
      repository
        .listAccounts()
        .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
        .map(async (account) => ({
          ...toPublicAccount(account),
          displayName: await accountDisplayName(moduleAdminClient, account),
          grants: repository.listModuleGrants(account.id),
        })),
    )

    response.json({
      accounts,
    })
  })

  app.get('/api/passauth/login-records', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)
    response.json({ records: repository.listLoginRecords() })
  })

  app.get('/api/passauth/system/connections', async (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    response.json({ connections: await moduleConnectionDiagnostics() })
  })

  app.post('/api/passauth/accounts', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username').trim()
    const displayName = displayNameField(payload, 'displayName')
    const password = stringField(payload, 'password')
    const accountType = accountTypeFromPayload(payload)
    const isPlatformAdmin = accountTypeToIsPlatformAdmin(accountType)

    if (username.length < 2) {
      throw new HttpError(400, '用户名至少需要 2 个字符')
    }

    if (password.length < 8) {
      throw new HttpError(400, '初始密码至少需要 8 个字符')
    }

    if (repository.getAccountByUsername(username)) {
      throw new HttpError(409, '账号用户名已存在')
    }

    const account = repository.createAccount({
      username,
      displayName,
      passwordHash: await hashPasswordAsync(password),
      status: 'active',
      isPlatformAdmin,
    })
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'create_shared_account',
      detail: {
        username: account.username,
        displayName: account.displayName,
        isPlatformAdmin: account.isPlatformAdmin,
      },
    })

    response.status(201).json({
      account: {
        ...toPublicAccount(account),
        displayName: await accountDisplayName(moduleAdminClient, account),
        grants: repository.listModuleGrants(account.id),
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/profile', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '账号不存在')
    }

    const accountType = accountTypeField(payload, 'accountType')
    const displayName = displayNameField(payload, 'displayName', account.displayName)
    const isPlatformAdmin = accountType ? accountTypeToIsPlatformAdmin(accountType) : account.isPlatformAdmin
    const accountTypeChanged = isPlatformAdmin !== account.isPlatformAdmin

    if (!hasOwnField(payload, 'displayName') && !accountType) {
      throw new HttpError(400, '没有可更新的账号资料')
    }

    if (accountTypeChanged && stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    if (accountTypeChanged && account.id === actor.id && !isPlatformAdmin) {
      throw new HttpError(400, '当前管理员不能取消自己的平台管理员权限')
    }

    if (
      accountTypeChanged &&
      account.status === 'active' &&
      account.isPlatformAdmin &&
      !isPlatformAdmin &&
      repository.countActivePlatformAdmins() <= 1
    ) {
      throw new HttpError(400, '不能取消最后一个启用的 PassAuth 管理员')
    }

    const updatedAccount = repository.setAccountProfile(account.id, {
      displayName,
      isPlatformAdmin,
    })
    await ensureEnabledModuleProfiles(repository, moduleAdminClient, updatedAccount, actor)
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'update_shared_account_profile',
      detail: {
        username: account.username,
        displayName: updatedAccount.displayName,
        isPlatformAdmin: updatedAccount.isPlatformAdmin,
      },
    })

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.put('/api/passauth/accounts/:id/platform-role-label', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const platformRoleLabel = roleLabelField(payload, 'roleLabel') ?? ''
    const updatedAccount = repository.setPlatformRoleLabel(account.id, platformRoleLabel)

    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'update_platform_role_label',
      detail: {
        username: account.username,
        platformRoleLabel: updatedAccount.platformRoleLabel,
      },
    })

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/status', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const status = accountStatusField(payload, 'status')

    if (status === 'disabled' && account.id === actor.id) {
      throw new HttpError(400, '当前管理员不能禁用自己的共享账号')
    }

    if (status === 'disabled' && account.isPlatformAdmin && repository.countActivePlatformAdmins() <= 1) {
      throw new HttpError(400, '不能禁用最后一个启用的 PassAuth 管理员')
    }

    const updatedAccount = repository.setAccountStatus(account.id, status)
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'update_shared_account_status',
      detail: {
        username: account.username,
        status: updatedAccount.status,
      },
    })
    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
      },
    })
  })

  app.post('/api/passauth/accounts/:id/password-reset', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)
    const newPassword = stringField(payload, 'newPassword').trim()

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (account.id === actor.id) {
      throw new HttpError(400, '当前管理员不能重置自己的共享密码')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    if (newPassword.length < 8) {
      throw new HttpError(400, '临时密码至少需要 8 个字符')
    }

    await repository.setAccountPassword(account.id, newPassword, { mustChangePassword: true })
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'reset_shared_account_password',
      detail: {
        username: account.username,
        mustChangePassword: true,
      },
    })
    repository.revokeSessionsForAccount(account.id)
    response.json({ ok: true })
  })

  app.post('/api/passauth/accounts/:id/temporary-password', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (account.id === actor.id) {
      throw new HttpError(400, '当前管理员不能重置自己的共享密码')
    }

    const temporaryPassword = generateTemporaryPassword()
    const updatedAccount = await repository.setAccountPassword(account.id, temporaryPassword, { mustChangePassword: true })
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'generate_shared_account_temporary_password',
      detail: {
        username: account.username,
        mustChangePassword: true,
      },
    })
    repository.revokeSessionsForAccount(account.id)

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
      credential: {
        username: updatedAccount.username,
        password: temporaryPassword,
      },
    })
  })

  app.get('/api/passauth/accounts/:id/module-grants', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    response.json({ grants: repository.listModuleGrants(account.id) })
  })

  app.get('/api/passauth/accounts/:id/business-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const [formdesk, stoka, seal] = await Promise.all([
      moduleAdminClient
        ? modulePermissionResult(async () => {
            if (repository.getModuleGrant(account.id, 'formdesk').enabled && moduleAdminClient.provisionFormDeskProfile) {
              await ensureFormDeskProfile(moduleAdminClient, account, actor)
            }
            return moduleAdminClient.getFormDeskPermissions(account.id, modulePermissionContext(account))
          })
        : Promise.resolve({
            ok: false as const,
            error: { status: 503, message: 'FormDesk 模块权限管理未配置', category: 'unconfigured' },
          }),
      moduleAdminClient
        ? modulePermissionResult(async () => {
            if (repository.getModuleGrant(account.id, 'stoka').enabled && moduleAdminClient.provisionStokaProfile) {
              await ensureStokaProfile(moduleAdminClient, account, actor)
            }
            return moduleAdminClient.getStokaPermissions(account.id, modulePermissionContext(account))
          })
        : Promise.resolve({
            ok: false as const,
            error: { status: 503, message: 'Stoka 模块权限管理未配置', category: 'unconfigured' },
          }),
      moduleAdminClient?.getSealPermissions
        ? modulePermissionResult(async () => {
            if (repository.getModuleGrant(account.id, 'seal').enabled && moduleAdminClient.provisionSealProfile) {
              await ensureSealProfile(moduleAdminClient, account, actor)
            }
            return moduleAdminClient.getSealPermissions?.(account.id, modulePermissionContext(account)) ?? Promise.reject(new ModuleAdminHttpError(503, 'Seal 权限接口未配置'))
          })
        : Promise.resolve({
            ok: false as const,
            error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
          }),
    ])

    response.json({ formdesk, stoka, seal })
  })

  app.get('/api/passauth/accounts/:id/module-access-status', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const [formdesk, stoka, seal] = await Promise.all([
      formDeskAccessStatus(repository, moduleAdminClient, account, actor),
      stokaAccessStatus(repository, moduleAdminClient, account, actor),
      sealAccessStatus(repository, moduleAdminClient, account, actor),
    ])

    response.json({ formdesk, stoka, seal })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/customer-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const profile = await moduleAdminClient.setFormDeskCustomerPermissions(
      account.id,
      {
        customerIds: stringArrayField(payload, 'customerIds'),
        ...moduleMutationActorInput(actor, account),
      },
    )

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/role', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setFormDeskRole) {
      throw new HttpError(503, 'FormDesk 角色权限接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setFormDeskRole(account.id, {
      ...moduleMutationActorInput(actor, account),
      role: formDeskRoleField(payload, 'role'),
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/page-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setFormDeskPagePermissions) {
      throw new HttpError(503, 'FormDesk 页面权限接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setFormDeskPagePermissions(account.id, {
      ...moduleMutationActorInput(actor, account),
      allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
      denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/role', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const stoka = await moduleAdminClient.setStokaRole(account.id, {
      ...moduleMutationActorInput(actor, account),
      role: stokaRoleField(payload, 'role'),
      status: stokaStatusField(payload, 'status'),
    })

    response.json(stoka)
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/customer-scope', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setStokaCustomerScope) {
      throw new HttpError(503, 'Stoka 客户范围接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setStokaCustomerScope(account.id, {
      ...moduleMutationActorInput(actor, account),
      customerIds: stringArrayField(payload, 'customerIds'),
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/page-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setStokaPagePermissions) {
      throw new HttpError(503, 'Stoka 页面权限接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setStokaPagePermissions(account.id, {
      ...moduleMutationActorInput(actor, account),
      allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
      denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/default-managed-customers', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient) {
      throw new HttpError(503, '模块权限管理未配置')
    }

    if (!moduleAdminClient.setStokaDefaultManagedCustomers) {
      throw new HttpError(503, 'Stoka 默认管理客户接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    const profile = await moduleAdminClient.setStokaDefaultManagedCustomers(account.id, {
      customerIds: stringArrayField(payload, 'customerIds'),
      ...moduleMutationActorInput(actor, account),
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/role', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setSealRole) {
      throw new HttpError(503, 'Seal 角色权限接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setSealRole(account.id, {
      ...moduleMutationActorInput(actor, account),
      role: appRoleField(payload, 'role', 'Seal'),
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/page-permissions', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (!moduleAdminClient?.setSealPagePermissions) {
      throw new HttpError(503, 'Seal 页面权限接口未配置')
    }

    if (stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名')
    }

    response.json(await moduleAdminClient.setSealPagePermissions(account.id, {
      ...moduleMutationActorInput(actor, account),
      allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
      denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
    }))
  })

  app.post('/api/passauth/accounts/:id/permission-debug/:moduleKey', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    if (account.id === actor.id) {
      throw new HttpError(400, '不能对当前登录管理员自己启动权限调试')
    }

    const accessStatus = await moduleAccessStatusForModule(moduleKey, repository, moduleAdminClient, account, actor)

    if (!accessStatus.canOpen) {
      throw new HttpError(400, accessStatus.blockingReason ?? `${moduleLabel(moduleKey)} 入口条件未满足`)
    }

    const expiresAt = new Date(Date.now() + 1000 * 60 * 30).toISOString()
    const { session, token } = repository.createPermissionDebugSession({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      moduleKey,
      expiresAt,
    })

    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'start_permission_debug_session',
      moduleKey,
      detail: {
        targetUsername: account.username,
        targetDisplayName: account.displayName,
        expiresAt,
      },
    })

    response.cookie(permissionDebugCookieName(moduleKey), token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: permissionDebugCookiePath(moduleKey),
      maxAge: 1000 * 60 * 30,
    })
    response.json({
      debug: {
        actorAccountId: session.actorAccountId,
        targetAccountId: session.targetAccountId,
        moduleKey: session.moduleKey,
        launchUrl: moduleLaunchUrl(moduleKey, account.username),
        expiresAt: session.expiresAt,
      },
    })
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)

    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    const enabled = booleanField(payload, 'enabled')
    const roleLabel = roleLabelField(payload, 'roleLabel')
    const previousGrant = repository.getModuleGrant(account.id, moduleKey)

    if (previousGrant.enabled && !enabled && stringField(payload, 'confirmation') !== account.username) {
      throw new HttpError(400, '请确认目标账号用户名后撤销模块访问')
    }

    if (enabled) {
      await ensureModuleProfile(moduleKey, moduleAdminClient, account, actor)
    }

    const grant = repository.setModuleGrant(account.id, moduleKey, enabled, roleLabel)
    repository.recordAuditLog({
      actorAccountId: actor.id,
      targetAccountId: account.id,
      action: 'update_module_grant',
      moduleKey,
      detail: {
        username: account.username,
        enabled: grant.enabled,
        roleLabel: grant.roleLabel ?? '',
      },
    })
    response.json({ grant })
  })

  app.get('/internal/passauth/module-access/:moduleKey', (request, response) => {
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const account = requireAccount(request as AuthenticatedRequest)
    const debugToken = parseCookies(request.headers.cookie)[permissionDebugCookieName(moduleKey)] ?? ''
    const debugSession = repository.getPermissionDebugSessionByToken(debugToken, moduleKey)

    if (debugToken) {
      if (!debugSession) {
        throw new HttpError(403, '权限调试会话已失效')
      }

      if (!account.isPlatformAdmin || debugSession.actorAccountId !== account.id) {
        throw new HttpError(403, '权限调试会话不属于当前管理员')
      }

      const targetAccount = repository.getAccountById(debugSession.targetAccountId)

      if (!targetAccount || targetAccount.status !== 'active') {
        throw new HttpError(403, '目标共享账号不可用')
      }

      const targetGrant = repository.getModuleGrant(targetAccount.id, moduleKey)

      if (!targetGrant.enabled) {
        throw new HttpError(403, '目标账号模块访问未启用')
      }

      response.json({
        access: {
          accountId: targetAccount.id,
          username: targetAccount.username,
          displayName: targetAccount.displayName.trim() || targetAccount.username,
          ...(targetGrant.roleLabel ? { roleLabel: targetGrant.roleLabel } : {}),
          isPlatformAdmin: targetAccount.isPlatformAdmin,
          moduleKey,
          permissionDebug: {
            actor: permissionDebugAccount(account),
            target: permissionDebugAccount(targetAccount),
            moduleKey,
            expiresAt: debugSession.expiresAt,
          },
        },
      })
      return
    }

    const grant = repository.getModuleGrant(account.id, moduleKey)

    if (!grant.enabled) {
      throw new HttpError(403, '模块访问未启用')
    }

    response.json({
      access: {
        accountId: account.id,
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        ...(grant.roleLabel ? { roleLabel: grant.roleLabel } : {}),
        isPlatformAdmin: account.isPlatformAdmin,
        moduleKey,
      },
    })
  })

  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) {
      next(error)
      return
    }

    if (error instanceof HttpError) {
      if (shouldRecoverBrowserAuthNavigation(request, error.status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', error.status))
        return
      }
      response.status(error.status).json({ message: error.message })
      return
    }

    if (error instanceof ModuleAdminHttpError) {
      if (shouldRecoverBrowserAuthNavigation(request, error.status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', error.status))
        return
      }
      response.status(error.status).json({ message: error.message })
      return
    }

    const status = statusFromError(error)

    if (status) {
      if (shouldRecoverBrowserAuthNavigation(request, status)) {
        response.redirect(tradaAuthRecoveryPath('passauth', status))
        return
      }
      response.status(status).json({ message: '请求内容无效' })
      return
    }

    response.status(500).json({ message: 'PassAuth 服务异常' })
  })

  return app
}
