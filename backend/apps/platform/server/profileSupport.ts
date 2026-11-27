import type { PlatformModuleAccessResponseDto } from '@trada/contracts/passauth'
import express from 'express'
import { randomBytes } from 'node:crypto'

import { getTradaApp } from '@trada/shared/appManifest'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { type ModuleKey } from '@trada/shared/moduleAccess'
import { evaluatePassword } from '@trada/shared/passwordPolicy'
import { TRADA_DEPLOY_BASE_PATHS, withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import { defaultStokaRoleForUsername, isPlainObject } from './accountFieldParsers.js'
import { type PlatformRepository, type ProfileSyncSnapshot } from './db/repository.js'
import { ModuleAdminHttpError, type ModuleAdminClient } from './moduleAdminClient.js'
import {
  emitProfileReconciliationEvent,
  HttpError,
  ModulePermissionResult,
  persistProfileFailureEvidence,
  ProfileReconciliationRequiredError,
} from './routeSupport.js'

export function statusFromError(error: unknown): number | null {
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

export function moduleErrorMessage(error: unknown) {
  const status = moduleErrorStatus(error)

  if (status === 401) return '模块服务认证失败'
  if (status === 403) return '模块服务拒绝访问'
  if (status === 404) return '模块服务接口不存在'
  if (status === 503) return '模块权限管理未配置'
  if (status === 504) return '模块服务请求超时'
  return '模块服务请求失败'
}

export function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

export function generateTemporaryPassword() {
  return `Aa1-${randomBytes(16).toString('base64url')}`
}

export function requireStrongPassword(password: string) {
  const evaluation = evaluatePassword(password)
  if (!evaluation.accepted) {
    const missing = evaluation.requirements
      .filter((requirement) => !requirement.met)
      .map((requirement) => requirement.label)
      .join('、')
    throw new HttpError(400, `密码还缺少：${missing}`)
  }
}

export async function modulePermissionResult<T>(request: () => Promise<T>): Promise<ModulePermissionResult<T>> {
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


function moduleLabel(moduleKey: ModuleKey) {
  return getTradaApp(moduleKey).label
}

export function permissionDebugCookiePath(moduleKey: ModuleKey) {
  return withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS[moduleKey])
}

export function moduleLaunchUrl(moduleKey: ModuleKey, username: string) {
  return `${permissionDebugCookiePath(moduleKey)}/?passauthDebug=${encodeURIComponent(username)}`
}

export function permissionDebugAccount(account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) {
  return {
    accountId: account.id,
    username: account.username,
    displayName: account.displayName.trim() || account.username,
  }
}

export function platformModuleAccessResponse(
  account: Pick<NonNullable<ReturnType<PlatformRepository['getAccountById']>>, 'id' | 'username' | 'displayName' | 'isPlatformAdmin'>,
  grant: { roleLabel?: string },
  moduleKey: ModuleKey,
  permissionDebug?: PlatformModuleAccessResponseDto['access']['permissionDebug'],
  subordinateAccountIds?: string[],
): PlatformModuleAccessResponseDto {
  return {
    access: {
      accountId: account.id,
      username: account.username,
      displayName: account.displayName.trim() || account.username,
      ...(grant.roleLabel ? { roleLabel: grant.roleLabel } : {}),
      isPlatformAdmin: account.isPlatformAdmin,
      moduleKey,
      ...(subordinateAccountIds && subordinateAccountIds.length > 0 ? { subordinateAccountIds } : {}),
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

export function modulePermissionContext(account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>) {
  return {
    targetIsPlatformAdmin: account.isPlatformAdmin,
  }
}

export function moduleMutationActorInput(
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

export function assertModulePermissionsEditable(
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

async function ensurePactaProfile(
  moduleAdminClient: ModuleAdminClient,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  if (!moduleAdminClient.provisionPactaProfile) {
    return
  }

  return moduleAdminClient.provisionPactaProfile(account.id, {
    ...moduleProfileProvisionInput(account, actor),
    defaultRole: account.isPlatformAdmin ? 'admin' : 'dispatcher',
    targetIsPlatformAdmin: account.isPlatformAdmin,
  })
}

type ModuleProfileStrategy = 'formdesk' | 'stoka' | 'seal' | 'richer' | 'pacta' | 'profileless'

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
  buttercheck: 'profileless',
  label: 'profileless',
  pacta: 'pacta',
} as const satisfies Record<ModuleKey, ModuleProfileStrategy>

export async function ensureModuleProfile(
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
    if (strategy === 'pacta') return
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

  if (strategy === 'pacta') {
    await ensurePactaProfile(moduleAdminClient, account, actor)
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

export async function provisionModuleProfileForRead(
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

export async function synchronizeEnabledModuleProfiles(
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

export async function repairModuleProfilesToVerifiedCurrent(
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

export async function finalizeCommittedModuleProfiles(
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
