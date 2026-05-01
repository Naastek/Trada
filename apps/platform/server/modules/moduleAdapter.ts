import type { ModuleKey } from '@trada/shared/moduleAccess'

export type ModuleAdapterResult<TProfile> =
  | {
      available: true
      profile: TProfile
    }
  | {
      available: false
      status: number
      message: string
    }

export interface FormDeskModuleProfile {
  authUserId: string
  id?: string
  username: string
  name?: string
  displayName?: string
  phone?: string
  signatureImage?: string
  customerIds?: string[]
  updatedAt?: string
}

export interface StokaModuleProfile {
  authUserId: string
  id?: string
  username: string
  displayName?: string
  role?: string
  status?: string
  modulePermissions?: {
    mode: 'role-only'
    role: string
  }
  updatedAt?: string
}

export interface FormDeskModuleAdapter {
  moduleKey: 'formdesk'
  getProfile(authUserId: string): Promise<ModuleAdapterResult<FormDeskModuleProfile>>
  updateProfile(
    authUserId: string,
    input: {
      displayName?: string
      name?: string
      phone?: string
      signatureImage?: string
      actorAuthUserId?: string
    },
  ): Promise<ModuleAdapterResult<FormDeskModuleProfile>>
  updateCustomerPermissions(
    authUserId: string,
    input: { customerIds: string[]; actorAuthUserId?: string },
  ): Promise<ModuleAdapterResult<FormDeskModuleProfile>>
}

export interface StokaModuleAdapter {
  moduleKey: 'stoka'
  getProfile(authUserId: string): Promise<ModuleAdapterResult<StokaModuleProfile>>
  updateRole(
    authUserId: string,
    input: {
      role: string
      displayName?: string
      status?: string
      actorAuthUserId?: string
    },
  ): Promise<ModuleAdapterResult<StokaModuleProfile>>
  updateModulePermissions(
    authUserId: string,
    input: {
      role: string
      actorAuthUserId?: string
    },
  ): Promise<ModuleAdapterResult<StokaModuleProfile>>
}

export type ModuleAdapters = Partial<{
  formdesk: FormDeskModuleAdapter
  stoka: StokaModuleAdapter
}>

export function unavailableModule(moduleKey: ModuleKey): ModuleAdapterResult<never> {
  return {
    available: false,
    status: 503,
    message: `${moduleKey} adapter is not configured`,
  }
}
