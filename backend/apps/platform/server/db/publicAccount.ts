import type { PlatformAccount, PublicPlatformAccount } from './repositoryModels.js'

/** Project only the reviewed account fields into browser responses. */
export function toPublicAccount(account: PlatformAccount): PublicPlatformAccount {
  return {
    id: account.id,
    username: account.username,
    displayName: account.displayName.trim() || account.username,
    ...(account.platformRoleLabel ? { platformRoleLabel: account.platformRoleLabel } : {}),
    status: account.status,
    isPlatformAdmin: account.isPlatformAdmin,
    mustChangePassword: account.mustChangePassword,
    managerAccountId: account.managerAccountId,
    roleTemplateId: account.roleTemplateId,
    inOrgTree: account.inOrgTree,
    lastLoginAt: account.lastLoginAt,
    lastActiveAt: account.lastActiveAt,
    lastLoginDevice: account.lastLoginDevice,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  }
}
