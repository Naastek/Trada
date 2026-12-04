import type { PactaActor, PactaRole } from './auth.js'

export const PACTA_PERMISSION_CATALOG = [
  { key: 'pacta.fulfillment.read', label: '履约台账与单据：查看', group: '履约制单' },
  { key: 'pacta.fulfillment.write', label: '履约制单与排车：编辑', group: '履约制单' },
  { key: 'pacta.contracts.read', label: '合同台账与对账：查看', group: '合同与对账' },
  { key: 'pacta.contracts.write', label: '合同归组与运费杂费：编辑', group: '合同与对账' },
  { key: 'pacta.contracts.assign_owner', label: '合同归组：指派业务负责人', group: '合同与对账' },
  { key: 'pacta.invoices.submit', label: '发票单据：上传与提交核验', group: '合同与对账' },
  { key: 'pacta.customer_scope.all', label: '往来集团范围：查看全部集团', group: '数据范围与治理' },
  { key: 'pacta.signature.manage', label: '个人签名：维护', group: '印章与签名' },
  { key: 'pacta.admin.stamps', label: '企业印章：管理', group: '印章与签名' },
  { key: 'pacta.admin.rules', label: '履约规则配置：管理', group: '数据范围与治理' },
  { key: 'pacta.admin.sync', label: '同步状态与重匹配：管理', group: '数据范围与治理' },
  { key: 'pacta.admin.users', label: '成员权限配置：管理', group: '数据范围与治理' },
] as const

export type PactaPermissionKey = (typeof PACTA_PERMISSION_CATALOG)[number]['key']

export interface PactaPermissionOverrides {
  allow: PactaPermissionKey[]
  deny: PactaPermissionKey[]
}

const allPermissionKeys: PactaPermissionKey[] = PACTA_PERMISSION_CATALOG.map((item) => item.key)
const permissionKeySet = new Set<string>(allPermissionKeys)
const permissionOrder = new Map(allPermissionKeys.map((key, index) => [key, index]))

const roleDefaultPermissions: Record<PactaRole, PactaPermissionKey[]> = {
  admin: [...allPermissionKeys],
  dispatcher: [
    'pacta.fulfillment.read',
    'pacta.fulfillment.write',
    'pacta.contracts.read',
    'pacta.contracts.write',
    'pacta.invoices.submit',
    'pacta.signature.manage',
  ],
}

export const PACTA_ROLE_PERMISSION_DEFAULTS = (['admin', 'dispatcher'] as const).map((role) => ({
  role,
  label: role === 'admin' ? '管理员' : '履约制单员',
  defaultPermissionKeys: [...roleDefaultPermissions[role]],
}))

export function isPactaPermissionKey(value: unknown): value is PactaPermissionKey {
  return typeof value === 'string' && permissionKeySet.has(value)
}

export function allPactaPermissionKeys(): PactaPermissionKey[] {
  return [...allPermissionKeys]
}

export function defaultPactaPermissionKeysForRole(role: PactaRole): PactaPermissionKey[] {
  return [...roleDefaultPermissions[role]]
}

function sortPermissionKeys(keys: Iterable<PactaPermissionKey>): PactaPermissionKey[] {
  return [...new Set(keys)].sort(
    (left, right) => (permissionOrder.get(left) ?? 0) - (permissionOrder.get(right) ?? 0),
  )
}

export function normalizePactaPermissionOverrides(value: unknown): PactaPermissionOverrides {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const allow = Array.isArray(record.allow) ? record.allow.filter(isPactaPermissionKey) : []
  const deny = Array.isArray(record.deny) ? record.deny.filter(isPactaPermissionKey) : []
  const denySet = new Set(deny)
  return {
    allow: sortPermissionKeys(allow.filter((key) => !denySet.has(key))),
    deny: sortPermissionKeys(deny),
  }
}

export function computePactaOverridesForEffectiveKeys(
  role: PactaRole,
  desiredKeys: readonly PactaPermissionKey[],
): PactaPermissionOverrides {
  const defaultSet = new Set(defaultPactaPermissionKeysForRole(role))
  const desiredSet = new Set(desiredKeys)
  const allow = [...desiredSet].filter((key) => !defaultSet.has(key))
  const deny = [...defaultSet].filter((key) => !desiredSet.has(key))
  return {
    allow: sortPermissionKeys(allow),
    deny: sortPermissionKeys(deny),
  }
}

export function resolvePactaPermissionKeys(
  role: PactaRole,
  overrides: PactaPermissionOverrides = { allow: [], deny: [] },
  options: { locked?: boolean } = {},
): PactaPermissionKey[] {
  if (options.locked) return [...allPermissionKeys]
  const effective = new Set(defaultPactaPermissionKeysForRole(role))
  for (const key of overrides.allow) effective.add(key)
  for (const key of overrides.deny) effective.delete(key)
  return sortPermissionKeys(effective)
}

export function pactaPermissionKeysForActor(actor: PactaActor): PactaPermissionKey[] {
  if (actor.isPlatformAdmin) return [...allPermissionKeys]
  return actor.permissionKeys ?? defaultPactaPermissionKeysForRole(actor.role)
}

export function hasPactaPermission(actor: PactaActor, key: PactaPermissionKey): boolean {
  return pactaPermissionKeysForActor(actor).includes(key)
}

export function pactaPagePermissionState(input: {
  role: PactaRole
  overrides: PactaPermissionOverrides
  targetIsPlatformAdmin: boolean
}) {
  const locked = input.targetIsPlatformAdmin
  const effectiveRole: PactaRole = locked ? 'admin' : input.role
  return {
    catalog: PACTA_PERMISSION_CATALOG,
    role: effectiveRole,
    roleLabel: effectiveRole === 'admin' ? '管理员' : '履约制单员',
    roleDefaultPermissionKeys: defaultPactaPermissionKeysForRole(effectiveRole),
    overrides: locked ? { allow: [], deny: [] } : input.overrides,
    effectivePermissionKeys: resolvePactaPermissionKeys(input.role, input.overrides, { locked }),
    locked,
  }
}
