import express from 'express'

import { READ_ONLY_PREVIEW_COOKIE, type ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import { createRepositoryLoginRateLimiter, } from './auth/loginRateLimiter.js'
import type { AuthenticatedRequest, CreateAppOptions } from './createAppTypes.js'
import { PLATFORM_SESSION_IDLE_TIMEOUT_MS, type PlatformRepository } from './db/repository.js'
import { TRUSTED_DEVICE_IDLE_TIMEOUT_MS } from './db/repositorySessionConstants.js'
import { createModuleAccessStatusResolver } from './moduleAccessStatus.js'
import { createOnlinePresenceTracker, ONLINE_PRESENCE_TTL_MS } from './onlinePresence.js'
import { permissionDebugAccount, provisionModuleProfileForRead } from './profileSupport.js'
import { HttpError, normalizeOrigin, parseCookies } from './routeSupport.js'

export function createAppContext(repository: PlatformRepository, options: CreateAppOptions) {
  const sessionCookieName = options.sessionCookieName ?? 'passauth_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false
  const internalToken = options.internalToken ?? 'dev-internal-token'
  const moduleAdminClient = options.moduleAdminClient ?? null
  // Read-time profile repair remains in this app's reconciliation coordinator; this
  // resolver only owns the module-specific access-status strategy.
  const resolveModuleAccessStatus = createModuleAccessStatusResolver({
    repository,
    moduleAdminClient,
    provisionProfileForRead: (moduleKey, accountId, actor) =>
      provisionModuleProfileForRead(repository, moduleAdminClient!, moduleKey, accountId, actor),
  })
  const accountMutationQueues = new Map<string, Promise<void>>()
  const loginRateLimiter = options.loginRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'ip-account')
  const loginIpRateLimiter = options.loginIpRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'ip')
  const loginAccountRateLimiter = options.loginAccountRateLimiter ?? createRepositoryLoginRateLimiter(repository, 'account')
  const presenceNow = options.onlinePresenceNow ?? (() => Date.now())
  const presenceTtlMs = options.onlinePresenceTtlMs ?? ONLINE_PRESENCE_TTL_MS
  const onlinePresence = createOnlinePresenceTracker({
    ttlMs: presenceTtlMs,
    leaveGraceMs: options.onlinePresenceLeaveGraceMs,
    now: presenceNow,
    onTouchLastOnline: (event) => {
      repository.touchAccountLastOnlineAt(event.accountId, event.lastOnlineAtIso, {
        sessionTokenHash: event.sessionTokenHash,
        deviceName: event.deviceName,
        userAgent: event.userAgent,
        clientIp: event.clientIp,
      })
    },
  })
  // Warm up recently active accounts (within TTL) on restart so deployments never wipe online presence.
  const currentPresenceNowMs = presenceNow()
  const warmupSinceIso = new Date(currentPresenceNowMs - presenceTtlMs).toISOString()
  onlinePresence.warmup(
    repository
      .listRecentlyOnlineAccounts(warmupSinceIso, new Date(currentPresenceNowMs).toISOString())
      .map((item) => ({
        accountId: item.id,
        sessionTokenHash: item.sessionTokenHash,
        lastSeenAtMs: Date.parse(item.lastOnlineAt),
      }))
      .filter((item) => Number.isFinite(item.lastSeenAtMs)),
  )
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

  function setSessionCookie(response: express.Response, token: string, trusted = false) {
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: trusted ? TRUSTED_DEVICE_IDLE_TIMEOUT_MS : PLATFORM_SESSION_IDLE_TIMEOUT_MS,
    })
  }
  function previewContext(request: express.Request): ReadOnlyPreviewContext | null {
    const auth = request as AuthenticatedRequest
    if (auth.readonlyPreview) return auth.readonlyPreview
    const token = parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]
    if (!token) return null
    const session = repository.readonlyPreview().resolve(token, auth.sessionToken ?? '')
    const actor = auth.currentAccount
    const target = session && repository.getAccountById(session.targetAccountId)
    if (!session || !actor?.isPlatformAdmin || !target) throw new HttpError(403, '只读模拟会话已失效，请退出模拟')
    return { id: session.id, actor: { ...permissionDebugAccount(actor), isPlatformAdmin: true },
      target: permissionDebugAccount(target), readOnly: true, expiresAt: session.expiresAt }
  }

  return { repository, options, sessionCookieName, sessionCookiePath, secureSessionCookie, internalToken, moduleAdminClient, resolveModuleAccessStatus, loginRateLimiter, loginIpRateLimiter, loginAccountRateLimiter, onlinePresence, allowedMutationOrigins, moduleConnectionDiagnostics, serializeAccountMutation, serializeAccountMutations, serializePlatformAdminOperation, serializeExistingAdminAccountMutation, freshPlatformAdmin, setSessionCookie, previewContext }
}
export type AppContext = ReturnType<typeof createAppContext>
