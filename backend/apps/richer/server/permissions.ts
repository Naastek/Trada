import type { RicherActor } from './domain.js'
import type { RicherRole } from './profile.js'

export const richerPermissionCatalog = [
  { key: 'master_data.customer_groups.create', label: '客户集团：新增', group: '基础资料' },
  { key: 'master_data.parties.create', label: '往来单位：新增单一角色单位', group: '基础资料' },
  { key: 'master_data.products.create', label: '产品：新增', group: '基础资料' },
  { key: 'master_data.manage', label: '基础资料：编辑、停用与删除', group: '基础资料' },
  { key: 'deals.manage', label: '业务：新建与维护', group: '业务与合同' },
  { key: 'contracts.manage', label: '合同：新建、修订与执行依据维护', group: '业务与合同' },
  { key: 'executions.record', label: '订单：登记', group: '执行与成本' },
  { key: 'freight.record', label: '运费：登记与分摊', group: '执行与成本' },
  { key: 'documents.upload', label: '附件：上传与版本更新', group: '执行与成本' },
  { key: 'settlements.manage', label: '结算：核对、确认、重开与调整', group: '结算与分析' },
  { key: 'reporting.rebuild', label: '经营报表：重建投影', group: '结算与分析' },
] as const

export type RicherPermissionKey = (typeof richerPermissionCatalog)[number]['key']
export type RicherPermissionOverrides = {
  allow: RicherPermissionKey[]
  deny: RicherPermissionKey[]
}

const allPermissionKeys = richerPermissionCatalog.map((item) => item.key)
const permissionKeySet = new Set<string>(allPermissionKeys)
const permissionOrder = new Map(allPermissionKeys.map((key, index) => [key, index]))

const roleDefaultPermissions: Record<RicherRole, RicherPermissionKey[]> = {
  admin: allPermissionKeys,
  finance: allPermissionKeys,
  sales: [
    'master_data.customer_groups.create',
    'master_data.parties.create',
    'master_data.products.create',
    'deals.manage',
    'contracts.manage',
    'executions.record',
    'freight.record',
    'documents.upload',
  ],
}

export const richerRolePermissionDefaults = (['admin', 'finance', 'sales'] as const).map((role) => ({
  role,
  label: role === 'admin' ? '管理员' : role === 'finance' ? '财务' : '业务员',
  defaultPermissionKeys: [...roleDefaultPermissions[role]],
}))

function orderedPermissionKeys(keys: Iterable<RicherPermissionKey>) {
  return [...new Set(keys)].sort(
    (left, right) => (permissionOrder.get(left) ?? 0) - (permissionOrder.get(right) ?? 0),
  )
}

export function isRicherPermissionKey(value: unknown): value is RicherPermissionKey {
  return typeof value === 'string' && permissionKeySet.has(value)
}

export function defaultRicherPermissionKeysForRole(role: RicherRole): RicherPermissionKey[] {
  return [...roleDefaultPermissions[role]]
}

export function normalizeRicherPermissionOverrides(value: unknown): RicherPermissionOverrides {
  const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const allow = Array.isArray(record.allow) ? record.allow.filter(isRicherPermissionKey) : []
  const deny = Array.isArray(record.deny) ? record.deny.filter(isRicherPermissionKey) : []
  const denySet = new Set(deny)
  return {
    allow: orderedPermissionKeys(allow.filter((key) => !denySet.has(key))),
    deny: orderedPermissionKeys(deny),
  }
}

export function resolveRicherPermissionKeys(
  role: RicherRole,
  overrides: RicherPermissionOverrides = { allow: [], deny: [] },
  options: { locked?: boolean } = {},
): RicherPermissionKey[] {
  if (options.locked) return [...allPermissionKeys]
  const effective = new Set(defaultRicherPermissionKeysForRole(role))
  for (const key of overrides.allow) effective.add(key)
  for (const key of overrides.deny) effective.delete(key)
  return orderedPermissionKeys(effective)
}

export function richerPermissionKeysForActor(actor: RicherActor): RicherPermissionKey[] {
  return actor.permissionKeys ?? defaultRicherPermissionKeysForRole(actor.role)
}

export function hasRicherPermission(actor: RicherActor, key: RicherPermissionKey) {
  return richerPermissionKeysForActor(actor).includes(key)
}

export function richerPagePermissionState(input: {
  role: RicherRole
  overrides: RicherPermissionOverrides
  targetIsPlatformAdmin: boolean
}) {
  const locked = input.targetIsPlatformAdmin
  return {
    catalog: richerPermissionCatalog,
    role: locked ? 'admin' as const : input.role,
    roleLabel: locked ? '管理员' : input.role === 'finance' ? '财务' : input.role === 'sales' ? '业务员' : '管理员',
    roleDefaultPermissionKeys: defaultRicherPermissionKeysForRole(locked ? 'admin' : input.role),
    overrides: locked ? { allow: [], deny: [] } : input.overrides,
    effectivePermissionKeys: resolveRicherPermissionKeys(input.role, input.overrides, { locked }),
    locked,
  }
}
