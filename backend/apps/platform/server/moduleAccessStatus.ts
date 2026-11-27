import { getTradaApp } from '@trada/shared/appManifest'
import type { ModuleKey } from '@trada/shared/moduleAccess'

import type { PlatformAccountStatus, PlatformRepository } from './db/repository.js'
import { ModuleAdminHttpError, type ModuleAdminClient } from './moduleAdminClient.js'

type Account = NonNullable<ReturnType<PlatformRepository['getAccountById']>>
type ModuleAccessLocalStatus = 'active' | 'inactive' | null

export interface ModuleAccessStatus {
  moduleKey: ModuleKey
  grantEnabled: boolean
  profileLinked: boolean
  localStatus: ModuleAccessLocalStatus
  canOpen: boolean
  blockingReason: string | null
}

type ModulePermissionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; message: string; category: string } }

type ProvisionProfileForRead = (
  moduleKey: Extract<ModuleKey, 'formdesk' | 'stoka' | 'seal' | 'richer' | 'pacta'>,
  accountId: string,
  actor: Account,
) => Promise<Account>

function accessStatus(input: {
  accountStatus: PlatformAccountStatus
  moduleKey: ModuleKey
  grantEnabled: boolean
  profileLinked: boolean
  localStatus: ModuleAccessLocalStatus
  moduleErrorMessage?: string
}): ModuleAccessStatus {
  const label = getTradaApp(input.moduleKey).label
  const blockingReason =
    input.accountStatus === 'disabled'
      ? '共享账号已停用'
      : !input.grantEnabled
        ? `${label} 共享访问开关未打开`
        : input.moduleErrorMessage
          ? input.moduleErrorMessage
          : !input.profileLinked
            ? `${label} 模块资料未初始化`
            : input.localStatus === 'inactive'
              ? `${label} 本地状态停用，模块仍不可进入`
              : null

  return {
    moduleKey: input.moduleKey,
    grantEnabled: input.grantEnabled,
    profileLinked: input.profileLinked,
    localStatus: input.localStatus,
    canOpen: blockingReason === null,
    blockingReason,
  }
}

async function permissionResult<T>(request: () => Promise<T>): Promise<ModulePermissionResult<T>> {
  try {
    return { ok: true, data: await request() }
  } catch (error) {
    // The caller's reconciliation coordinator deliberately turns this into a
    // request failure rather than an individual module-status warning.
    if (error instanceof Error && error.name === 'ProfileReconciliationRequiredError') throw error
    const status = error instanceof ModuleAdminHttpError ? error.status : 502
    const message = error instanceof Error ? error.message : '模块权限接口请求失败'
    return { ok: false, error: { status, message, category: status === 503 ? 'unavailable' : 'request_failed' } }
  }
}

function grantEnabled(repository: PlatformRepository, account: Account, moduleKey: ModuleKey) {
  return (account.status === 'active' && account.isPlatformAdmin) || repository.getModuleGrant(account.id, moduleKey).enabled
}

