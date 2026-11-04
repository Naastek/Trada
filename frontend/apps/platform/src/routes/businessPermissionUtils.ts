import type { AppPagePermissionState, AppRolePermissionDefault, BusinessPermissionCatalogItem, BusinessPermissionOverride, BusinessPermissions, StokaBusinessPermissions, StokaRole, StokaRolePermissionItem } from '../api'

export function sameStringSet(left: string[], right: string[]) {
  if (left.length !== right.length) return false
  const normalizedLeft = [...left].sort()
  const normalizedRight = [...right].sort()

  return normalizedLeft.every((value, index) => value === normalizedRight[index])
}

export function emptyPermissionOverride(): BusinessPermissionOverride {
  return { allow: [], deny: [] }
}

export function normalizeOverride(overrides: BusinessPermissionOverride | null | undefined): BusinessPermissionOverride {
  return {
    allow: [...new Set(overrides?.allow ?? [])],
    deny: [...new Set(overrides?.deny ?? [])],
  }
}

export function samePermissionOverride(left: BusinessPermissionOverride, right: BusinessPermissionOverride) {
  return sameStringSet(left.allow, right.allow) && sameStringSet(left.deny, right.deny)
}

function orderedPermissionItems(
  catalog: BusinessPermissionCatalogItem[],
  keys: string[],
): BusinessPermissionCatalogItem[] {
  const keySet = new Set(keys)
  const fromCatalog = catalog.filter((item) => keySet.has(item.key))
  const catalogKeys = new Set(fromCatalog.map((item) => item.key))
  const missingItems = keys
    .filter((key) => !catalogKeys.has(key))
    .map((key) => ({ key, label: key, group: '其它' }))

  return [...fromCatalog, ...missingItems]
}

export function effectivePermissionKeys(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return []
  if (pagePermissions.locked) return pagePermissions.effectivePermissionKeys

  const denyKeys = new Set(overrides.deny)
  const effective = new Set(pagePermissions.roleDefaultPermissionKeys)

  for (const key of overrides.allow) {
    effective.add(key)
  }

  for (const key of denyKeys) {
    effective.delete(key)
  }

  return orderedPermissionItems(pagePermissions.catalog, [...effective]).map((item) => item.key)
}

export function pagePermissionEffectiveLabels(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return '未返回'

  const labels = orderedPermissionItems(
    pagePermissions.catalog,
    effectivePermissionKeys(pagePermissions, overrides),
  ).map((item) => item.label)

  return labels.length > 0 ? labels.join('、') : '无'
}

export function pagePermissionGroupEntries(catalog: BusinessPermissionCatalogItem[]) {
  const groups = new Map<string, BusinessPermissionCatalogItem[]>()

  for (const item of catalog) {
    const group = item.group || '未分组'
    groups.set(group, [...(groups.get(group) ?? []), item])
  }

  return [...groups.entries()]
}

export function updateEffectivePermission(
  currentOverride: BusinessPermissionOverride,
  key: string,
  enabled: boolean,
  enabledByRole: boolean,
) {
  const next = normalizeOverride(currentOverride)

  next.allow = next.allow.filter((currentKey) => currentKey !== key)
  next.deny = next.deny.filter((currentKey) => currentKey !== key)

  if (enabled !== enabledByRole) {
    const effect = enabled ? 'allow' : 'deny'
    next[effect] = [...next[effect], key]
  }

  return next
}

export function pagePermissionsForRole<Role extends string>(
  pagePermissions: AppPagePermissionState<Role> | null | undefined,
  role: Role,
  rolePermissionDefaults: AppRolePermissionDefault<Role>[] | null | undefined,
) {
  if (!pagePermissions || pagePermissions.locked || pagePermissions.role === role) {
    return pagePermissions
  }

  const roleDefaults = rolePermissionDefaults?.find((item) => item.role === role)
  if (!roleDefaults) {
    return undefined
  }

  return {
    ...pagePermissions,
    role,
    roleLabel: roleDefaults.label,
    roleDefaultPermissionKeys: roleDefaults.defaultPermissionKeys,
  }
}

export function rolePermissionDetails(
  permissions: StokaBusinessPermissions | null,
  role: StokaRole,
): StokaRolePermissionItem[] {
  const roleSet = (permissions?.rolePermissions ?? []).find((permissionSet) => permissionSet.role === role)

  if (roleSet) {
    return roleSet.permissions
  }

  const profile = permissions?.profile
  return profile?.modulePermissions.role === role ? profile.modulePermissions.permissions : []
}

export function moduleErrorMessage(result: BusinessPermissions[keyof BusinessPermissions] | null | undefined) {
  return result && !result.ok ? result.error.message : ''
}
