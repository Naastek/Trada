import type { ModuleKey } from '@trada/shared/moduleAccess'
import type { AccountMigrationModule } from './accountDiscovery.js'

export interface RequiredCutoverPlatformAccount {
  id: string
  username: string
  passwordHash: string
}

export interface RequiredCutoverFormDeskUser {
  id: string
  username: string
  passwordHash: string
}

export interface RequiredCutoverStokaUser {
  id: string
  username: string
  passwordHash: string
  status: string
}

export interface CreateRequiredCutoverPlanInput {
  primaryAdminUsername: string
  legacyAdminUsername: string
  existingPlatformAccounts: readonly RequiredCutoverPlatformAccount[]
  formdeskUsers: readonly RequiredCutoverFormDeskUser[]
  stokaUsers: readonly RequiredCutoverStokaUser[]
}

export interface RequiredCutoverAccountPlan {
  username: string
  passwordHash: string
  status: 'active'
  isPlatformAdmin: boolean
  sources: Array<AccountMigrationModule>
}

export interface RequiredCutoverPasswordConflict {
  username: string
  sources: Array<AccountMigrationModule | 'platform'>
}

export interface RequiredCutoverProfileLink {
  username: string
  module: AccountMigrationModule
  profileId: string
}

export interface RequiredCutoverModuleGrant {
  username: string
  moduleKey: ModuleKey
  enabled: boolean
}

export interface RequiredCutoverPlan {
  accountsToUpsert: RequiredCutoverAccountPlan[]
  platformAccountsToDisable: string[]
  profileLinks: RequiredCutoverProfileLink[]
  moduleGrants: RequiredCutoverModuleGrant[]
  passwordConflicts: RequiredCutoverPasswordConflict[]
}

function normalizeUsername(username: string) {
  return username.trim()
}

function sortByUsername<T extends { username: string }>(items: T[]): T[] {
  return items.sort((first, second) => first.username.localeCompare(second.username))
}

function passwordCandidates(input: {
  existingAccount?: RequiredCutoverPlatformAccount
  formdeskUser?: RequiredCutoverFormDeskUser
  stokaUser?: RequiredCutoverStokaUser
}): Array<{ source: AccountMigrationModule | 'platform'; passwordHash: string }> {
  return [
    { source: 'formdesk' as const, passwordHash: input.formdeskUser?.passwordHash.trim() ?? '' },
    { source: 'stoka' as const, passwordHash: input.stokaUser?.passwordHash.trim() ?? '' },
    { source: 'platform' as const, passwordHash: input.existingAccount?.passwordHash.trim() ?? '' },
  ].filter((candidate) => candidate.passwordHash)
}

export function createRequiredCutoverPlan(input: CreateRequiredCutoverPlanInput): RequiredCutoverPlan {
  const primaryAdminUsername = normalizeUsername(input.primaryAdminUsername)
  const legacyAdminUsername = normalizeUsername(input.legacyAdminUsername)
  const existingByUsername = new Map<string, RequiredCutoverPlatformAccount>()
  const formdeskByUsername = new Map<string, RequiredCutoverFormDeskUser>()
  const stokaByUsername = new Map<string, RequiredCutoverStokaUser>()

  for (const account of input.existingPlatformAccounts) {
    const username = normalizeUsername(account.username)

    if (username && username !== legacyAdminUsername && account.passwordHash) {
      existingByUsername.set(username, { ...account, username })
    }
  }

  for (const user of input.formdeskUsers) {
    const username = normalizeUsername(user.username)
    if (username && user.passwordHash && username !== legacyAdminUsername) {
      formdeskByUsername.set(username, { ...user, username })
    }
  }

  for (const user of input.stokaUsers) {
    const username = normalizeUsername(user.username)
    if (username && user.passwordHash && user.status === 'active' && username !== legacyAdminUsername) {
      stokaByUsername.set(username, { ...user, username })
    }
  }

  const usernames = [...new Set([...formdeskByUsername.keys(), ...stokaByUsername.keys()])]
    .sort((first, second) => first.localeCompare(second))
  const accountsToUpsert: RequiredCutoverAccountPlan[] = []
  const profileLinks: RequiredCutoverProfileLink[] = []
  const moduleGrants: RequiredCutoverModuleGrant[] = []
  const passwordConflicts: RequiredCutoverPasswordConflict[] = []

  for (const username of usernames) {
    const existingAccount = existingByUsername.get(username)
    const formdeskUser = formdeskByUsername.get(username)
    const stokaUser = stokaByUsername.get(username)
    const sources: Array<AccountMigrationModule> = []
    const candidates = passwordCandidates({ existingAccount, formdeskUser, stokaUser })
    const passwordHashes = new Set(candidates.map((candidate) => candidate.passwordHash))

    if (formdeskUser) sources.push('formdesk')
    if (stokaUser) sources.push('stoka')

    if (passwordHashes.size > 1) {
      passwordConflicts.push({ username, sources: candidates.map((candidate) => candidate.source) })
      continue
    }

    accountsToUpsert.push({
      username,
      passwordHash: candidates[0]?.passwordHash ?? '',
      status: 'active',
      isPlatformAdmin: username === primaryAdminUsername,
      sources,
    })

    moduleGrants.push(
      { username, moduleKey: 'formdesk', enabled: Boolean(formdeskUser) },
      { username, moduleKey: 'stoka', enabled: Boolean(stokaUser) },
    )

    if (formdeskUser) {
      profileLinks.push({ username, module: 'formdesk', profileId: formdeskUser.id })
    }

    if (stokaUser) {
      profileLinks.push({ username, module: 'stoka', profileId: stokaUser.id })
    }
  }

  return {
    accountsToUpsert,
    platformAccountsToDisable: sortByUsername(
      input.existingPlatformAccounts
        .map((account) => ({ ...account, username: normalizeUsername(account.username) }))
        .filter((account) => account.username === legacyAdminUsername && account.username !== primaryAdminUsername),
    ).map((account) => account.username),
    profileLinks,
    moduleGrants,
    passwordConflicts,
  }
}
