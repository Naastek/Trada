import { randomBytes } from 'node:crypto'
import express from 'express'
import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import type { PlatformModuleAccessResponseDto } from '@trada/contracts/passauth'

import { getTradaApp } from '@trada/shared/appManifest'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { MODULE_KEYS, PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, parseModuleKey, permissionDebugCookieName, type ModuleKey } from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS, tradaAuthRecoveryPath, withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import { evaluatePassword } from '@trada/shared/passwordPolicy'
import {
  AccountMutationConflictError,
  DuplicatePlatformUsernameError,
  LastActivePlatformAdminError,
  PLATFORM_SESSION_IDLE_TIMEOUT_MS,
  PlatformCommitOutcomeUnknownError,
  PlatformRepositoryUnavailableError,
  toPublicAccount,
  type PlatformAccountStatus,
  type PlatformRepository,
  type ProfileSyncSnapshot,
} from './db/repository.js'
import {
  ModuleAdminHttpError,
  type ModuleAdminClient,
  type ModuleConnectionDiagnosticsProvider,
  type FormDeskRole,
  type RicherLocalStatus,
  type RicherRole,
  type SealLocalStatus,
  type StokaLocalStatus,
  type StokaRole,
} from './moduleAdminClient.js'
import { hashPasswordAsync } from './auth/password.js'
import {
  createRepositoryLoginRateLimiter,
  type LoginRateLimiter,
} from './auth/loginRateLimiter.js'
import {
  PlatformAdminOperationLockReleaseError,
  PlatformAdminOperationLockTimeoutError,
  PlatformAdminOperationLockUnavailableError,
} from './db/adminOperationLock.js'

type AccountType = 'standard' | 'platform_admin'
type TrustProxyConfig = boolean | number | string | string[]

interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
}

export interface CreateAppOptions {
  internalToken?: string
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  moduleAdminClient?: ModuleAdminClient | null
  moduleConnectionDiagnostics?: ModuleConnectionDiagnosticsProvider
  loginRateLimiter?: LoginRateLimiter
  loginIpRateLimiter?: LoginRateLimiter
  loginAccountRateLimiter?: LoginRateLimiter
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

class InternalTokenRejectedError extends HttpError {}

class ProfileReconciliationRequiredError extends Error {
  readonly retryable: false | undefined

  constructor(readonly committed = false) {
    super('账号资料同步需要人工核对，请稍后重试')
    this.name = 'ProfileReconciliationRequiredError'
    this.retryable = committed ? false : undefined
  }
}

function emitProfileReconciliationEvent(input: {
  actorAccountId: string
  targetAccountId: string
  moduleKeys: readonly ModuleKey[]
  stage: 'module_sync' | 'platform_transaction' | 'platform_commit_outcome_unknown'
  status: 500 | 503
  code?: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN'
  committed?: true
}) {
  try {
    console.error(JSON.stringify({
      event: 'passauth.profile_reconciliation_required',
      actorAccountId: input.actorAccountId,
      targetAccountId: input.targetAccountId,
      moduleKeys: [...input.moduleKeys],
      stage: input.stage,
      category: 'reconciliation_required',
      status: input.status,
      ...(input.code ? { code: input.code } : {}),
      ...(input.committed ? { committed: true, retryable: false } : {}),
    }))
  } catch {
    // Reconciliation API semantics must not depend on the availability of the external logger.
  }
}

function emitProfileFailureAuditUnavailableEvent(input: {
  actorAccountId: string
  targetAccountId: string
  moduleKeys: readonly ModuleKey[]
  stage: 'module_sync' | 'platform_transaction'
  status: number
}) {
  try {
    console.error(JSON.stringify({
      event: 'passauth.profile_sync_failure_audit_unavailable',
      actorAccountId: input.actorAccountId,
      targetAccountId: input.targetAccountId,
      moduleKeys: [...input.moduleKeys],
      stage: input.stage,
      category: 'audit_unavailable',
      status: input.status,
    }))
  } catch {
    // The original request outcome must not depend on the availability of the external logger.
  }
}

function persistProfileFailureEvidence(
  repository: PlatformRepository,
  audit: Parameters<PlatformRepository['recordAuditLog']>[0],
  fallback: Parameters<typeof emitProfileFailureAuditUnavailableEvent>[0],
) {
  try {
    repository.recordAuditLog(audit)
  } catch {
    emitProfileFailureAuditUnavailableEvent(fallback)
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
const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/password',
])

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

function requireInternalToken(request: express.Request, token: string) {
  if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), token)) {
    throw new InternalTokenRejectedError(401, '内部接口认证失败')
  }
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

