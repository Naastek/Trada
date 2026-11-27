
import { parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { type PlatformAccountStatus } from './db/repository.js'
import { type FormDeskRole, type PactaRole, type SealLocalStatus, type StokaLocalStatus, type StokaRole } from './moduleAdminClient.js'
import { HttpError } from './routeSupport.js'

type AccountType = 'standard' | 'platform_admin'
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]

  return typeof value === 'string' ? value : ''
}

export function booleanField(payload: Record<string, unknown>, key: string): boolean {
  const value = payload[key]

  if (typeof value === 'boolean') {
    return value
  }

  throw new HttpError(400, '模块授权状态必须是布尔值')
}

export function hasOwnField(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key)
}

export function displayNameField(payload: Record<string, unknown>, key: string, fallback = ''): string {
  if (!hasOwnField(payload, key)) {
    return fallback
  }

  const value = payload[key]

  if (typeof value !== 'string') {
    throw new HttpError(400, '显示名必须是文本')
  }

  const displayName = value.trim()

  if (displayName.length > 60) {
    throw new HttpError(400, '显示名最多 60 个字符')
  }

  return displayName
}

export function roleLabelField(payload: Record<string, unknown>, key: string): string | undefined {
  if (!hasOwnField(payload, key)) {
    return undefined
  }

  const value = payload[key]

  if (value == null) {
    return ''
  }

  if (typeof value !== 'string') {
    throw new HttpError(400, '模块角色文字必须是文本')
  }

  const roleLabel = value.trim()

  if (roleLabel.length > 40) {
    throw new HttpError(400, '模块角色文字最多 40 个字符')
  }

  return roleLabel
}

export function moduleRoleLabelPayload(value: unknown): string {
  if (!isPlainObject(value)) {
    throw new HttpError(400, '模块角色显示备注请求必须是对象')
  }

  const fields = Object.keys(value)
  if (fields.length !== 1 || fields[0] !== 'roleLabel') {
    throw new HttpError(400, '模块角色显示备注请求只能包含 roleLabel')
  }

  if (value.roleLabel == null) {
    return ''
  }

  if (typeof value.roleLabel !== 'string') {
    throw new HttpError(400, '模块角色显示备注必须是文本')
  }

  const roleLabel = value.roleLabel.trim()
  if (roleLabel.length > 40) {
    throw new HttpError(400, '模块角色显示备注最多 40 个字符')
  }

  return roleLabel
}

export function accountTypeField(payload: Record<string, unknown>, key: string): AccountType | null {
  if (!hasOwnField(payload, key)) {
    return null
  }

  const value = payload[key]

  if (value === 'standard' || value === 'platform_admin') {
    return value
  }

  throw new HttpError(400, '账户类型必须是普通账号或平台管理员')
}

export function accountTypeToIsPlatformAdmin(accountType: AccountType): boolean {
  return accountType === 'platform_admin'
}

export function accountTypeFromPayload(payload: Record<string, unknown>): AccountType {
  const accountType = accountTypeField(payload, 'accountType')

  if (accountType) {
    return accountType
  }

  const isPlatformAdminValue = payload.isPlatformAdmin

  if (isPlatformAdminValue != null && typeof isPlatformAdminValue !== 'boolean') {
    throw new HttpError(400, '平台管理员标记必须是布尔值')
  }

  return isPlatformAdminValue === true ? 'platform_admin' : 'standard'
}

export function accountStatusField(payload: Record<string, unknown>, key: string): PlatformAccountStatus {
  const value = payload[key]

  if (value === 'active' || value === 'disabled') {
    return value
  }

  throw new HttpError(400, '账号状态无效')
}

export function stokaRoleField(payload: Record<string, unknown>, key: string): StokaRole {
  const value = payload[key]

  if (
    value === 'admin' ||
    value === 'planner' ||
    value === 'sales_assistant' ||
    value === 'key_account' ||
    value === 'upstream_china' ||
    value === 'upstream_singapore' ||
    value === 'dashboard_viewer'
  ) {
    return value
  }

  throw new HttpError(400, 'Stoka 角色无效')
}

export function defaultStokaRoleForUsername(username: string): StokaRole {
  const normalized = username.trim().toLowerCase()
  const roleByUsername: Record<string, StokaRole> = {
    junyu: 'admin',
    aastar: 'upstream_china',
    kpnsg: 'upstream_singapore',
    jessie: 'sales_assistant',
    lizizhao: 'sales_assistant',
    liangpan: 'planner',
    johnson: 'key_account',
    wenjing: 'key_account',
  }

  return roleByUsername[normalized] ?? 'dashboard_viewer'
}

export function stokaStatusField(payload: Record<string, unknown>, key: string): StokaLocalStatus | undefined {
  const value = payload[key]

  if (value == null || value === '') {
    return undefined
  }

  if (value === 'active' || value === 'inactive') {
    return value
  }

  throw new HttpError(400, 'Stoka 本地状态无效')
}

export function sealStatusField(payload: Record<string, unknown>, key: string): SealLocalStatus {
  const value = payload[key]

  if (value === 'active' || value === 'inactive') {
    return value
  }

  throw new HttpError(400, 'Seal 本地状态无效')
}

export function formDeskRoleField(payload: Record<string, unknown>, key: string): FormDeskRole {
  const value = payload[key]

  if (value === 'admin' || value === 'user') {
    return value
  }

  throw new HttpError(400, 'FormDesk 角色无效')
}

export function pactaRoleField(payload: Record<string, unknown>, key: string): PactaRole {
  const value = payload[key]

  if (value === 'admin' || value === 'dispatcher') {
    return value
  }

  throw new HttpError(400, 'Pacta 角色无效')
}

export function appRoleField(payload: Record<string, unknown>, key: string, appLabel: string): string {
  const value = payload[key]

  if (typeof value !== 'string') {
    throw new HttpError(400, `${appLabel} 角色必须是文本`)
  }

  const role = value.trim()

  if (!role || role.length > 60) {
    throw new HttpError(400, `${appLabel} 角色无效`)
  }

  return role
}

export function stringArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '客户权限必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, '客户权限必须是字符串数组')
    }

    return item.trim()
  })
}

export function permissionKeyArrayField(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key]

  if (!Array.isArray(value)) {
    throw new HttpError(400, '页面权限键必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, '页面权限键必须是字符串数组')
    }

    return item.trim()
  })
}

export function moduleKeyFromParam(value: string): ModuleKey {
  const moduleKey = parseModuleKey(value)

  if (!moduleKey) {
    throw new HttpError(404, '模块不存在')
  }

  return moduleKey
}