export function createModuleAccessStatusResolver(input: {
  repository: PlatformRepository
  moduleAdminClient: ModuleAdminClient | null
  provisionProfileForRead: ProvisionProfileForRead
}) {
  const { repository, moduleAdminClient, provisionProfileForRead } = input

  async function profiledStatus(
    moduleKey: Extract<ModuleKey, 'formdesk' | 'stoka' | 'seal' | 'richer' | 'pacta'>,
    account: Account,
    actor: Account,
  ): Promise<ModuleAccessStatus> {
    let currentAccount = account
    let enabled = grantEnabled(repository, account, moduleKey)
    const labels = { formdesk: 'FormDesk', stoka: 'Stoka', seal: 'Seal', richer: '管理会计', pacta: 'Pacta' }

    if (!moduleAdminClient) {
      return accessStatus({
        accountStatus: account.status,
        moduleKey,
        grantEnabled: enabled,
        profileLinked: false,
        localStatus: null,
        moduleErrorMessage: `${labels[moduleKey]} 模块权限管理未配置`,
      })
    }

    const provisioners = {
      formdesk: moduleAdminClient.provisionFormDeskProfile,
      stoka: moduleAdminClient.provisionStokaProfile,
      seal: moduleAdminClient.provisionSealProfile,
      richer: moduleAdminClient.provisionRicherProfile,
      pacta: moduleAdminClient.provisionPactaProfile,
    }
    if (account.status === 'active' && enabled && provisioners[moduleKey]) {
      const provisioned = await permissionResult(() => provisionProfileForRead(moduleKey, account.id, actor))
      if (!provisioned.ok) {
        return accessStatus({ accountStatus: account.status, moduleKey, grantEnabled: enabled, profileLinked: false, localStatus: null, moduleErrorMessage: provisioned.error.message })
      }
      currentAccount = provisioned.data
      enabled = grantEnabled(repository, currentAccount, moduleKey)
    }

    const profile = await permissionResult(async () => {
      if (moduleKey === 'formdesk') return moduleAdminClient.getFormDeskProfile
        ? moduleAdminClient.getFormDeskProfile(currentAccount.id)
        : moduleAdminClient.getFormDeskPermissions(currentAccount.id).then((permissions) => permissions.profile)
      if (moduleKey === 'stoka') return moduleAdminClient.getStokaProfile
        ? moduleAdminClient.getStokaProfile(currentAccount.id)
        : moduleAdminClient.getStokaPermissions(currentAccount.id).then((permissions) => permissions.profile)
      if (moduleKey === 'seal') return moduleAdminClient.getSealProfile
        ? moduleAdminClient.getSealProfile(currentAccount.id)
        : moduleAdminClient.getSealPermissions
          ? moduleAdminClient.getSealPermissions(currentAccount.id).then((permissions) => permissions.profile)
          : Promise.reject(new ModuleAdminHttpError(503, 'Seal profile 查询接口未配置'))
      if (moduleKey === 'pacta') return moduleAdminClient.getPactaProfile
        ? moduleAdminClient.getPactaProfile(currentAccount.id, { targetIsPlatformAdmin: currentAccount.isPlatformAdmin })
        : moduleAdminClient.getPactaPermissions
          ? moduleAdminClient.getPactaPermissions(currentAccount.id, { targetIsPlatformAdmin: currentAccount.isPlatformAdmin }).then((permissions) => permissions.profile)
          : Promise.reject(new ModuleAdminHttpError(503, 'Pacta profile 查询接口未配置'))
      return moduleAdminClient.getRicherProfile
        ? moduleAdminClient.getRicherProfile(currentAccount.id, { targetIsPlatformAdmin: currentAccount.isPlatformAdmin })
        : moduleAdminClient.getRicherPermissions
          ? moduleAdminClient.getRicherPermissions(currentAccount.id, { targetIsPlatformAdmin: currentAccount.isPlatformAdmin }).then((permissions) => permissions.profile)
          : Promise.reject(new ModuleAdminHttpError(503, '管理会计 profile 查询接口未配置'))
    })
    if (!profile.ok) {
      return accessStatus({ accountStatus: currentAccount.status, moduleKey, grantEnabled: enabled, profileLinked: false, localStatus: null, moduleErrorMessage: profile.error.message })
    }

    const data = profile.data
    const localStatus = !data ? null
      : moduleKey === 'formdesk' || moduleKey === 'pacta' ? 'active'
        : moduleKey === 'seal' && currentAccount.isPlatformAdmin ? 'active'
          : 'status' in data && data.status === 'inactive' ? 'inactive' : 'active'
    return accessStatus({ accountStatus: currentAccount.status, moduleKey, grantEnabled: enabled, profileLinked: Boolean(data), localStatus })
  }

  return async function moduleAccessStatusForModule(moduleKey: ModuleKey, account: Account, actor: Account): Promise<ModuleAccessStatus> {
    if (moduleKey === 'expenses' || moduleKey === 'calculator' || moduleKey === 'folio' || moduleKey === 'buttercheck' || moduleKey === 'label') {
      return accessStatus({
        accountStatus: account.status,
        moduleKey,
        grantEnabled: grantEnabled(repository, account, moduleKey),
        profileLinked: true,
        localStatus: 'active',
      })
    }
    if (moduleKey === 'pacta' && !moduleAdminClient?.getPactaProfile && !moduleAdminClient?.getPactaPermissions) {
      return accessStatus({
        accountStatus: account.status,
        moduleKey,
        grantEnabled: grantEnabled(repository, account, moduleKey),
        profileLinked: true,
        localStatus: 'active',
      })
    }
    return profiledStatus(moduleKey, account, actor)
  }
}
