import type { ModuleKey } from '@trada/shared/moduleAccess'
import type { AccountWithGrants, BusinessPermissions, ModuleAccessStatus, PublicAccount, RicherBusinessPermissions, StokaBusinessPermissions } from '../api'

export function moduleData<T>(result: BusinessPermissions[keyof BusinessPermissions] | null | undefined): T | null {
  return result?.ok ? (result.data as T) : null
}

export function moduleDataScopeSummary(account: PublicAccount, moduleKey: ModuleKey, permissions: BusinessPermissions | null) {
  if (moduleKey === 'buttercheck') return '仅当前登录会话的核对任务，不跨会话共享'
  if (moduleKey === 'calculator') return '仅本人保存的测算，平台管理员也不例外'
  if (moduleKey === 'folio') return '共享资料；新增、编辑资料及联系人按功能权限控制'
  if (moduleKey === 'label') return '仅本人保存的标签模板，平台管理员也不例外'
  if (moduleKey === 'pacta') return '按合同履约角色与授权客户集团范围访问；平台管理员可管理全部集团与发运配置'
  if (moduleKey === 'expenses') return '本人报销；平台管理员另可维护共享规则'
  if (moduleKey === 'seal') return '按用印记录归属和授权；印章、签名另行授权'
  if (moduleKey === 'formdesk') return account.isPlatformAdmin ? '全部客户与资料' : '按客户授权及主体可见范围；产品共享可见'
  if (moduleKey === 'stoka') {
    const stoka = moduleData<StokaBusinessPermissions>(permissions?.stoka)
    if (!stoka) return '数据范围待读取'
    const customerIds = stoka.customerScope?.customerIds ?? stoka.profile?.customerScope?.customerIds ?? []
    return account.isPlatformAdmin || !customerIds.length ? '全部客户；默认客户只影响筛选' : `${customerIds.length} 个授权客户；默认客户只影响筛选`
  }
  const richer = moduleData<RicherBusinessPermissions>(permissions?.richer)
  const role = account.isPlatformAdmin ? 'admin' : richer?.pagePermissions?.role ?? richer?.effectiveRole ?? richer?.profile?.role
  if (!role) return '数据范围待读取'
  return role === 'sales' ? '仅本人负责的业务' : '全局业务；财务可分配负责人，系统治理仅管理员'
}

export function canEditBusinessModule(account: AccountWithGrants, moduleKey: ModuleKey, profile: { authUserId: string } | null) {
  return !account.isPlatformAdmin
    && account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
    && profile?.authUserId === account.id
}

export function moduleAccessFollowUp(status: ModuleAccessStatus | null | undefined) {
  return status?.grantEnabled && !status.profileLinked ? 'PassAuth 会自动初始化模块资料；如果持续出现，请检查模块内部管理连接' : ''
}

export function moduleAccessPillLabel(status: ModuleAccessStatus | null | undefined) {
  if (!status || status.readError) return '状态待读取'
  return status.canOpen ? '可进入' : '不可进入'
}

export function moduleAccessPillClass(status: ModuleAccessStatus | null | undefined) {
  return `status-pill ${status?.canOpen ? 'status-active' : 'status-disabled'}`
}

export function moduleAccessReason(status: ModuleAccessStatus | null | undefined) {
  if (!status) return '状态暂未返回'
  return status.blockingReason ?? '已满足进入条件'
}

export function mergePermissionSnapshot(current: BusinessPermissions | undefined, incoming: BusinessPermissions): BusinessPermissions {
  return { ...current, ...Object.fromEntries(Object.entries(incoming).filter(([, result]) => result && (result.ok || result.error.category !== 'not_requested'))) } as BusinessPermissions
}
