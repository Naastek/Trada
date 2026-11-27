import type { ModuleKey } from '@trada/shared/moduleAccess'
import type {
  FormDeskCustomerPermissionOption, FormDeskPermissionProfile, FormDeskRole,
  StokaRole, RicherRole, PactaRole, PactaCustomerGroupOption, PactaPermissionProfile,
  StokaCustomerPermissionOption, StokaRolePermissionSet,
  StokaPermissionProfile, SealPermissionProfile, RicherPermissionProfile,
  ModuleRolePermissionDefault, ModulePagePermissionItem, ModulePagePermissionState,
  ModuleCustomerScopeState, ModuleBusinessPermissions, PagePermissionOverrideUpdateInput,
} from './moduleAdminTypes.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringArrayValue(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function catalogValue(value: unknown): ModulePagePermissionItem[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(isRecord)
    .map((item) => ({
      key: stringValue(item.key),
      label: stringValue(item.label),
      group: stringValue(item.group),
      ...(item.overrideable === false ? { overrideable: false } : {}),
      ...(stringValue(item.overrideReason) ? { overrideReason: stringValue(item.overrideReason) } : {}),
    }))
    .filter((item) => item.key && item.label && item.group)
}

function overrideObjectValue(value: unknown): { allow: string[]; deny: string[] } {
  if (Array.isArray(value)) {
    const overrides = { allow: [] as string[], deny: [] as string[] }
    for (const item of value.filter(isRecord)) {
      const key = stringValue(item.key)
      if (!key) continue
      if (item.effect === 'allow') overrides.allow.push(key)
      if (item.effect === 'deny') overrides.deny.push(key)
    }
    return overrides
  }

  if (!isRecord(value)) {
    return { allow: [], deny: [] }
  }

  return {
    allow: stringArrayValue(value.allow),
    deny: stringArrayValue(value.deny),
  }
}

function roleLabel(moduleKey: ModuleKey, role: string, payload: Record<string, unknown>): string {
  const roles = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const roleMatch = roles.find((item) => item.role === role)
  const roleMatchLabel = stringValue(roleMatch?.label)
  if (roleMatchLabel) return roleMatchLabel

  const rolePermissions = Array.isArray(payload.rolePermissions) ? payload.rolePermissions.filter(isRecord) : []
  const permissionMatch = rolePermissions.find((item) => item.role === role)
  const permissionMatchLabel = stringValue(permissionMatch?.label)
  if (permissionMatchLabel) return permissionMatchLabel

  if (moduleKey === 'formdesk') {
    if (role === 'admin') return '管理员'
    if (role === 'user') return '普通用户'
  }

  if (moduleKey === 'stoka') {
    if (role === 'admin') return '管理员'
    if (role === 'planner') return '内部计划员'
    if (role === 'sales_assistant') return '销售助理'
    if (role === 'key_account') return 'KA'
    if (role === 'upstream_china') return '库存更新员'
    if (role === 'upstream_singapore') return '船期计划员'
    if (role === 'dashboard_viewer') return '总览看板账号'
  }

  if (moduleKey === 'seal') {
    if (role === 'admin') return 'Seal 管理员'
    if (role === 'operator') return '用印员'
    if (role === 'viewer') return '查阅员'
  }

  if (moduleKey === 'richer') {
    if (role === 'admin') return '管理员'
    if (role === 'finance') return '财务'
    if (role === 'sales') return '业务员'
  }

  return role
}

function defaultKeysFromRoleCatalog(role: string, payload: Record<string, unknown>): string[] {
  const roles = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const roleMatch = roles.find((item) => item.role === role)
  return stringArrayValue(roleMatch?.defaultPermissions)
}

function rolePermissionDefaultsFromPayload<Role extends string = string>(
  payload: Record<string, unknown>,
): ModuleRolePermissionDefault<Role>[] {
  const explicitDefaults = Array.isArray(payload.rolePermissionDefaults)
    ? payload.rolePermissionDefaults.filter(isRecord)
    : []
  const roleCatalog = Array.isArray(payload.roles) ? payload.roles.filter(isRecord) : []
  const source = explicitDefaults.length > 0 ? explicitDefaults : roleCatalog

  return source
    .map((item) => {
      const role = stringValue(item.role)
      const label = stringValue(item.label)
      const defaultPermissionKeys = stringArrayValue(
        item.defaultPermissionKeys ?? item.defaultPermissions,
      )

      return role && label
        ? { role: role as Role, label, defaultPermissionKeys }
        : null
    })
    .filter((item): item is ModuleRolePermissionDefault<Role> => item !== null)
}

