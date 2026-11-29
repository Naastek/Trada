import type { ModuleKey } from '@trada/shared/moduleAccess'
import { formatDateTime } from '@trada/ui/format'
import type { AccountStatus, AccountWithGrants, ModuleConnectionDiagnostic, PublicAccount } from '../api'
import type { TemporaryPasswordRowState } from '../components/AccountTable'
import { type RoleLabelSnapshot, MODULE_OPTIONS, moduleDefaultRoleLabel } from './accountPermissionModel'
import { PASSAUTH_TIME_ZONE } from './passAuthModel'

export { PASSAUTH_TIME_ZONE }

export type RoleLabelProject =
  | { key: 'passauth'; label: 'PassAuth'; kind: 'platform' }
  | { key: ModuleKey; label: string; kind: 'module'; moduleKey: ModuleKey }

export type RoleLabelProjectKey = RoleLabelProject['key']

export type RoleLabelSnapshots = Record<string, RoleLabelSnapshot>

export const ROLE_LABEL_PROJECTS: RoleLabelProject[] = [
  { key: 'passauth', label: 'PassAuth', kind: 'platform' },
  ...MODULE_OPTIONS.map((module) => ({
    key: module.key,
    label: module.label,
    kind: 'module' as const,
    moduleKey: module.key,
  })),
]

export function accountStatusLabel(status: AccountStatus) {
  return status === 'active' ? '启用' : '停用'
}

export function accountDisplayName(account: PublicAccount) {
  return account.displayName?.trim() || account.username
}

export function accountGrantRoleLabel(account: AccountWithGrants, moduleKey: ModuleKey) {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.roleLabel?.trim() ?? ''
}

export function platformRoleLabel(account: PublicAccount) {
  return account.platformRoleLabel?.trim() ?? ''
}

export function platformDefaultRoleLabel(account: PublicAccount) {
  return account.isPlatformAdmin ? '平台管理员' : '普通账号'
}

export function projectDefaultRoleLabel(account: PublicAccount, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return project.kind === 'platform'
    ? platformDefaultRoleLabel(account)
    : moduleDefaultRoleLabel(account, project.moduleKey, snapshots[account.id])
}

export function projectRoleLabelOverride(account: AccountWithGrants, project: RoleLabelProject) {
  return project.kind === 'platform' ? platformRoleLabel(account) : accountGrantRoleLabel(account, project.moduleKey)
}

export function currentProjectRoleLabelText(account: AccountWithGrants, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return `实际角色：${projectDefaultRoleLabel(account, project, snapshots)}`
}

export function connectionStatusLabel(status: ModuleConnectionDiagnostic['status']) {
  if (status === 'ok') return '连接正常'
  if (status === 'unconfigured') return '未配置'
  if (status === 'unauthorized') return '认证失败'
  if (status === 'forbidden') return '权限拒绝'
  if (status === 'not_found') return '接口不存在'
  if (status === 'module_error') return '模块错误'
  return '连接失败'
}

export function formatTemporaryCredential(credential: TemporaryPasswordRowState['credential']) {
  return `username: ${credential.username}\npassword: ${credential.password}`
}

export function formatLoginTime(value: string | null | undefined) {
  return formatDateTime(value, { timeZone: PASSAUTH_TIME_ZONE, seconds: true })
}
