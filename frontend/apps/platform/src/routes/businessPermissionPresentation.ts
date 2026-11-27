import type { FormDeskRole, RicherLocalStatus, RicherRole, StokaLocalStatus, StokaRole } from "../api"

export const STOKA_ROLE_OPTIONS: Array<{ value: StokaRole; label: string }> = [
  { value: 'admin', label: '管理员' },
  { value: 'planner', label: '计划员' },
  { value: 'sales_assistant', label: '销售助理' },
  { value: 'key_account', label: 'KA' },
  { value: 'upstream_china', label: '库存更新员' },
  { value: 'upstream_singapore', label: '船期计划员' },
  { value: 'dashboard_viewer', label: '总览看板' },
]

export const FORMDESK_ROLE_OPTIONS: Array<{ value: FormDeskRole; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '可管理制单台资料、客户权限和单据流程' },
  { value: 'user', label: '普通用户', description: '按客户权限处理制单、资料和导出' },
]

export const SEAL_ROLE_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '管理岗位，具体操作以当前功能勾选为准' },
  { value: 'operator', label: '用印员', description: '日常用印岗位，具体操作以当前功能勾选为准' },
]

export const RICHER_ROLE_OPTIONS: Array<{ value: RicherRole; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '可维护管理会计基础资料、业务和权限' },
  { value: 'finance', label: '财务', description: '可管理对账、结算和全局经营数据' },
  { value: 'sales', label: '业务员', description: '仅处理本人负责的采销业务' },
]

export function stokaLocalStatusLabel(status: StokaLocalStatus) {
  return status === 'active' ? '启用' : '停用'
}

export function richerLocalStatusLabel(status: RicherLocalStatus) {
  return status === 'active' ? '启用' : '停用'
}

export function richerRoleLabel(role: RicherRole) {
  return RICHER_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role
}

export function stokaRoleLabel(role: StokaRole) {
  return STOKA_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role
}

export function formDeskRoleLabel(role: FormDeskRole | string | undefined) {
  return FORMDESK_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

export function sealRoleLabel(role: string | undefined) {
  return SEAL_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

export function stokaRoleDescription(role: StokaRole | undefined) {
  if (role === 'admin') return '管理 Stoka 全部业务资料、权限、参数和备份'
  if (role === 'planner') return '维护计划、订单、船期和客户工作台'
  if (role === 'sales_assistant') return '维护订单、库存与发运相关数据'
  if (role === 'key_account') return '维护负责客户的计划、订单和工作台'
  if (role === 'upstream_china') return '查看工作台并更新库存数据'
  if (role === 'upstream_singapore') return '查看补货建议并维护船期安排'
  if (role === 'dashboard_viewer') return '只读查看总览、缺口、预警和 Stoka 设置'
  return '角色权限由 Stoka 统一维护'
}
