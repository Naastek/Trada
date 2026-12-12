import type { FeishuIdentityStore } from '@trada/feishu-identity/store'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'
import type { PlatformAccount, PlatformRepository, PlatformRoleTemplate } from './db/repositoryModels.js'
import { toPublicAccount } from './db/publicAccount.js'
import type { ModuleAdminClient } from './moduleAdminClient.js'
import type { OnlinePresenceTracker } from './onlinePresence.js'

export async function accountDisplayName(
  moduleAdminClient: ModuleAdminClient | null,
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>,
) {
  const platformDisplayName = account.displayName.trim()

  if (platformDisplayName && platformDisplayName !== account.username) return platformDisplayName
  if (!moduleAdminClient?.getAccountDisplayName) return platformDisplayName || account.username

  try {
    return (await moduleAdminClient.getAccountDisplayName(account.id))?.trim() || platformDisplayName || account.username
  } catch {
    return platformDisplayName || account.username
  }
}

export async function toCurrentAccount(
  repository: PlatformRepository,
  moduleAdminClient: ModuleAdminClient | null,
  account: ReturnType<PlatformRepository['getAccountById']>,
) {
  if (!account) return null
  return {
    ...toPublicAccount(account),
    displayName: await accountDisplayName(moduleAdminClient, account),
    grants: repository.listModuleGrants(account.id),
  }
}

export function computeTemplateGrantOverrides(
  account: { isPlatformAdmin: boolean; status: string; roleTemplateId: string | null },
  grants: readonly ModuleGrant[],
  templateById: ReadonlyMap<string, Pick<PlatformRoleTemplate, 'name' | 'moduleKeys'>>,
): { extraModules: ModuleKey[]; missingModules: ModuleKey[] } {
  if (account.isPlatformAdmin || account.status === 'disabled' || !account.roleTemplateId) {
    return { extraModules: [], missingModules: [] }
  }
  const template = templateById.get(account.roleTemplateId)
  if (!template) {
    return { extraModules: [], missingModules: [] }
  }
  const templateSet = new Set<ModuleKey>(template.moduleKeys)
  const enabledSet = new Set<ModuleKey>(grants.filter((grant) => grant.enabled).map((grant) => grant.moduleKey))
  const extraModules = grants
    .filter((grant) => grant.enabled && !templateSet.has(grant.moduleKey))
    .map((grant) => grant.moduleKey)
  const missingModules = template.moduleKeys.filter((moduleKey) => !enabledSet.has(moduleKey))
  return { extraModules, missingModules }
}

export interface AccountSummaryDeps {
  repository: PlatformRepository
  moduleAdminClient: ModuleAdminClient | null
  onlinePresence: OnlinePresenceTracker
  feishuIdentity?: FeishuIdentityStore
}

export interface AccountSummaryPrecomputed {
  onlineAccountIds?: ReadonlySet<string>
  templateById?: ReadonlyMap<string, Pick<PlatformRoleTemplate, 'name' | 'moduleKeys'>>
  grantsByAccountId?: ReadonlyMap<string, ModuleGrant[]>
}

export async function toAccountSummary(
  deps: AccountSummaryDeps,
  account: PlatformAccount,
  precomputed?: AccountSummaryPrecomputed,
) {
  const onlineAccountIds = precomputed?.onlineAccountIds ?? new Set(
    deps.onlinePresence
      .listOnlineUsers((accountId) => deps.repository.getAccountById(accountId))
      .users.map((user) => user.id),
  )
  const templateById = precomputed?.templateById ?? new Map(
    deps.repository.listRoleTemplates().map((template) => [template.id, template] as const),
  )
  const grants = precomputed?.grantsByAccountId?.get(account.id) ?? deps.repository.listModuleGrants(account.id)
  const template = account.roleTemplateId ? templateById.get(account.roleTemplateId) ?? null : null
  const feishuBound = deps.feishuIdentity
    ? deps.feishuIdentity.list(account.id).some((item) => item.status === 'active')
    : false

  return {
    ...toPublicAccount(account),
    isOnline: account.status === 'active' && onlineAccountIds.has(account.id),
    feishuBound,
    roleTemplateName: template?.name ?? null,
    templateGrantOverrides: computeTemplateGrantOverrides(account, grants, templateById),
    displayName: await accountDisplayName(deps.moduleAdminClient, account),
    grants,
  }
}
