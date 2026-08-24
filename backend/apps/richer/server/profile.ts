import type { RicherPermissionOverrides } from './permissions.js'

export const RICHER_ROLES = ['admin', 'finance', 'sales'] as const
export const RICHER_PROFILE_STATUSES = ['active', 'inactive'] as const

export type RicherRole = (typeof RICHER_ROLES)[number]
export type RicherProfileStatus = (typeof RICHER_PROFILE_STATUSES)[number]

export type RicherProfile = {
  id: string
  authUserId: string
  displayName: string
  role: RicherRole
  status: RicherProfileStatus
  permissionOverrides: RicherPermissionOverrides
  createdAt: string
  updatedAt: string
}

export function isRicherRole(value: unknown): value is RicherRole {
  return typeof value === 'string' && (RICHER_ROLES as readonly string[]).includes(value)
}

export function effectiveRicherRole(profile: RicherProfile, isPlatformAdmin: boolean): RicherRole {
  return isPlatformAdmin ? 'admin' : profile.role
}
