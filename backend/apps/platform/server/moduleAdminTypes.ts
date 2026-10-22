import type { ModuleKey } from '@trada/shared/moduleAccess'

export interface FormDeskCustomerPermissionOption {
  id: string
  name: string
  shortName: string
  status: string
}

export interface FormDeskPermissionProfile {
  authUserId: string
  id: string
  username: string
  displayName: string
  role?: 'admin' | 'user'
  customerIds: string[]
  updatedAt: unknown
}

export type FormDeskRole = 'admin' | 'user'
export type StokaRole = 'admin' | 'planner' | 'sales_assistant' | 'key_account' | 'upstream_china' | 'upstream_singapore' | 'dashboard_viewer'
export type StokaLocalStatus = 'active' | 'inactive'
export type RicherRole = 'admin' | 'finance' | 'sales'
export type RicherLocalStatus = 'active' | 'inactive'

export interface StokaCustomerPermissionOption {
  id: string
  name: string
  status: string
}

export interface StokaRolePermissionItem {
  label: string
  access: string
}

export interface StokaRolePermissionSet {
  role: StokaRole
  label: string
  permissions: StokaRolePermissionItem[]
}

export interface StokaPermissionProfile {
  authUserId: string
  id: string
  username: string
  displayName: string
  role: StokaRole
  status: string
  defaultManagedCustomerIds: string[]
  customerScope?: {
    restricted: boolean
    customerIds: string[]
  }
  modulePermissions: {
    mode: 'role-only' | 'role-overrides'
    role: StokaRole
    locked?: boolean
    permissions: StokaRolePermissionItem[]
    defaultPermissionKeys?: string[]
    overrides?: {
      allow: string[]
      deny: string[]
    }
    effectivePermissionKeys?: string[]
  }
  updatedAt: unknown
}

export interface SealPermissionProfile {
  authUserId: string
  username: string
  displayName: string
  role?: string
  status: 'active' | 'inactive'
  createdAt: unknown
  updatedAt: unknown
}

export type SealLocalStatus = 'active' | 'inactive'

export interface RicherPermissionProfile {
  authUserId: string
  id: string
  displayName: string
  role: RicherRole
  status: RicherLocalStatus
  createdAt: unknown
  updatedAt: unknown
}

export interface RicherRolePermissionDefault {
  role: RicherRole
  label: string
  defaultPermissionKeys: string[]
}

export interface ModuleRolePermissionDefault<Role extends string = string> {
  role: Role
  label: string
  defaultPermissionKeys: string[]
}

export interface ModulePermissionContext {
  targetIsPlatformAdmin: boolean
}

export interface ModulePagePermissionItem {
  key: string
  label: string
  group: string
  overrideable?: boolean
  overrideReason?: string
}

export interface ModulePagePermissionState<Role extends string = string> {
  catalog: ModulePagePermissionItem[]
  role: Role
  roleLabel: string
  roleDefaultPermissionKeys: string[]
  overrides: {
    allow: string[]
    deny: string[]
  }
  effectivePermissionKeys: string[]
  locked: boolean
}

export interface ModuleCustomerScopeState {
  customerIds: string[]
  locked: boolean
}

export interface ModuleBusinessPermissions {
  formdesk: {
    profile: FormDeskPermissionProfile | null
    customers: FormDeskCustomerPermissionOption[]
    pagePermissions?: ModulePagePermissionState<FormDeskRole>
    rolePermissionDefaults?: ModuleRolePermissionDefault<FormDeskRole>[]
  }
  stoka: {
    profile: StokaPermissionProfile | null
    rolePermissions: StokaRolePermissionSet[]
    customers: StokaCustomerPermissionOption[]
    customerScope?: ModuleCustomerScopeState
    pagePermissions?: ModulePagePermissionState<StokaRole>
    rolePermissionDefaults?: ModuleRolePermissionDefault<StokaRole>[]
  }
  seal: {
    profile: SealPermissionProfile | null
    pagePermissions?: ModulePagePermissionState
    rolePermissionDefaults?: ModuleRolePermissionDefault[]
    note?: string
  }
  richer: {
    profile: RicherPermissionProfile | null
    effectiveRole?: RicherRole
    pagePermissions?: ModulePagePermissionState<RicherRole>
    rolePermissionDefaults?: RicherRolePermissionDefault[]
    note?: string
  }
}

export type ModuleConnectionStatus =
  | 'ok'
  | 'unconfigured'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'module_error'
  | 'connection'