function pagePermissionStateFromPayload<Role extends string = string>(
  moduleKey: ModuleKey,
  payload: unknown,
): ModulePagePermissionState<Role> | undefined {
  if (!isRecord(payload)) return undefined
  if (isRecord(payload.pagePermissions)) return payload.pagePermissions as unknown as ModulePagePermissionState<Role>

  const profile = isRecord(payload.profile) ? payload.profile : {}
  const modulePermissions = isRecord(profile.modulePermissions) ? profile.modulePermissions : null

  if (modulePermissions) {
    const role = stringValue(modulePermissions.role) || stringValue(profile.role)
    return {
      catalog: catalogValue(payload.permissionCatalog),
      role: role as Role,
      roleLabel: roleLabel(moduleKey, role, payload),
      roleDefaultPermissionKeys: stringArrayValue(modulePermissions.defaultPermissionKeys),
      overrides: overrideObjectValue(modulePermissions.overrides),
      effectivePermissionKeys: stringArrayValue(modulePermissions.effectivePermissionKeys),
      locked: modulePermissions.locked === true,
    }
  }

  const role = stringValue(payload.role) || stringValue(profile.role)
  const effectivePermissionKeys = stringArrayValue(payload.effectivePermissions)
  const catalog = catalogValue(payload.permissionCatalog)

  if (!role && effectivePermissionKeys.length === 0 && catalog.length === 0) {
    return undefined
  }

  return {
    catalog,
    role: role as Role,
    roleLabel: roleLabel(moduleKey, role, payload),
    roleDefaultPermissionKeys: defaultKeysFromRoleCatalog(role, payload),
    overrides: overrideObjectValue(payload.overrides),
    effectivePermissionKeys,
    locked: payload.locked === true,
  }
}

function formDeskProfileValue(value: unknown): FormDeskPermissionProfile | null {
  if (!isRecord(value)) return null

  const role = stringValue(value.role)

  return {
    authUserId: stringValue(value.authUserId),
    id: stringValue(value.id),
    username: stringValue(value.username),
    displayName: stringValue(value.displayName),
    ...(typeof value.phone === 'string' ? { phone: value.phone } : {}),
    ...(role ? { role: role as FormDeskRole } : {}),
    customerIds: stringArrayValue(value.customerIds),
    updatedAt: value.updatedAt,
  }
}

export function normalizeFormDeskPermissions(
  payload: unknown,
  customers: FormDeskCustomerPermissionOption[] = [],
): ModuleBusinessPermissions['formdesk'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<FormDeskRole>('formdesk', record)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload<FormDeskRole>(record)

  return {
    profile: formDeskProfileValue(record.profile),
    customers: (record.customers as FormDeskCustomerPermissionOption[] | undefined) ?? customers,
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
  }
}

function normalizeStokaCustomerScope(payload: unknown, pagePermissions?: ModulePagePermissionState): ModuleCustomerScopeState | undefined {
  const record = isRecord(payload) ? payload : {}
  if (isRecord(record.customerScope)) {
    return {
      customerIds: stringArrayValue(record.customerScope.customerIds),
      locked: record.customerScope.locked === true,
    }
  }

  const profile = isRecord(record.profile) ? record.profile : {}
  if (!isRecord(profile.customerScope)) {
    return undefined
  }

  return {
    customerIds: stringArrayValue(profile.customerScope.customerIds),
    locked: pagePermissions?.locked === true,
  }
}

export function normalizeStokaPermissions(
  payload: unknown,
  customers: StokaCustomerPermissionOption[] = [],
): ModuleBusinessPermissions['stoka'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<StokaRole>('stoka', record)
  const customerScope = normalizeStokaCustomerScope(record, pagePermissions)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload<StokaRole>(record)

  return {
    profile: (record.profile as StokaPermissionProfile | null | undefined) ?? null,
    rolePermissions: (record.rolePermissions as StokaRolePermissionSet[] | undefined) ?? [],
    customers: (record.customers as StokaCustomerPermissionOption[] | undefined) ?? customers,
    ...(customerScope ? { customerScope } : {}),
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
  }
}

export function normalizeSealPermissions(payload: unknown): ModuleBusinessPermissions['seal'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload('seal', record)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload(record)
  const note = stringValue(record.note)

  return {
    profile: (record.profile as SealPermissionProfile | null | undefined) ?? null,
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
    ...(note ? { note } : {}),
  }
}

