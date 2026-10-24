import type { PlatformRepository } from './db/repositoryModels.js'
import { toPublicAccount } from './db/publicAccount.js'
import type { ModuleAdminClient } from './moduleAdminClient.js'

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
