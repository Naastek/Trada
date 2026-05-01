import type { AccountMigrationModule, DiscoveredModuleAccount } from './accountDiscovery.js'

export interface AccountMigrationDryRun {
  createAccounts: Array<{ username: string; sources: string[] }>
  linkProfiles: Array<{ username: string; module: AccountMigrationModule; profileId: string }>
  passwordConflicts: Array<{ username: string; sources: string[] }>
  unlinkedProfiles: Array<{ module: AccountMigrationModule; profileId: string; reason: string }>
}

export interface ExistingPlatformAccount {
  username: string
  passwordHash: string
}

export interface CreateAccountMigrationDryRunInput {
  formdeskProfiles: readonly DiscoveredModuleAccount[]
  stokaProfiles: readonly DiscoveredModuleAccount[]
  existingAccounts?: readonly ExistingPlatformAccount[]
}

export interface ApplyAccountMigrationInput {
  latestDryRun: AccountMigrationDryRun | null | undefined
  operatorConfirmation: string
  formdeskSqliteBackupPath: string
  stokaPostgresBackupIdentifier: string
}

export interface AccountMigrationApplyResult {
  ok: true
  appliedAt: string
  createAccounts: AccountMigrationDryRun['createAccounts']
  linkProfiles: AccountMigrationDryRun['linkProfiles']
}

export const ACCOUNT_MIGRATION_CONFIRMATION_TEXT = '确认迁移'

interface ProfileCandidate {
  module: AccountMigrationModule
  profileId: string
  username: string
  passwordHash: string
}

function collectProfiles(input: CreateAccountMigrationDryRunInput): ProfileCandidate[] {
  return [
    ...input.formdeskProfiles.map((profile) => ({ ...profile, module: 'formdesk' as const })),
    ...input.stokaProfiles.map((profile) => ({ ...profile, module: 'stoka' as const })),
  ]
}

function uniqueSources(profiles: readonly ProfileCandidate[]): string[] {
  const sources = new Set<string>()

  for (const module of ['formdesk', 'stoka'] as const) {
    if (profiles.some((profile) => profile.module === module)) {
      sources.add(module)
    }
  }

  return [...sources]
}

function sourcesForUsername(profiles: readonly ProfileCandidate[], existingAccount: ExistingPlatformAccount | undefined): string[] {
  return existingAccount ? ['platform', ...uniqueSources(profiles)] : uniqueSources(profiles)
}

function profileSortKey(profile: Pick<ProfileCandidate, 'module' | 'profileId'>): string {
  const moduleOrder = profile.module === 'formdesk' ? '0' : '1'

  return `${moduleOrder}:${profile.profileId}`
}

function unlinkedProfileSortKey(profile: AccountMigrationDryRun['unlinkedProfiles'][number]): string {
  return `${profileSortKey(profile)}:${profile.reason}`
}

export function createAccountMigrationDryRun(input: CreateAccountMigrationDryRunInput): AccountMigrationDryRun {
  const result: AccountMigrationDryRun = {
    createAccounts: [],
    linkProfiles: [],
    passwordConflicts: [],
    unlinkedProfiles: [],
  }
  const existingAccountsByUsername = new Map<string, ExistingPlatformAccount>()
  const profilesByUsername = new Map<string, ProfileCandidate[]>()

  for (const account of input.existingAccounts ?? []) {
    const username = account.username.trim()
    const passwordHash = account.passwordHash.trim()

    if (username && passwordHash) {
      existingAccountsByUsername.set(username, { username, passwordHash })
    }
  }

  for (const profile of collectProfiles(input)) {
    if (!profile.profileId) {
      result.unlinkedProfiles.push({ module: profile.module, profileId: '', reason: 'missing-profile-id' })
      continue
    }

    if (!profile.username) {
      result.unlinkedProfiles.push({ module: profile.module, profileId: profile.profileId, reason: 'missing-username' })
      continue
    }

    if (!profile.passwordHash) {
      result.unlinkedProfiles.push({
        module: profile.module,
        profileId: profile.profileId,
        reason: 'missing-password-hash',
      })
      continue
    }

    const profiles = profilesByUsername.get(profile.username) ?? []
    profiles.push(profile)
    profilesByUsername.set(profile.username, profiles)
  }

  const usernames = [...profilesByUsername.keys()].sort((first, second) => first.localeCompare(second))

  for (const username of usernames) {
    const profiles = profilesByUsername.get(username) ?? []
    const existingAccount = existingAccountsByUsername.get(username)
    const passwordHashes = new Set(profiles.map((profile) => profile.passwordHash))
    const sources = sourcesForUsername(profiles, existingAccount)

    if (existingAccount) {
      passwordHashes.add(existingAccount.passwordHash)
    }

    if (passwordHashes.size > 1) {
      result.passwordConflicts.push({ username, sources })
      result.unlinkedProfiles.push(
        ...[...profiles]
          .sort((first, second) => profileSortKey(first).localeCompare(profileSortKey(second)))
          .map((profile) => ({ module: profile.module, profileId: profile.profileId, reason: 'password-conflict' })),
      )
      continue
    }

    if (!existingAccount) {
      result.createAccounts.push({ username, sources })
    }

    result.linkProfiles.push(
      ...[...profiles]
        .sort((first, second) => profileSortKey(first).localeCompare(profileSortKey(second)))
        .map((profile) => ({ username, module: profile.module, profileId: profile.profileId })),
    )
  }

  result.unlinkedProfiles.sort((first, second) => unlinkedProfileSortKey(first).localeCompare(unlinkedProfileSortKey(second)))

  return result
}

export function applyAccountMigrationDryRun(input: ApplyAccountMigrationInput): AccountMigrationApplyResult {
  if (!input.latestDryRun) {
    throw new Error('Cannot apply account migration without a latest dry-run result')
  }

  if (input.operatorConfirmation !== ACCOUNT_MIGRATION_CONFIRMATION_TEXT) {
    throw new Error(`Operator confirmation must be exactly ${ACCOUNT_MIGRATION_CONFIRMATION_TEXT}`)
  }

  if (!input.formdeskSqliteBackupPath.trim()) {
    throw new Error('FormDesk SQLite backup path is required before account migration apply')
  }

  if (!input.stokaPostgresBackupIdentifier.trim()) {
    throw new Error('Stoka PostgreSQL backup identifier is required before account migration apply')
  }

  if (input.latestDryRun.passwordConflicts.length > 0) {
    throw new Error('Cannot apply account migration because latest dry-run has unresolved password conflicts')
  }

  return {
    ok: true,
    appliedAt: new Date().toISOString(),
    createAccounts: input.latestDryRun.createAccounts,
    linkProfiles: input.latestDryRun.linkProfiles,
  }
}
