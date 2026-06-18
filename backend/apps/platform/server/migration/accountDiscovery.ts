export const ACCOUNT_MIGRATION_MODULES = ['formdesk', 'stoka'] as const

export type AccountMigrationModule = (typeof ACCOUNT_MIGRATION_MODULES)[number]

export interface DiscoveredModuleAccount {
  profileId: string
  username: string
  passwordHash: string
}

export interface DiscoveredModuleAccountInput {
  profileId: string
  username: string
  passwordHash: string
}

export function createDiscoveredModuleAccount(input: DiscoveredModuleAccountInput): DiscoveredModuleAccount {
  return {
    profileId: input.profileId.trim(),
    username: input.username.trim(),
    passwordHash: input.passwordHash.trim(),
  }
}