export interface SanitizedModuleBaseUrl {
  origin: string
  path: string
}

export interface ModuleConnectionDiagnostic {
  moduleKey: ModuleKey
  label: string
  configured: boolean
  baseUrl: SanitizedModuleBaseUrl | null
  status: ModuleConnectionStatus
  errorCategory: Exclude<ModuleConnectionStatus, 'ok'> | null
  message: string
  checkedAt: string
}

export interface FormDeskCustomerPermissionUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface FormDeskRoleUpdateInput {
  role: FormDeskRole
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface PagePermissionOverrideUpdateInput {
  allowKeys: string[]
  denyKeys: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface StokaCustomerScopeUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface StokaDefaultManagedCustomersUpdateInput {
  customerIds: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export interface ModuleProfileProvisionInput {
  username: string
  displayName: string
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
}

export interface StokaProfileProvisionInput extends ModuleProfileProvisionInput {
  defaultRole: StokaRole
}

export interface RicherProfileProvisionInput extends ModuleProfileProvisionInput {
  defaultRole: RicherRole
  targetIsPlatformAdmin: boolean
}

export interface ModuleAdminClient {
  getAccountDisplayName?(authUserId: string): Promise<string | null>
  getFormDeskProfile?(authUserId: string): Promise<FormDeskPermissionProfile | null>
  provisionFormDeskProfile?(
    authUserId: string,
    input: ModuleProfileProvisionInput,
  ): Promise<FormDeskPermissionProfile>
  getFormDeskPermissions(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['formdesk']>
  setFormDeskCustomerPermissions(
    authUserId: string,
    input: FormDeskCustomerPermissionUpdateInput,
  ): Promise<FormDeskPermissionProfile>
  setFormDeskRole?(
    authUserId: string,
    input: FormDeskRoleUpdateInput,
  ): Promise<{ profile: FormDeskPermissionProfile; pagePermissions?: ModulePagePermissionState<FormDeskRole> }>
  setFormDeskPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<FormDeskRole> }>
  getStokaProfile?(authUserId: string): Promise<StokaPermissionProfile | null>
  provisionStokaProfile?(
    authUserId: string,
    input: StokaProfileProvisionInput,
  ): Promise<{ profile: StokaPermissionProfile; rolePermissions: StokaRolePermissionSet[] }>
  getStokaPermissions(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['stoka']>
  setStokaRole(
    authUserId: string,
    input: {
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      role: StokaRole
      status?: StokaLocalStatus
      targetIsPlatformAdmin?: boolean
    },
  ): Promise<{ profile: StokaPermissionProfile; rolePermissions: StokaRolePermissionSet[] }>
  setStokaCustomerScope?(
    authUserId: string,
    input: StokaCustomerScopeUpdateInput,
  ): Promise<{ customerScope: ModuleCustomerScopeState }>
  setStokaPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<StokaRole> }>
  setStokaDefaultManagedCustomers?(
    authUserId: string,
    input: StokaDefaultManagedCustomersUpdateInput,
  ): Promise<StokaPermissionProfile>
  getSealProfile?(authUserId: string): Promise<SealPermissionProfile | null>
  provisionSealProfile?(
    authUserId: string,
    input: ModuleProfileProvisionInput,
  ): Promise<SealPermissionProfile>
  getSealPermissions?(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['seal']>
  setSealRole?(
    authUserId: string,
    input: {
      role: string
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: SealPermissionProfile; pagePermissions?: ModulePagePermissionState }>
  setSealStatus?(
    authUserId: string,
    input: {
      status: SealLocalStatus
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: SealPermissionProfile; pagePermissions?: ModulePagePermissionState }>
  setSealPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState }>
  getRicherProfile?(authUserId: string, context?: ModulePermissionContext): Promise<RicherPermissionProfile | null>
  provisionRicherProfile?(
    authUserId: string,
    input: RicherProfileProvisionInput,
  ): Promise<RicherPermissionProfile>
  getRicherPermissions?(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['richer']>
  setRicherRole?(
    authUserId: string,
    input: {
      role: RicherRole
      status: RicherLocalStatus
      reason: string
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<{ profile: RicherPermissionProfile; effectiveRole: RicherRole; pagePermissions?: ModulePagePermissionState<RicherRole>; rolePermissionDefaults?: RicherRolePermissionDefault[]; note?: string }>
  setRicherPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<RicherRole> }>
}
