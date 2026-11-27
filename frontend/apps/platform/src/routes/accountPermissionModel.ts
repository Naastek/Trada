import { getTradaApp } from "@trada/shared/appManifest"
import { MODULE_KEYS, type ModuleKey } from "@trada/shared/moduleAccess"
import { type AccountWithGrants, type BusinessPermissions, type PublicAccount } from "../api"

export const MODULE_OPTIONS: Array<{ key: ModuleKey; label: string }> = MODULE_KEYS.map((key) => ({
  key,
  label: getTradaApp(key).label,
}))

export interface RoleLabelSnapshot {
  isLoading?: boolean
  permissions?: BusinessPermissions
  error?: string
}

export function moduleDefaultRoleLabel(account: PublicAccount, moduleKey: ModuleKey, snapshot?: RoleLabelSnapshot) {
  if (account.isPlatformAdmin) {
    return '平台管理员'
  }
  if (moduleKey === 'expenses' || moduleKey === 'calculator' || moduleKey === 'folio' || moduleKey === 'buttercheck' || moduleKey === 'label' || moduleKey === 'pacta') return '普通用户'
  if (snapshot?.isLoading) return '正在读取角色'
  const result = snapshot?.permissions?.[moduleKey]
  if (!result || !result.ok) return '角色暂不可用'
  const data = result.data
  const role = data.pagePermissions?.role ?? data.profile?.role
  if (!role) return '未初始化'
  return data.rolePermissionDefaults?.find((item) => item.role === role)?.label
    || data.pagePermissions?.roleLabel
    || role
}

export function accountMatchesModule(account: AccountWithGrants, moduleFilter: 'all' | ModuleKey) {
  if (moduleFilter === 'all') {
    return true
  }

  if (account.isPlatformAdmin) return true
  return account.grants.some((grant) => grant.moduleKey === moduleFilter && grant.enabled)
}
