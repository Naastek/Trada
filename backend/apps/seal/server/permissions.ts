import { HttpError } from './httpError.js'

export const SEAL_PERMISSION_CATALOG = [
  { key: 'page.workbench', label: '工作台', group: '页面' },
  { key: 'page.drafts', label: '收件箱', group: '页面' },
  { key: 'page.archive', label: '用印归档', group: '页面' },
  { key: 'page.assets', label: '印章与签名', group: '页面' },
  { key: 'page.feishu.manage', label: '飞书集成', group: '页面' },
  { key: 'case.read', label: '查看用印记录', group: '用印流程' },
  { key: 'case.read_all', label: '查看与管理全局用印记录', group: '用印流程' },
  { key: 'case.search', label: '搜索用印归档', group: '用印归档' },
  { key: 'case.create', label: '新建用印', group: '用印流程' },
  { key: 'case.update', label: '编辑用印信息', group: '用印流程' },
  { key: 'case.delete_draft', label: '删除待办/草稿', group: '用印流程' },
  { key: 'case.approval_proof.manage', label: 'OA 审批截图维护', group: '用印流程' },
  { key: 'case.source_file.manage', label: '合同文件维护', group: '用印流程' },
  { key: 'case.layers.manage', label: '用印图层编辑', group: '用印工具' },
  { key: 'case.finalize', label: '正式提交归档', group: '用印流程' },
  { key: 'case.download_pdf', label: '下载归档 PDF', group: '用印归档' },
  { key: 'asset.read', label: '查看印章与签名', group: '印章与签名' },
  { key: 'asset.stamp.use', label: '使用企业印章', group: '用印工具' },
  { key: 'asset.signature.use', label: '使用个人签名', group: '印章与签名' },
  { key: 'asset.signature.manage', label: '个人签名维护', group: '印章与签名' },
  { key: 'asset.stamp.manage', label: '企业印章维护', group: '印章与签名' },
  { key: 'asset.folder.manage', label: '印章文件夹维护', group: '印章与签名' },
  { key: 'audit.read', label: '查看变更记录', group: '审计' },
] as const

export type SealPermissionKey = (typeof SEAL_PERMISSION_CATALOG)[number]['key']
export type SealPermissionEffect = 'allow' | 'deny'
export type SealRole = 'admin' | 'operator'

export interface SealPermissionOverride {
  key: SealPermissionKey
  effect: SealPermissionEffect
}

export interface SealRoleDefinition {
  role: SealRole
  label: string
  defaultPermissions: SealPermissionKey[]
}

const allPermissionKeys = SEAL_PERMISSION_CATALOG.map((permission) => permission.key) as SealPermissionKey[]
const permissionLabels = new Map(SEAL_PERMISSION_CATALOG.map((permission) => [permission.key, permission.label]))
const permissionKeySet = new Set<string>(allPermissionKeys)

export const SEAL_ROLE_CATALOG: SealRoleDefinition[] = [
  {
    role: 'admin',
    label: 'Seal 管理员',
    defaultPermissions: allPermissionKeys,
  },
  {
    role: 'operator',
    label: '用印员',
    defaultPermissions: [
      'page.workbench',
      'page.drafts',
      'page.archive',
      'page.assets',
      'case.read',
      'case.search',
      'case.create',
      'case.update',
      'case.delete_draft',
      'case.approval_proof.manage',
      'case.source_file.manage',
      'case.layers.manage',
      'case.finalize',
      'case.download_pdf',
      'asset.read',
      'asset.stamp.use',
      'asset.signature.use',
      'asset.signature.manage',
    ],
  },
]

const roleSet = new Set<string>(SEAL_ROLE_CATALOG.map((role) => role.role))

export function isSealRole(value: string): value is SealRole {
  return roleSet.has(value)
}

export function roleFromDatabase(value: string): SealRole {
  // Historical viewer profiles become operators without rewriting production data.
  if (value === 'viewer') return 'operator'
  if (isSealRole(value)) return value
  throw new Error(`Unsupported persisted Seal role: ${value}`)
}

export function roleFromPayload(value: unknown): SealRole {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!isSealRole(normalized)) {
    throw new HttpError(400, 'Seal 角色无效')
  }

  return normalized
}

export function permissionKeyFromPayload(value: unknown): SealPermissionKey {
  if (typeof value !== 'string' || !permissionKeySet.has(value.trim())) {
    throw new HttpError(400, 'Seal 权限键无效')
  }

  return value.trim() as SealPermissionKey
}

export function permissionEffectFromPayload(value: unknown): SealPermissionEffect {
  if (value === 'allow' || value === 'deny') {
    return value
  }

  throw new HttpError(400, 'Seal 权限覆盖类型无效')
}

export function normalizePermissionOverrides(value: unknown): SealPermissionOverride[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, 'overrides 必须是权限覆盖数组')
  }

  const byKey = new Map<SealPermissionKey, SealPermissionEffect>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'overrides 必须是权限覆盖数组')
    }
    const override = item as { key?: unknown; effect?: unknown }
    byKey.set(permissionKeyFromPayload(override.key), permissionEffectFromPayload(override.effect))
  }

  return Array.from(byKey.entries())
    .map(([key, effect]) => ({ key, effect }))
    .sort((left, right) => left.key.localeCompare(right.key))
}

export function defaultPermissionsForRole(role: SealRole): SealPermissionKey[] {
  return [...(SEAL_ROLE_CATALOG.find((item) => item.role === role)?.defaultPermissions ?? [])]
}

export function computeSealOverridesForEffectiveKeys(
  role: SealRole,
  desiredKeys: readonly SealPermissionKey[],
): SealPermissionOverride[] {
  const defaultSet = new Set(defaultPermissionsForRole(role))
  const desiredSet = new Set(desiredKeys)
  const overrides: SealPermissionOverride[] = []
  for (const key of allPermissionKeys) {
    const inDefault = defaultSet.has(key)
    const inDesired = desiredSet.has(key)
    if (!inDefault && inDesired) {
      overrides.push({ key, effect: 'allow' })
    } else if (inDefault && !inDesired) {
      overrides.push({ key, effect: 'deny' })
    }
  }
  return overrides.sort((left, right) => left.key.localeCompare(right.key))
}

export function effectivePermissionsForRole(role: SealRole, overrides: SealPermissionOverride[], locked = false): SealPermissionKey[] {
  if (locked) {
    return [...allPermissionKeys]
  }

  const effective = new Set<SealPermissionKey>(defaultPermissionsForRole(role))
  for (const override of overrides) {
    if (override.effect === 'allow') {
      effective.add(override.key)
    } else {
      effective.delete(override.key)
    }
  }

  return allPermissionKeys.filter((key) => effective.has(key))
}

export function permissionLabel(key: SealPermissionKey): string {
  return permissionLabels.get(key) ?? key
}
