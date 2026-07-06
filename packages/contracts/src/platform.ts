/**
 * Platform/PassAuth API DTO placeholders.
 * Keep this file schema/type-only; shared auth persistence remains in backend/apps/platform.
 */
export type PlatformApiEnvelope<T> = {
  data: T
}

export type PlatformModulePermissionErrorDto = {
  status: number
  message: string
  category: string
}

export type PlatformModulePermissionResultDto<T> =
  | { ok: true; data: T }
  | { ok: false; error: PlatformModulePermissionErrorDto }

export type BusinessPermissionOverrideDto = {
  allow: string[]
  deny: string[]
}

export type BusinessPermissionCatalogItemDto = {
  key: string
  label: string
  group: string
}

export type AppPagePermissionStateDto<Role extends string = string> = {
  catalog: BusinessPermissionCatalogItemDto[]
  role: Role
  roleLabel: string
  roleDefaultPermissionKeys: string[]
  overrides: BusinessPermissionOverrideDto
  effectivePermissionKeys: string[]
  locked: boolean
}

export type AppCustomerScopeStateDto = {
  customerIds: string[]
  locked: boolean
}

export type FormDeskRoleDto = 'admin' | 'user' | 'guest'

export type StokaRoleDto =
  | 'admin'
  | 'planner'
  | 'sales_assistant'
  | 'key_account'
  | 'upstream_china'
  | 'upstream_singapore'
  | 'dashboard_viewer'

export type FormDeskPermissionProfileDto = {
  authUserId: string
  id: string
  username: string
  displayName: string
  role?: FormDeskRoleDto
  customerIds: string[]
  updatedAt: unknown
}

export type FormDeskCustomerPermissionOptionDto = {
  id: string
  name: string
  shortName: string
  status: string
}

export type StokaRolePermissionItemDto = {
  label: string
  access: string
}

export type StokaRolePermissionSetDto = {
  role: StokaRoleDto
  label: string
  permissions: StokaRolePermissionItemDto[]
}

export type StokaPermissionProfileDto = {
  authUserId: string
  id: string
  username: string
  displayName: string
  role: StokaRoleDto
  status: string
  defaultManagedCustomerIds: string[]
  customerScope?: AppCustomerScopeStateDto | { restricted: boolean; customerIds: string[] }
  modulePermissions: {
    mode: string
    role: StokaRoleDto
    locked?: boolean
    permissions: StokaRolePermissionItemDto[]
    defaultPermissionKeys?: string[]
    overrides?: BusinessPermissionOverrideDto
    effectivePermissionKeys?: string[]
  }
  updatedAt: unknown
}

export type StokaCustomerPermissionOptionDto = {
  id: string
  name: string
  status: string
}

export type SealPermissionProfileDto = {
  authUserId: string
  username: string
  displayName: string
  role?: string
  status: 'active' | 'inactive'
  createdAt: unknown
  updatedAt: unknown
}

export type FormDeskBusinessPermissionsDto = {
  profile: FormDeskPermissionProfileDto | null
  customers: FormDeskCustomerPermissionOptionDto[]
  pagePermissions?: AppPagePermissionStateDto<FormDeskRoleDto>
}

export type StokaBusinessPermissionsDto = {
  profile: StokaPermissionProfileDto | null
  rolePermissions: StokaRolePermissionSetDto[]
  customers: StokaCustomerPermissionOptionDto[]
  customerScope?: AppCustomerScopeStateDto
  pagePermissions?: AppPagePermissionStateDto<StokaRoleDto>
}

export type SealBusinessPermissionsDto = {
  profile: SealPermissionProfileDto | null
  pagePermissions?: AppPagePermissionStateDto
  note?: string
}

export type AccountBusinessPermissionsResponseDto = {
  formdesk: PlatformModulePermissionResultDto<FormDeskBusinessPermissionsDto>
  stoka: PlatformModulePermissionResultDto<StokaBusinessPermissionsDto>
  seal: PlatformModulePermissionResultDto<SealBusinessPermissionsDto>
}

export type AppPagePermissionOverrideUpdateDto = {
  allowKeys: string[]
  denyKeys: string[]
  confirmation: string
}

export type AppRoleUpdateDto<Role extends string = string> = {
  role: Role
  confirmation: string
}

export type AppCustomerScopeUpdateDto = {
  customerIds: string[]
  confirmation: string
}

export type AppCustomerPermissionsUpdateDto = AppCustomerScopeUpdateDto

export type PlatformSchemaPlaceholder<Name extends string = string> = {
  readonly kind: 'schema-placeholder'
  readonly name: Name
}