function moduleRoleLabelPayload(value: unknown): string {
  if (!isPlainObject(value)) {
    throw new HttpError(400, '模块角色显示备注请求必须是对象')
  }

  const fields = Object.keys(value)
  if (fields.length !== 1 || fields[0] !== 'roleLabel') {
    throw new HttpError(400, '模块角色显示备注请求只能包含 roleLabel')
  }

  if (value.roleLabel == null) {
    return ''
  }

  if (typeof value.roleLabel !== 'string') {
    throw new HttpError(400, '模块角色显示备注必须是文本')
  }

  const roleLabel = value.roleLabel.trim()
  if (roleLabel.length > 40) {
    throw new HttpError(400, '模块角色显示备注最多 40 个字符')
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

function sealStatusField(payload: Record<string, unknown>, key: string): SealLocalStatus {
  const value = payload[key]

  if (value === 'active' || value === 'inactive') {
    return value
  }

  throw new HttpError(400, 'Seal 本地状态无效')
}

function formDeskRoleField(payload: Record<string, unknown>, key: string): FormDeskRole {
  const value = payload[key]

  if (value === 'admin' || value === 'user') {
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
  const status = moduleErrorStatus(error)

  if (status === 401) return '模块服务认证失败'
  if (status === 403) return '模块服务拒绝访问'
  if (status === 404) return '模块服务接口不存在'
  if (status === 503) return '模块权限管理未配置'
  if (status === 504) return '模块服务请求超时'
  return '模块服务请求失败'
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
  return `Aa1-${randomBytes(16).toString('base64url')}`
}

function requireStrongPassword(password: string) {
  const evaluation = evaluatePassword(password)
  if (!evaluation.accepted) {
    const missing = evaluation.requirements
      .filter((requirement) => !requirement.met)
      .map((requirement) => requirement.label)
      .join('、')
    throw new HttpError(400, `密码还缺少：${missing}`)
  }
}

async function modulePermissionResult<T>(request: () => Promise<T>): Promise<ModulePermissionResult<T>> {
  try {
    return { ok: true, data: await request() }
  } catch (error) {
    if (error instanceof ProfileReconciliationRequiredError) throw error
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

async function settleAllBeforeThrowing<T extends readonly unknown[] | []>(
  values: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  const results = await Promise.allSettled(values)
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
  }

  return results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as unknown as {
    -readonly [P in keyof T]: Awaited<T[P]>
  }
}

function moduleLabel(moduleKey: ModuleKey) {
  return getTradaApp(moduleKey).label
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

function platformModuleAccessResponse(
  account: Pick<NonNullable<ReturnType<PlatformRepository['getAccountById']>>, 'id' | 'username' | 'displayName' | 'isPlatformAdmin'>,
  grant: { roleLabel?: string },
  moduleKey: ModuleKey,
  permissionDebug?: PlatformModuleAccessResponseDto['access']['permissionDebug'],
): PlatformModuleAccessResponseDto {
  return {
    access: {
      accountId: account.id,
      username: account.username,
      displayName: account.displayName.trim() || account.username,
      ...(grant.roleLabel ? { roleLabel: grant.roleLabel } : {}),
      isPlatformAdmin: account.isPlatformAdmin,
      moduleKey,
      ...(permissionDebug ? { permissionDebug } : {}),
    },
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

function assertModulePermissionsEditable(
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  moduleLabel: string,
) {
  if (account.isPlatformAdmin) {
    throw new HttpError(409, `平台管理员在 ${moduleLabel} 中始终是管理员`)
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

async function ensureRicherProfile(
  moduleAdminClient: ModuleAdminClient,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient.provisionRicherProfile) {
    throw new ModuleAdminHttpError(503, '管理会计 profile 初始化接口未配置')
  }

  return moduleAdminClient.provisionRicherProfile(account.id, {
    ...moduleProfileProvisionInput(account, actor),
    defaultRole: 'sales',
    targetIsPlatformAdmin: account.isPlatformAdmin,
  })
}

type ModuleProfileStrategy = 'formdesk' | 'stoka' | 'seal' | 'richer' | 'profileless'

// This is intentionally an exhaustive business adapter, not manifest metadata.
// A newly grantable App must choose its own profile boundary before Platform compiles.
const MODULE_PROFILE_STRATEGIES = {
  formdesk: 'formdesk',
  stoka: 'stoka',
  seal: 'seal',
  expenses: 'profileless',
  richer: 'richer',
  calculator: 'profileless',
  folio: 'profileless',
} as const satisfies Record<ModuleKey, ModuleProfileStrategy>

async function ensureModuleProfile(
  moduleKey: ModuleKey,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const strategy = MODULE_PROFILE_STRATEGIES[moduleKey]
  if (strategy === 'profileless') {
    return
  }

  if (!moduleAdminClient) {
    throw new ModuleAdminHttpError(503, `${moduleLabel(moduleKey)} 模块权限管理未配置`)
  }

  if (strategy === 'formdesk') {
    await ensureFormDeskProfile(moduleAdminClient, account, actor)
    return
  }

  if (strategy === 'seal') {
    await ensureSealProfile(moduleAdminClient, account, actor)
    return
  }

  if (strategy === 'richer') {
    await ensureRicherProfile(moduleAdminClient, account, actor)
    return
  }

  await ensureStokaProfile(moduleAdminClient, account, actor)
}

function profileSyncSnapshotsEqual(left: ProfileSyncSnapshot, right: ProfileSyncSnapshot) {
  return left.displayName === right.displayName &&
    left.isPlatformAdmin === right.isPlatformAdmin &&
    left.status === right.status &&
    left.enabledGrants.length === right.enabledGrants.length &&
    left.enabledGrants.every((grant, index) => {
      const expectedGrant = right.enabledGrants[index]
      return grant.moduleKey === expectedGrant?.moduleKey && grant.roleLabel === expectedGrant.roleLabel
    })
}

function throwProvisionReconciliationRequired(
  repository: PlatformRepository,
  targetAccountId: string,
  moduleKeys: readonly ModuleKey[],
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
): never {
  const failureAudit = {
    actorAccountId: actor.id,
    targetAccountId,
    action: 'sync_shared_account_profile_reconciliation_required',
    detail: {
      attemptedModuleKeys: [...moduleKeys],
      compensatedModuleKeys: [] as ModuleKey[],
      compensationFailedModuleKeys: [...moduleKeys],
      failedModuleKey: null,
      failureStage: 'module_sync',
      errorCategory: 'reconciliation_required',
      status: 503,
    },
  }
  try {
    repository.recordAuditLog(failureAudit)
  } catch {
    emitProfileReconciliationEvent({
      actorAccountId: actor.id,
      targetAccountId,
      moduleKeys,
      stage: 'module_sync',
      status: 503,
    })
  }
  throw new ProfileReconciliationRequiredError()
}

function currentProfileSyncTarget(
  repository: PlatformRepository,
  targetAccountId: string,
  moduleKeys: readonly ModuleKey[],
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  try {
    const current = repository.getProfileSyncTarget(targetAccountId)
    if (current) return current
  } catch {
    // A failed current-state read cannot provide a trustworthy repair source.
  }
  return throwProvisionReconciliationRequired(repository, targetAccountId, moduleKeys, actor)
}

async function repairProvisionedModuleToSnapshot(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  moduleKey: ModuleKey,
  current: NonNullable<ReturnType<PlatformRepository['getProfileSyncTarget']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  try {
    await ensureModuleProfile(moduleKey, moduleAdminClient, current.account, actor)
  } catch {
    return throwProvisionReconciliationRequired(repository, current.account.id, [moduleKey], actor)
  }

  const verified = currentProfileSyncTarget(repository, current.account.id, [moduleKey], actor)
  if (!profileSyncSnapshotsEqual(verified.snapshot, current.snapshot)) {
    return throwProvisionReconciliationRequired(repository, current.account.id, [moduleKey], actor)
  }
  return verified.account
}

async function provisionModuleProfileForRead(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  moduleKey: ModuleKey,
  targetAccountId: string,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const before = currentProfileSyncTarget(repository, targetAccountId, [moduleKey], actor)
  try {
    await ensureModuleProfile(moduleKey, moduleAdminClient, before.account, actor)
  } catch (error) {
    const current = currentProfileSyncTarget(repository, targetAccountId, [moduleKey], actor)
    await repairProvisionedModuleToSnapshot(repository, moduleAdminClient, moduleKey, current, actor)
    throw error
  }

  const current = currentProfileSyncTarget(repository, targetAccountId, [moduleKey], actor)
  if (profileSyncSnapshotsEqual(current.snapshot, before.snapshot)) return current.account
  return repairProvisionedModuleToSnapshot(repository, moduleAdminClient, moduleKey, current, actor)
}

async function synchronizeEnabledModuleProfiles(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  nextAccount: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  enabledModuleKeys: readonly ModuleKey[],
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const attemptedModuleKeys: ModuleKey[] = []

  for (const moduleKey of enabledModuleKeys) {
    attemptedModuleKeys.push(moduleKey)

    try {
      await ensureModuleProfile(moduleKey, moduleAdminClient, nextAccount, actor)
    } catch (error) {
      const { ok: repairVerified, ...compensation } = await repairModuleProfilesToVerifiedCurrent(
        repository,
        moduleAdminClient,
        nextAccount.id,
        [...attemptedModuleKeys].reverse(),
        actor,
      )
      const reconciliationRequired = !repairVerified
      const failureAudit = {
        actorAccountId: actor.id,
        targetAccountId: nextAccount.id,
        action: reconciliationRequired
          ? 'sync_shared_account_profile_reconciliation_required'
          : 'sync_shared_account_profile_failed',
        detail: {
          attemptedModuleKeys,
          ...compensation,
          failedModuleKey: moduleKey,
          failureStage: 'module_sync',
          errorCategory: reconciliationRequired ? 'reconciliation_required' : moduleErrorCategory(error),
          status: reconciliationRequired ? 503 : moduleErrorStatus(error),
        },
      }
      if (reconciliationRequired) {
        try {
          repository.recordAuditLog(failureAudit)
        } catch {
          emitProfileReconciliationEvent({
            actorAccountId: actor.id,
            targetAccountId: nextAccount.id,
            moduleKeys: attemptedModuleKeys,
            stage: 'module_sync',
            status: 503,
          })
        }
        throw new ProfileReconciliationRequiredError()
      }
      persistProfileFailureEvidence(repository, failureAudit, {
        actorAccountId: actor.id,
        targetAccountId: nextAccount.id,
        moduleKeys: attemptedModuleKeys,
        stage: 'module_sync',
        status: moduleErrorStatus(error),
      })
      throw error
    }
  }

  return attemptedModuleKeys
}

async function compensateModuleProfiles(
  moduleKeys: ModuleKey[],
  moduleAdminClient: ModuleAdminClient | null,
  compensationAccount: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const compensatedModuleKeys: ModuleKey[] = []
  const compensationFailedModuleKeys: ModuleKey[] = []

  for (const moduleKey of moduleKeys) {
    try {
      await ensureModuleProfile(moduleKey, moduleAdminClient, compensationAccount, actor)
      compensatedModuleKeys.push(moduleKey)
    } catch {
      compensationFailedModuleKeys.push(moduleKey)
    }
  }

  return { compensatedModuleKeys, compensationFailedModuleKeys }
}

async function repairModuleProfilesToVerifiedCurrent(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  targetAccountId: string,
  moduleKeys: readonly ModuleKey[],
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const failedRepair = () => ({
    ok: false as const,
    compensatedModuleKeys: [] as ModuleKey[],
    compensationFailedModuleKeys: [...moduleKeys],
  })
  const readCurrent = () => {
    try {
      return repository.getProfileSyncTarget(targetAccountId)
    } catch {
      return null
    }
  }
  const current = readCurrent()
  if (!current) return failedRepair()

  const firstRepair = await compensateModuleProfiles([...moduleKeys], moduleAdminClient, current.account, actor)
  if (firstRepair.compensationFailedModuleKeys.length > 0) {
    return { ok: false as const, ...firstRepair }
  }

  const verified = readCurrent()
  if (!verified) return failedRepair()
  if (profileSyncSnapshotsEqual(verified.snapshot, current.snapshot)) {
    return { ok: true as const, ...firstRepair }
  }

  const secondRepair = await compensateModuleProfiles([...moduleKeys], moduleAdminClient, verified.account, actor)
  if (secondRepair.compensationFailedModuleKeys.length > 0) {
    return { ok: false as const, ...secondRepair }
  }

  const repairVerified = readCurrent()
  if (!repairVerified || !profileSyncSnapshotsEqual(repairVerified.snapshot, verified.snapshot)) {
    return failedRepair()
  }
  return { ok: true as const, ...secondRepair }
}

async function finalizeCommittedModuleProfiles(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  targetAccountId: string,
  moduleKeys: readonly ModuleKey[],
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const failedFinalization = () => ({
    compensatedModuleKeys: [] as ModuleKey[],
    compensationFailedModuleKeys: [...moduleKeys],
  })
  const throwFinalizationFailure = (finalization: ReturnType<typeof failedFinalization>): never => {
    const failureAudit = {
      actorAccountId: actor.id,
      targetAccountId,
      action: 'sync_shared_account_profile_reconciliation_required',
      detail: {
        attemptedModuleKeys: [...moduleKeys],
        ...finalization,
        failedModuleKey: null,
        failureStage: 'post_commit_finalize',
        errorCategory: 'reconciliation_required',
        status: 503,
        committed: true,
      },
    }
    try {
      repository.recordAuditLog(failureAudit)
    } catch {
      emitProfileReconciliationEvent({
        actorAccountId: actor.id,
        targetAccountId,
        moduleKeys,
        stage: 'platform_transaction',
        status: 503,
        committed: true,
      })
    }
    throw new ProfileReconciliationRequiredError(true)
  }

  const readCurrent = () => {
    try {
      return repository.getProfileSyncTarget(targetAccountId)
    } catch {
      return null
    }
  }
  const current = readCurrent()
  if (!current) return throwFinalizationFailure(failedFinalization())

  const finalization = await compensateModuleProfiles([...moduleKeys], moduleAdminClient, current.account, actor)
  if (finalization.compensationFailedModuleKeys.length > 0) {
    return throwFinalizationFailure(finalization)
  }

  const verified = readCurrent()
  if (!verified) return throwFinalizationFailure(failedFinalization())
  if (profileSyncSnapshotsEqual(verified.snapshot, current.snapshot)) return verified.account

  const repair = await compensateModuleProfiles([...moduleKeys], moduleAdminClient, verified.account, actor)
  if (repair.compensationFailedModuleKeys.length > 0) return throwFinalizationFailure(repair)

  const repairVerified = readCurrent()
  if (!repairVerified || !profileSyncSnapshotsEqual(repairVerified.snapshot, verified.snapshot)) {
    return throwFinalizationFailure(failedFinalization())
  }

  return repairVerified.account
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
  let currentAccount = account
  let grantEnabled = (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, 'formdesk').enabled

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

  if (account.status === 'active' && grantEnabled && moduleAdminClient.provisionFormDeskProfile) {
    const provisionResult = await modulePermissionResult(() =>
      provisionModuleProfileForRead(repository, moduleAdminClient, 'formdesk', account.id, actor),
    )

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
    currentAccount = provisionResult.data
    grantEnabled = (currentAccount.status === 'active' && currentAccount.isPlatformAdmin) || repository.getModuleGrant(currentAccount.id, 'formdesk').enabled
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getFormDeskProfile
      ? moduleAdminClient.getFormDeskProfile(currentAccount.id)
      : moduleAdminClient.getFormDeskPermissions(currentAccount.id).then((permissions) => permissions.profile),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: currentAccount.status,
      moduleKey: 'formdesk',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const profileLinked = Boolean(result.data)

  return moduleAccessStatus({
    accountStatus: currentAccount.status,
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
  let currentAccount = account
  let grantEnabled = (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, 'stoka').enabled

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

  if (account.status === 'active' && grantEnabled && moduleAdminClient.provisionStokaProfile) {
    const provisionResult = await modulePermissionResult(() =>
      provisionModuleProfileForRead(repository, moduleAdminClient, 'stoka', account.id, actor),
    )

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
    currentAccount = provisionResult.data
    grantEnabled = (currentAccount.status === 'active' && currentAccount.isPlatformAdmin) || repository.getModuleGrant(currentAccount.id, 'stoka').enabled
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getStokaProfile
      ? moduleAdminClient.getStokaProfile(currentAccount.id)
      : moduleAdminClient.getStokaPermissions(currentAccount.id).then((permissions) => permissions.profile),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: currentAccount.status,
      moduleKey: 'stoka',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const status = result.data?.status === 'inactive' ? 'inactive' : result.data ? 'active' : null

  return moduleAccessStatus({
    accountStatus: currentAccount.status,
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
  let currentAccount = account
  let grantEnabled = (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, 'seal').enabled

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

  if (account.status === 'active' && grantEnabled && moduleAdminClient.provisionSealProfile) {
    const provisionResult = await modulePermissionResult(() =>
      provisionModuleProfileForRead(repository, moduleAdminClient, 'seal', account.id, actor),
    )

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
    currentAccount = provisionResult.data
    grantEnabled = (currentAccount.status === 'active' && currentAccount.isPlatformAdmin) || repository.getModuleGrant(currentAccount.id, 'seal').enabled
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getSealProfile
      ? moduleAdminClient.getSealProfile(currentAccount.id)
      : moduleAdminClient.getSealPermissions
        ? moduleAdminClient.getSealPermissions(currentAccount.id).then((permissions) => permissions.profile)
        : Promise.reject(new ModuleAdminHttpError(503, 'Seal profile 查询接口未配置')),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: currentAccount.status,
      moduleKey: 'seal',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const status = result.data
    ? currentAccount.isPlatformAdmin
      ? 'active'
      : result.data.status === 'inactive'
        ? 'inactive'
        : 'active'
    : null

  return moduleAccessStatus({
    accountStatus: currentAccount.status,
    moduleKey: 'seal',
    grantEnabled,
    profileLinked: Boolean(result.data),
    localStatus: status,
  })
}

async function richerAccessStatus(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  let currentAccount = account
  let grantEnabled = (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, 'richer').enabled

  if (!moduleAdminClient) {
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey: 'richer',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: '管理会计模块权限管理未配置',
    })
  }

  if (account.status === 'active' && grantEnabled && moduleAdminClient.provisionRicherProfile) {
    const provisionResult = await modulePermissionResult(() =>
      provisionModuleProfileForRead(repository, moduleAdminClient, 'richer', account.id, actor),
    )
    if (!provisionResult.ok) {
      return moduleAccessStatus({
        accountStatus: account.status,
        moduleKey: 'richer',
        grantEnabled,
        profileLinked: false,
        localStatus: null,
        moduleErrorMessage: provisionResult.error.message,
      })
    }
    currentAccount = provisionResult.data
    grantEnabled = (currentAccount.status === 'active' && currentAccount.isPlatformAdmin) || repository.getModuleGrant(currentAccount.id, 'richer').enabled
  }

  const result = await modulePermissionResult(() =>
    moduleAdminClient.getRicherProfile
      ? moduleAdminClient.getRicherProfile(currentAccount.id, modulePermissionContext(currentAccount))
      : moduleAdminClient.getRicherPermissions
        ? moduleAdminClient.getRicherPermissions(currentAccount.id, modulePermissionContext(currentAccount)).then((permissions) => permissions.profile)
        : Promise.reject(new ModuleAdminHttpError(503, '管理会计 profile 查询接口未配置')),
  )

  if (!result.ok) {
    return moduleAccessStatus({
      accountStatus: currentAccount.status,
      moduleKey: 'richer',
      grantEnabled,
      profileLinked: false,
      localStatus: null,
      moduleErrorMessage: result.error.message,
    })
  }

  const status = result.data?.status === 'inactive' ? 'inactive' : result.data ? 'active' : null
  return moduleAccessStatus({
    accountStatus: currentAccount.status,
    moduleKey: 'richer',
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
  const strategy = MODULE_PROFILE_STRATEGIES[moduleKey]
  if (strategy === 'profileless') {
    const grantEnabled = (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, moduleKey).enabled
    return moduleAccessStatus({
      accountStatus: account.status,
      moduleKey,
      grantEnabled,
      profileLinked: true,
      localStatus: 'active',
    })
  }

  const profileAdapters: Record<Exclude<ModuleProfileStrategy, 'profileless'>, () => Promise<ModuleAccessStatus>> = {
    formdesk: () => formDeskAccessStatus(repository, moduleAdminClient, account, actor),
    stoka: () => stokaAccessStatus(repository, moduleAdminClient, account, actor),
    seal: () => sealAccessStatus(repository, moduleAdminClient, account, actor),
    richer: () => richerAccessStatus(repository, moduleAdminClient, account, actor),
  }
  return profileAdapters[strategy]()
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
  const internalToken = options.internalToken ?? 'dev-internal-token'
  const moduleAdminClient = options.moduleAdminClient ?? null
  const accountMutationQueues = new Map<string, Promise<void>>()
  const loginRateLimiter = options.loginRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'ip-account')
  const loginIpRateLimiter = options.loginIpRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'ip')
  const loginAccountRateLimiter = options.loginAccountRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'account')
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

  async function serializeAccountMutations<T>(accountIds: readonly string[], mutation: () => Promise<T>): Promise<T> {
    const uniqueAccountIds = [...new Set(accountIds)].sort()
    const previousMutations = uniqueAccountIds.map(
      (accountId) => accountMutationQueues.get(accountId) ?? Promise.resolve(),
    )
    const result = Promise.all(previousMutations).then(mutation)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    for (const accountId of uniqueAccountIds) {
      accountMutationQueues.set(accountId, settled)
    }

    try {
      return await result
    } finally {
      for (const accountId of uniqueAccountIds) {
        if (accountMutationQueues.get(accountId) === settled) {
          accountMutationQueues.delete(accountId)
        }
      }
    }
  }

  function freshPlatformAdmin(accountId: string) {
    const account = repository.getAccountById(accountId)
    if (!account || account.status !== 'active') {
      throw new HttpError(403, '管理员账号状态已发生变化，请重新登录')
    }
    if (!account.isPlatformAdmin) {
      throw new HttpError(403, '管理员权限已发生变化，请刷新后重试')
    }
    return account
  }

  async function serializeAccountMutation<T>(accountId: string, mutation: () => Promise<T>): Promise<T> {
    return serializeAccountMutations([accountId], mutation)
  }

  async function serializePlatformAdminOperation<T>(
    actorAccountId: string,
    targetAccountIds: readonly string[],
    operation: (actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) => Promise<T>,
  ): Promise<T> {
    void targetAccountIds
    return repository.runPlatformAdminOperation(async () => operation(freshPlatformAdmin(actorAccountId)))
  }

  async function serializeExistingAdminAccountMutation<T>(
    actorAccountId: string,
    accountId: string,
    mutation: (
      account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
      actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
    ) => Promise<T>,
  ): Promise<T> {
    return serializePlatformAdminOperation(actorAccountId, [accountId], async (actor) => {
      const account = repository.getAccountById(accountId)
      if (!account) throw new HttpError(404, '共享账号不存在')
      return mutation(account, actor)
    })
  }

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

    if (currentAccount?.mustChangePassword && !PASSWORD_CHANGE_ALLOWED_PATHS.has(request.path)) {
      next(new HttpError(401, '请先在 PassAuth 修改临时密码'))
      return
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
    const accountRateLimitKey = username.trim().toLowerCase()

    const verdict = loginRateLimiter.check(rateLimitKey)
    const ipVerdict = loginIpRateLimiter.check(ipRateLimitKey)
    const accountVerdict = loginAccountRateLimiter.check(accountRateLimitKey)

    const blockedVerdict = !ipVerdict.allowed
      ? ipVerdict
      : !accountVerdict.allowed
        ? accountVerdict
        : !verdict.allowed
          ? verdict
          : null

    if (blockedVerdict) {
      response.setHeader('Retry-After', String(blockedVerdict.retryAfterSeconds))
      throw new HttpError(429, '登录尝试过于频繁，请稍后再试')
    }

    const knownAccountBeforeAuthentication = repository.getAccountByUsername(username)
    const login = async () => {
      const account = await repository.authenticateAccount(username, password)
      if (!account) return null

      const token = repository.createSessionWithAudit(account.id, {
        passwordHash: account.passwordHash,
        status: account.status,
      }, {
        actorAccountId: account.id,
        action: 'login_success',
        detail: {
          username: account.username,
          displayName: account.displayName.trim() || account.username,
          userAgent: request.get('user-agent') ?? '',
        },
      })
      return { account, token }
    }
    const authenticatedLogin = knownAccountBeforeAuthentication
      ? await serializeAccountMutation(knownAccountBeforeAuthentication.id, login)
      : await login()

    if (!authenticatedLogin) {
      loginIpRateLimiter.recordFailure(ipRateLimitKey)
      const knownAccount = repository.getAccountByUsername(username)
      if (knownAccount) {
        loginRateLimiter.recordFailure(rateLimitKey)
        loginAccountRateLimiter.recordFailure(accountRateLimitKey)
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
    loginAccountRateLimiter.reset(accountRateLimitKey)
    setSessionCookie(response, authenticatedLogin.token)
    response.json({
      account: await toCurrentAccount(repository, moduleAdminClient, authenticatedLogin.account),
    })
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
    const newPassword = stringField(payload, 'newPassword')
    requireStrongPassword(newPassword)

    await serializeAccountMutation(account.id, async () => {
      const currentAccount = repository.getAccountById(account.id)
      if (!currentAccount || currentAccount.status !== 'active') {
        throw new AccountMutationConflictError()
      }

      const authenticatedAccount = await repository.authenticateAccount(currentAccount.username, currentPassword)
      if (authenticatedAccount?.id !== currentAccount.id) {
        throw new HttpError(400, '当前密码错误')
      }

      await repository.setAccountPasswordWithAudit(currentAccount.id, newPassword, {
        mustChangePassword: false,
        expectedPasswordHash: authenticatedAccount.passwordHash,
        expectedStatus: authenticatedAccount.status,
      }, {
        actorAccountId: currentAccount.id,
        targetAccountId: currentAccount.id,
        action: 'change_own_shared_password',
        detail: {
          username: currentAccount.username,
          mustChangePassword: false,
        },
      })
    })
    response.clearCookie(sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
    })
    response.json({ ok: true })
  })

  app.get('/api/passauth/accounts', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const accounts = await serializePlatformAdminOperation(requestActor.id, [], async () =>
      Promise.all(
        repository
          .listAccounts()
          .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
          .map(async (account) => ({
            ...toPublicAccount(account),
            displayName: await accountDisplayName(moduleAdminClient, account),
            grants: repository.listModuleGrants(account.id),
          })),
      ),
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
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)

    response.json({
      connections: await serializePlatformAdminOperation(requestActor.id, [], () => moduleConnectionDiagnostics()),
    })
  })

  app.post('/api/passauth/accounts', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username').trim()
    const displayName = displayNameField(payload, 'displayName')
    const accountType = accountTypeFromPayload(payload)
    const isPlatformAdmin = accountTypeToIsPlatformAdmin(accountType)

    if (username.length < 2) {
      throw new HttpError(400, '用户名至少需要 2 个字符')
    }

    if (Object.hasOwn(payload, 'password')) {
      throw new HttpError(400, '初始密码由系统随机生成，请使用创建响应中的临时密码')
    }

    const temporaryPassword = generateTemporaryPassword()
    const account = await serializePlatformAdminOperation(requestActor.id, [], async (actor) => {
      if (repository.getAccountByUsername(username)) {
        throw new HttpError(409, '账号用户名已存在')
      }

      const passwordHash = await hashPasswordAsync(temporaryPassword)
      return repository.createAccountWithAudit({
        username,
        displayName,
        passwordHash,
        status: 'active',
        isPlatformAdmin,
        mustChangePassword: true,
      }, {
        actorAccountId: actor.id,
        action: 'create_shared_account',
        detail: {
          username,
          displayName: displayName || username,
          isPlatformAdmin,
        },
      })
    })

    response.status(201).json({
      account: {
        ...toPublicAccount(account),
        displayName: await accountDisplayName(moduleAdminClient, account),
        grants: repository.listModuleGrants(account.id),
      },
      credential: {
        username: account.username,
        password: temporaryPassword,
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/profile', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const publicAccount = await serializePlatformAdminOperation(requestActor.id, [request.params.id], async (actor) => {
      const profileSyncTarget = repository.getProfileSyncTarget(request.params.id)

      if (!profileSyncTarget) {
        throw new HttpError(404, '账号不存在')
      }

      const { account, snapshot: expectedProfileSyncSnapshot } = profileSyncTarget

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

      const stagedAccount = {
        ...account,
        displayName,
        isPlatformAdmin,
      }
      const synchronizedModuleKeys = await synchronizeEnabledModuleProfiles(
        repository,
        moduleAdminClient,
        stagedAccount,
        expectedProfileSyncSnapshot.enabledGrants.map((grant) => grant.moduleKey),
        actor,
      )
      let updatedAccount: ReturnType<PlatformRepository['setAccountProfileWithAudit']>

      try {
        updatedAccount = repository.setAccountProfileWithAudit(
          account.id,
          { displayName, isPlatformAdmin },
          expectedProfileSyncSnapshot,
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_shared_account_profile',
            detail: {
              username: account.username,
              displayName,
              isPlatformAdmin,
            },
          },
        )
      } catch (error) {
        if (error instanceof PlatformCommitOutcomeUnknownError) {
          emitProfileReconciliationEvent({
            actorAccountId: actor.id,
            targetAccountId: account.id,
            moduleKeys: synchronizedModuleKeys,
            stage: 'platform_commit_outcome_unknown',
            status: 500,
            code: error.code,
          })
          throw error
        }

        const { ok: repairVerified, ...compensation } = await repairModuleProfilesToVerifiedCurrent(
          repository,
          moduleAdminClient,
          account.id,
          [...synchronizedModuleKeys].reverse(),
          actor,
        )
        const reconciliationRequired = !repairVerified
        const lastActiveAdminRejected = error instanceof LastActivePlatformAdminError
        const failureAudit = {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: reconciliationRequired
            ? 'sync_shared_account_profile_reconciliation_required'
            : 'sync_shared_account_profile_failed',
          detail: {
            attemptedModuleKeys: synchronizedModuleKeys,
            ...compensation,
            failedModuleKey: null,
            failureStage: 'platform_transaction',
            errorCategory: reconciliationRequired
              ? 'reconciliation_required'
              : lastActiveAdminRejected
                ? 'last_active_admin'
                : error instanceof AccountMutationConflictError
                  ? 'concurrent_account_change'
                  : 'platform_transaction',
            status: reconciliationRequired
              ? 503
              : lastActiveAdminRejected
                ? 400
                : error instanceof AccountMutationConflictError
                  ? 409
                  : 500,
          },
        }
        if (reconciliationRequired) {
          try {
            repository.recordAuditLog(failureAudit)
          } catch {
            emitProfileReconciliationEvent({
              actorAccountId: actor.id,
              targetAccountId: account.id,
              moduleKeys: synchronizedModuleKeys,
              stage: 'platform_transaction',
              status: 503,
            })
          }
          throw new ProfileReconciliationRequiredError()
        }
        persistProfileFailureEvidence(repository, failureAudit, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          moduleKeys: synchronizedModuleKeys,
          stage: 'platform_transaction',
          status: lastActiveAdminRejected
            ? 400
            : error instanceof AccountMutationConflictError
              ? 409
              : 500,
        })
        throw error
      }

      const responseAccount = synchronizedModuleKeys.length > 0
        ? await finalizeCommittedModuleProfiles(
            repository,
            moduleAdminClient,
            updatedAccount.id,
            synchronizedModuleKeys,
            actor,
          )
        : updatedAccount

      return {
        ...toPublicAccount(responseAccount),
        displayName: await accountDisplayName(moduleAdminClient, responseAccount),
        grants: repository.listModuleGrants(responseAccount.id),
      }
    })

    response.json({
      account: publicAccount,
    })
  })

  app.put('/api/passauth/accounts/:id/platform-role-label', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const platformRoleLabel = roleLabelField(payload, 'roleLabel') ?? ''
    const updatedAccount = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (account, actor) => repository.setPlatformRoleLabelWithAudit(account.id, platformRoleLabel, {
        actorAccountId: actor.id,
        targetAccountId: account.id,
        action: 'update_platform_role_label',
        detail: {
          username: account.username,
          platformRoleLabel,
        },
      }),
    )

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/status', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const updatedAccount = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (account, actor) => {
        if (stringField(payload, 'confirmation') !== account.username) {
          throw new HttpError(400, '请确认目标账号用户名')
        }

        const status = accountStatusField(payload, 'status')

        if (status === 'disabled' && account.id === actor.id) {
          throw new HttpError(400, '当前管理员不能禁用自己的共享账号')
        }

        return repository.setAccountStatusWithAudit(account.id, status, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: 'update_shared_account_status',
          detail: {
            username: account.username,
            status,
          },
        })
      },
    )
    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
      },
    })
  })

  app.post('/api/passauth/accounts/:id/password-reset', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const newPassword = stringField(payload, 'newPassword')
    if ('mustChangePassword' in payload && typeof payload.mustChangePassword !== 'boolean') {
      throw new HttpError(400, '密码修改要求必须是布尔值')
    }
    const mustChangePassword = typeof payload.mustChangePassword === 'boolean'
      ? payload.mustChangePassword
      : true

    requireStrongPassword(newPassword)

    const updatedAccount = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (account.id === actor.id) throw new HttpError(400, '当前管理员不能重置自己的共享密码')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }

      return repository.setAccountPasswordWithAudit(account.id, newPassword, {
        mustChangePassword,
        expectedPasswordHash: account.passwordHash,
        expectedStatus: account.status,
      }, {
        actorAccountId: actor.id,
        targetAccountId: account.id,
        action: 'reset_shared_account_password',
        detail: {
          username: account.username,
          mustChangePassword,
        },
      })
    })
    response.json({
      ok: true,
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.post('/api/passauth/accounts/:id/temporary-password', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const temporaryPassword = generateTemporaryPassword()
    const updatedAccount = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (account.id === actor.id) throw new HttpError(400, '当前管理员不能重置自己的共享密码')

      return repository.setAccountPasswordWithAudit(
        account.id,
        temporaryPassword,
        {
          mustChangePassword: true,
          expectedPasswordHash: account.passwordHash,
          expectedStatus: account.status,
        },
        {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: 'generate_shared_account_temporary_password',
          detail: {
            username: account.username,
            mustChangePassword: true,
          },
        },
      )
    })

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
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      const [formdesk, stoka, seal, richer] = await settleAllBeforeThrowing([
        moduleAdminClient
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'formdesk').enabled) &&
                moduleAdminClient.provisionFormDeskProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'formdesk',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getFormDeskPermissions(account.id, modulePermissionContext(currentAccount))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'FormDesk 模块权限管理未配置', category: 'unconfigured' },
            }),
        moduleAdminClient
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'stoka').enabled) &&
                moduleAdminClient.provisionStokaProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'stoka',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getStokaPermissions(account.id, modulePermissionContext(currentAccount))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'Stoka 模块权限管理未配置', category: 'unconfigured' },
            }),
        moduleAdminClient?.getSealPermissions
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'seal').enabled) &&
                moduleAdminClient.provisionSealProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'seal',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getSealPermissions?.(account.id, modulePermissionContext(currentAccount)) ?? Promise.reject(new ModuleAdminHttpError(503, 'Seal 权限接口未配置'))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
            }),
        moduleAdminClient?.getRicherPermissions
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'richer').enabled) &&
                moduleAdminClient.provisionRicherProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'richer',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getRicherPermissions?.(account.id, modulePermissionContext(currentAccount)) ?? Promise.reject(new ModuleAdminHttpError(503, '管理会计权限接口未配置'))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
            }),
      ])
      return { formdesk, stoka, seal, richer }
    }))
  })

  app.get('/api/passauth/accounts/:id/module-access-status', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      const statuses = await settleAllBeforeThrowing(MODULE_KEYS.map(async (moduleKey) => [
        moduleKey,
        await moduleAccessStatusForModule(moduleKey, repository, moduleAdminClient, account, actor),
      ] as const))
      return Object.fromEntries(statuses) as Record<ModuleKey, ModuleAccessStatus>
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/customer-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const profile = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient) throw new HttpError(503, '模块权限管理未配置')
      assertModulePermissionsEditable(account, 'FormDesk')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setFormDeskCustomerPermissions(account.id, {
        customerIds: stringArrayField(payload, 'customerIds'),
        ...moduleMutationActorInput(actor, account),
      })
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setFormDeskRole) throw new HttpError(503, 'FormDesk 角色权限接口未配置')
      assertModulePermissionsEditable(account, 'FormDesk')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setFormDeskRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: formDeskRoleField(payload, 'role'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setFormDeskPagePermissions) {
        throw new HttpError(503, 'FormDesk 页面权限接口未配置')
      }
      assertModulePermissionsEditable(account, 'FormDesk')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setFormDeskPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const stoka = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient) throw new HttpError(503, '模块权限管理未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setStokaRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: stokaRoleField(payload, 'role'),
        status: stokaStatusField(payload, 'status'),
      })
    })

    response.json(stoka)
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/customer-scope', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaCustomerScope) throw new HttpError(503, 'Stoka 客户范围接口未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setStokaCustomerScope(account.id, {
        ...moduleMutationActorInput(actor, account),
        customerIds: stringArrayField(payload, 'customerIds'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaPagePermissions) throw new HttpError(503, 'Stoka 页面权限接口未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setStokaPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/default-managed-customers', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const profile = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaDefaultManagedCustomers) {
        throw new HttpError(503, 'Stoka 默认管理客户接口未配置')
      }
      assertModulePermissionsEditable(account, 'Stoka')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setStokaDefaultManagedCustomers(account.id, {
        customerIds: stringArrayField(payload, 'customerIds'),
        ...moduleMutationActorInput(actor, account),
      })
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealRole) throw new HttpError(503, 'Seal 角色权限接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setSealRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: appRoleField(payload, 'role', 'Seal'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/status', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealStatus) throw new HttpError(503, 'Seal 账号状态接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setSealStatus(account.id, {
        ...moduleMutationActorInput(actor, account),
        status: sealStatusField(payload, 'status'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealPagePermissions) throw new HttpError(503, 'Seal 页面权限接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setSealPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/richer/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const result = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      assertModulePermissionsEditable(account, '管理会计')
      if (!moduleAdminClient?.setRicherRole) throw new HttpError(503, '管理会计角色权限接口未配置')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      const role = stringField(payload, 'role') as RicherRole
      const status = stringField(payload, 'status') as RicherLocalStatus
      if (!(['admin', 'finance', 'sales'] as const).includes(role)) throw new HttpError(400, '管理会计角色无效')
      if (!(['active', 'inactive'] as const).includes(status)) throw new HttpError(400, '管理会计本地状态无效')
      return moduleAdminClient.setRicherRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role,
        status,
        reason: 'PassAuth 账号中心调整管理会计角色',
      })
    })
    response.json(result)
  })

  app.put('/api/passauth/accounts/:id/business-permissions/richer/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setRicherPagePermissions) throw new HttpError(503, '管理会计功能权限接口未配置')
      assertModulePermissionsEditable(account, '管理会计')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }
      return moduleAdminClient.setRicherPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.post('/api/passauth/accounts/:id/permission-debug/:moduleKey', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const launch = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (account.id === actor.id) throw new HttpError(400, '不能对当前登录管理员自己启动权限调试')

      const accessStatus = await moduleAccessStatusForModule(moduleKey, repository, moduleAdminClient, account, actor)
      if (!accessStatus.canOpen) {
        throw new HttpError(400, accessStatus.blockingReason ?? `${moduleLabel(moduleKey)} 入口条件未满足`)
      }

      const expiresAt = new Date(Date.now() + 1000 * 60 * 30).toISOString()
      const result = repository.createPermissionDebugSessionWithAudit({
        actorAccountId: actor.id,
        targetAccountId: account.id,
        moduleKey,
        expiresAt,
      }, {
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
      return { ...result, account }
    })

    response.cookie(permissionDebugCookieName(moduleKey), launch.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: permissionDebugCookiePath(moduleKey),
      maxAge: 1000 * 60 * 30,
    })
    response.json({
      debug: {
        actorAccountId: launch.session.actorAccountId,
        targetAccountId: launch.session.targetAccountId,
        moduleKey: launch.session.moduleKey,
        launchUrl: moduleLaunchUrl(moduleKey, launch.account.username),
        expiresAt: launch.session.expiresAt,
      },
    })
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    const enabled = booleanField(payload, 'enabled')
    const roleLabel = roleLabelField(payload, 'roleLabel')
    const grant = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (lockedAccount, actor) => {
      const profileSyncTarget = repository.getProfileSyncTarget(lockedAccount.id)
      if (!profileSyncTarget) throw new HttpError(404, '共享账号不存在')
      const account = profileSyncTarget.account
      const previousGrant = repository.getModuleGrant(account.id, moduleKey)

      if (previousGrant.enabled && !enabled && stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名后撤销模块访问')
      }

      if (enabled) {
        await ensureModuleProfile(moduleKey, moduleAdminClient, account, actor)
      }

      const effectiveRoleLabel = roleLabel === undefined ? (previousGrant.roleLabel ?? '') : roleLabel
      let committedGrant: ReturnType<PlatformRepository['setModuleGrantWithAudit']>
      try {
        committedGrant = repository.setModuleGrantWithAudit(
          account.id,
          moduleKey,
          enabled,
          roleLabel,
          { profile: profileSyncTarget.snapshot, previousGrant },
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_module_grant',
            moduleKey,
            detail: {
              username: account.username,
              enabled,
              roleLabel: effectiveRoleLabel,
            },
          },
        )
      } catch (error) {
        if (error instanceof PlatformCommitOutcomeUnknownError || !enabled) throw error

        const { ok: repairVerified, ...compensation } = await repairModuleProfilesToVerifiedCurrent(
          repository,
          moduleAdminClient,
          account.id,
          [moduleKey],
          actor,
        )
        const reconciliationRequired = !repairVerified
        const failureStatus = error instanceof AccountMutationConflictError ? 409 : 500
        const failureAudit = {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: reconciliationRequired
            ? 'sync_shared_account_profile_reconciliation_required'
            : 'sync_shared_account_profile_failed',
          moduleKey,
          detail: {
            attemptedModuleKeys: [moduleKey],
            ...compensation,
            failedModuleKey: null,
            failureStage: 'platform_transaction',
            errorCategory: reconciliationRequired
              ? 'reconciliation_required'
              : error instanceof AccountMutationConflictError
                ? 'concurrent_account_change'
                : 'platform_transaction',
            status: reconciliationRequired ? 503 : failureStatus,
          },
        }
        if (reconciliationRequired) {
          try {
            repository.recordAuditLog(failureAudit)
          } catch {
            emitProfileReconciliationEvent({
              actorAccountId: actor.id,
              targetAccountId: account.id,
              moduleKeys: [moduleKey],
              stage: 'platform_transaction',
              status: 503,
            })
          }
          throw new ProfileReconciliationRequiredError()
        }
        persistProfileFailureEvidence(repository, failureAudit, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          moduleKeys: [moduleKey],
          stage: 'platform_transaction',
          status: failureStatus,
        })
        throw error
      }

      if (enabled) {
        await finalizeCommittedModuleProfiles(
          repository,
          moduleAdminClient,
          account.id,
          [moduleKey],
          actor,
        )
      }
      return committedGrant
    })
    response.json({ grant })
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey/role-label', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const roleLabel = moduleRoleLabelPayload(request.body)
    const grant = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (lockedAccount, actor) => {
        const profileSyncTarget = repository.getProfileSyncTarget(lockedAccount.id)
        if (!profileSyncTarget) throw new HttpError(404, '共享账号不存在')

        const account = profileSyncTarget.account
        const previousGrant = repository.getModuleGrant(account.id, moduleKey)
        return repository.setModuleGrantWithAudit(
          account.id,
          moduleKey,
          previousGrant.enabled,
          roleLabel,
          { profile: profileSyncTarget.snapshot, previousGrant },
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_module_role_label',
            moduleKey,
            detail: {
              username: account.username,
              roleLabel,
            },
          },
        )
      },
    )

    response.json({ grant })
  })

  app.get('/internal/passauth/module-access/:moduleKey', async (request, response) => {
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

      if (!targetAccount.isPlatformAdmin && !targetGrant.enabled) {
        throw new HttpError(403, '目标账号模块访问未启用')
      }

      if (targetAccount.isPlatformAdmin && !targetGrant.enabled) {
        await ensureModuleProfile(moduleKey, moduleAdminClient, targetAccount, account)
      }

      response.json(platformModuleAccessResponse(targetAccount, targetGrant, moduleKey, {
        actor: permissionDebugAccount(account),
        target: permissionDebugAccount(targetAccount),
        moduleKey,
        expiresAt: debugSession.expiresAt,
      }))
      return
    }

    const grant = repository.getModuleGrant(account.id, moduleKey)

    if (!account.isPlatformAdmin && !grant.enabled) {
      throw new HttpError(403, '模块访问未启用')
    }

    if (account.isPlatformAdmin && !grant.enabled) {
      await ensureModuleProfile(moduleKey, moduleAdminClient, account, account)
    }

    response.json(platformModuleAccessResponse(account, grant, moduleKey))
  })

  app.get('/internal/passauth/module-users/:moduleKey', (request, response) => {
    requireInternalToken(request, internalToken)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const includePlatformAdmins = request.query.includePlatformAdmins === 'true'
    const accounts = repository.listAccounts()
      .filter((account) =>
        account.status === 'active' &&
        (
          (includePlatformAdmins && account.isPlatformAdmin) ||
          (!account.isPlatformAdmin && repository.getModuleGrant(account.id, moduleKey).enabled)
        ),
      )
      .map((account) => ({
        id: account.id,
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        ...(includePlatformAdmins ? { isPlatformAdmin: account.isPlatformAdmin } : {}),
      }))

    response.json({ accounts })
  })

  app.get('/internal/passauth/session-identity', (request, response) => {
    requireInternalToken(request, internalToken)
    const account = requireAccount(request as AuthenticatedRequest)
    response.json({
      identity: {
        authUserId: account.id,
        username: account.username,
        displayName: account.displayName.trim() || account.username,
        isPlatformAdmin: account.isPlatformAdmin,
        status: account.status,
      },
    })
  })

  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) {
      next(error)
      return
    }

    if (error instanceof InternalTokenRejectedError) {
      response.set(PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, '1')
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
      response.status(error.status).json({ message: moduleErrorMessage(error) })
      return
    }

    if (error instanceof LastActivePlatformAdminError) {
      response.status(400).json({ message: error.message })
      return
    }

    if (error instanceof AccountMutationConflictError) {
      response.status(409).json({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      return
    }

    if (error instanceof DuplicatePlatformUsernameError) {
      response.status(409).json({ message: '账号用户名已存在' })
      return
    }

    if (error instanceof ProfileReconciliationRequiredError) {
      response.status(503).json({
        message: error.message,
        ...(error.committed ? { committed: true, retryable: false } : {}),
      })
      return
    }

    if (error instanceof PlatformCommitOutcomeUnknownError) {
      response.status(500).json({
        message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformRepositoryUnavailableError) {
      response.status(503).json({
        message: 'PassAuth 数据服务暂不可用，请联系管理员检查服务状态',
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockTimeoutError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockReleaseError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        committed: error.committed,
        retryable: error.retryable,
      })
      return
    }

    if (error instanceof PlatformAdminOperationLockUnavailableError) {
      response.status(503).json({
        message: error.message,
        code: error.code,
        retryable: error.retryable,
      })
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