export function normalizeRicherPermissions(payload: unknown): ModuleBusinessPermissions['richer'] {
  const record = isRecord(payload) ? payload : {}
  const pagePermissions = pagePermissionStateFromPayload<RicherRole>('richer', record)
  const effectiveRole = stringValue(record.effectiveRole) as RicherRole
  const rolePermissionDefaults = Array.isArray(record.rolePermissionDefaults)
    ? record.rolePermissionDefaults.filter(isRecord).map((item) => ({
      role: stringValue(item.role) as RicherRole,
      label: stringValue(item.label),
      defaultPermissionKeys: stringArrayValue(item.defaultPermissionKeys),
    })).filter((item) => item.role === 'admin' || item.role === 'finance' || item.role === 'sales')
    : []
  const note = stringValue(record.note)

  return {
    profile: (record.profile as RicherPermissionProfile | null | undefined) ?? null,
    ...(effectiveRole ? { effectiveRole } : {}),
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
    ...(note ? { note } : {}),
  }
}

export function normalizePactaPermissions(payload: unknown): ModuleBusinessPermissions['pacta'] {
  const record = isRecord(payload) ? payload : {}
  const rawProfile = isRecord(record.profile) ? record.profile : null
  const profile: PactaPermissionProfile | null = rawProfile
    ? {
        authUserId: stringValue(rawProfile.authUserId),
        username: stringValue(rawProfile.username),
        displayName: stringValue(rawProfile.displayName),
        role: rawProfile.role === 'admin' ? 'admin' : 'dispatcher',
        customerGroupIds: stringArrayValue(rawProfile.customerGroupIds),
        ...(typeof rawProfile.phone === 'string' ? { phone: rawProfile.phone } : {}),
        updatedAt: rawProfile.updatedAt,
      }
    : null
  const effectiveRole: PactaRole | undefined =
    record.effectiveRole === 'admin' || record.effectiveRole === 'dispatcher'
      ? record.effectiveRole
      : profile?.role
  const customerGroups: PactaCustomerGroupOption[] = Array.isArray(record.customerGroups)
    ? record.customerGroups
        .filter(isRecord)
        .map((item) => ({
          id: stringValue(item.id),
          code: typeof item.code === 'string' ? item.code : null,
          name: stringValue(item.name),
        }))
        .filter((item) => Boolean(item.id))
    : []
  const rawScope = isRecord(record.customerScope) ? record.customerScope : null
  const customerScope = rawScope
    ? {
        customerGroupIds: stringArrayValue(rawScope.customerGroupIds),
        locked: rawScope.locked === true,
      }
    : {
        customerGroupIds: profile?.customerGroupIds ?? [],
        locked: false,
      }
  const roles = Array.isArray(record.roles)
    ? record.roles
        .filter(isRecord)
        .map((item) => ({
          role: (item.role === 'admin' ? 'admin' : 'dispatcher') as PactaRole,
          label: stringValue(item.label),
        }))
        .filter((item) => Boolean(item.label))
    : [
        { role: 'admin' as const, label: '管理员' },
        { role: 'dispatcher' as const, label: '履约制单员' },
      ]
  const pagePermissions = pagePermissionStateFromPayload<PactaRole>('pacta', record)
  const rolePermissionDefaults = rolePermissionDefaultsFromPayload<PactaRole>(record)
  const note = stringValue(record.note)

  return {
    profile,
    ...(effectiveRole ? { effectiveRole } : {}),
    customerGroups,
    customerScope,
    roles,
    ...(pagePermissions ? { pagePermissions } : {}),
    ...(rolePermissionDefaults.length > 0 ? { rolePermissionDefaults } : {}),
    ...(note ? { note } : {}),
  }
}

export function permissionOverridePayload(input: PagePermissionOverrideUpdateInput) {
  return {
    allow: input.allowKeys,
    deny: input.denyKeys,
    actorAuthUserId: input.actorAuthUserId,
    actorUsername: input.actorUsername,
    actorDisplayName: input.actorDisplayName,
    targetIsPlatformAdmin: input.targetIsPlatformAdmin,
  }
}

export function sealPermissionOverridePayload(input: PagePermissionOverrideUpdateInput) {
  return {
    overrides: [
      ...input.allowKeys.map((key) => ({ key, effect: 'allow' })),
      ...input.denyKeys.map((key) => ({ key, effect: 'deny' })),
    ],
    actorAuthUserId: input.actorAuthUserId,
    actorUsername: input.actorUsername,
    actorDisplayName: input.actorDisplayName,
    targetIsPlatformAdmin: input.targetIsPlatformAdmin,
  }
}

