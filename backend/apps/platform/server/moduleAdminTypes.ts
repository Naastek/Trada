import type { ModuleKey } from '@trada/shared/moduleAccess'
import type {
  AppCustomerScopeStateDto,
  AppPagePermissionStateDto,
  AppRolePermissionDefaultDto,
  BusinessPermissionCatalogItemDto,
  FormDeskBusinessPermissionsDto,
  FormDeskCustomerPermissionOptionDto,
  FormDeskPermissionProfileDto,
  FormDeskRoleDto,
  PactaBusinessPermissionsDto,
  PactaCustomerGroupOptionDto,
  PactaPermissionProfileDto,
  PactaRoleDto,
  RicherBusinessPermissionsDto,
  RicherLocalStatusDto,
  RicherPermissionProfileDto,
  RicherRoleDto,
  SealBusinessPermissionsDto,
  SealLocalStatusDto,
  SealPermissionProfileDto,
  StokaBusinessPermissionsDto,
  StokaCustomerPermissionOptionDto,
  StokaLocalStatusDto,
  StokaPermissionProfileDto,
  StokaRoleDto,
  StokaRolePermissionItemDto,
  StokaRolePermissionSetDto,
} from '@trada/contracts/platform'

export type FormDeskCustomerPermissionOption = FormDeskCustomerPermissionOptionDto
export type FormDeskPermissionProfile = FormDeskPermissionProfileDto
export type FormDeskRole = FormDeskRoleDto
export type StokaRole = StokaRoleDto
export type StokaLocalStatus = StokaLocalStatusDto
export type RicherRole = RicherRoleDto
export type RicherLocalStatus = RicherLocalStatusDto
export type PactaRole = PactaRoleDto
export type PactaCustomerGroupOption = PactaCustomerGroupOptionDto
export type PactaPermissionProfile = PactaPermissionProfileDto
export type StokaCustomerPermissionOption = StokaCustomerPermissionOptionDto
export type StokaRolePermissionItem = StokaRolePermissionItemDto
export type StokaRolePermissionSet = StokaRolePermissionSetDto
export type StokaPermissionProfile = StokaPermissionProfileDto
export type SealPermissionProfile = SealPermissionProfileDto
export type SealLocalStatus = SealLocalStatusDto
export type RicherPermissionProfile = RicherPermissionProfileDto
export type RicherRolePermissionDefault = AppRolePermissionDefaultDto<RicherRole>
export type ModuleRolePermissionDefault<Role extends string = string> = AppRolePermissionDefaultDto<Role>

export interface ModulePermissionContext {
  targetIsPlatformAdmin: boolean
}

export type ModulePagePermissionItem = BusinessPermissionCatalogItemDto
export type ModulePagePermissionState<Role extends string = string> = AppPagePermissionStateDto<Role>
export type ModuleCustomerScopeState = AppCustomerScopeStateDto

export interface ModuleBusinessPermissions {
  formdesk: FormDeskBusinessPermissionsDto
  stoka: StokaBusinessPermissionsDto
  seal: SealBusinessPermissionsDto
  richer: RicherBusinessPermissionsDto
  pacta: PactaBusinessPermissionsDto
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

export interface FormDeskPhoneUpdateInput {
  phone: string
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

export interface EffectivePermissionsUpdateInput {
  permissionKeys: string[]
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
  targetIsPlatformAdmin: boolean
}

export type ProfilePermissionModuleKey = 'formdesk' | 'stoka' | 'seal' | 'richer' | 'pacta'

export interface ModulePermissionCatalogResponse {
  moduleKey: ProfilePermissionModuleKey
  catalog: ModulePagePermissionItem[]
  defaultPermissionKeys: string[]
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

export interface PactaProfileProvisionInput extends ModuleProfileProvisionInput {
  defaultRole: PactaRole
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
  setFormDeskPhone?(
    authUserId: string,
    input: FormDeskPhoneUpdateInput,
  ): Promise<FormDeskPermissionProfile>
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
  getPactaProfile?(authUserId: string, context?: ModulePermissionContext): Promise<PactaPermissionProfile | null>
  provisionPactaProfile?(
    authUserId: string,
    input: PactaProfileProvisionInput,
  ): Promise<PactaPermissionProfile>
  getPactaPermissions?(authUserId: string, context?: ModulePermissionContext): Promise<ModuleBusinessPermissions['pacta']>
  setPactaRole?(
    authUserId: string,
    input: {
      role: PactaRole
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<ModuleBusinessPermissions['pacta']>
  setPactaCustomerGroups?(
    authUserId: string,
    input: {
      customerGroupIds: string[]
      actorAuthUserId: string
      actorUsername?: string
      actorDisplayName?: string
      targetIsPlatformAdmin: boolean
    },
  ): Promise<ModuleBusinessPermissions['pacta']>
  setPactaPagePermissions?(
    authUserId: string,
    input: PagePermissionOverrideUpdateInput,
  ): Promise<{ pagePermissions: ModulePagePermissionState<PactaRole> }>
  setModuleEffectivePermissions?(
    moduleKey: ProfilePermissionModuleKey,
    authUserId: string,
    input: EffectivePermissionsUpdateInput,
  ): Promise<{ pagePermissions?: ModulePagePermissionState }>
  getModulePermissionCatalog?(
    moduleKey: ProfilePermissionModuleKey,
  ): Promise<ModulePermissionCatalogResponse>
  listPactaUsers?(): Promise<{ users: PactaPermissionProfile[]; customerGroups: PactaCustomerGroupOption[] }>
}
