import type { NextFunction, Request, Response } from 'express'
import { badRequest, forbidden, unauthorized } from '../../shared/errors.js'
import type { CurrentUser, PlatformAuthRequestContext, Queryable, Role } from '../../shared/types.js'

export const CUSTOMER_OPERATION_ROLES: Role[] = ['admin', 'planner', 'sales_assistant', 'key_account']
export const WORKBENCH_READ_ROLES: Role[] = [
  'admin',
  'planner',
  'sales_assistant',
  'key_account',
  'dashboard_viewer',
]
export const REPLENISHMENT_RECOMMENDATION_READ_ROLES: Role[] = [
  ...WORKBENCH_READ_ROLES,
  'upstream_singapore',
]
export const INVENTORY_READ_ROLES: Role[] = [...WORKBENCH_READ_ROLES, 'upstream_china']
export const SHIPMENT_READ_ROLES: Role[] = [...WORKBENCH_READ_ROLES, 'upstream_singapore']
export const INVENTORY_WRITE_ROLES: Role[] = ['admin', 'sales_assistant', 'upstream_china']

export const permissionCatalog = [
  { key: 'workbench.full_matrix.read', label: '全盘透视：查看', group: '工作台' },
  { key: 'workbench.shortage_worklist.read', label: '全盘透视（补货建议）：查看', group: '工作台' },
  { key: 'workbench.shortage_worklist.write', label: '全盘透视（补货建议）：处置', group: '工作台' },
  { key: 'workbench.sku_timeline.read', label: '产品时间线：查看', group: '工作台' },
  { key: 'entry.inventory.read', label: '库存与在途：查看', group: '数据录入' },
  { key: 'entry.inventory.write', label: '库存与在途：编辑', group: '数据录入' },
  { key: 'entry.demands.read', label: '客户计划：查看', group: '数据录入' },
  { key: 'entry.demands.write', label: '客户计划：编辑', group: '数据录入' },
  { key: 'entry.outbound_registration.read', label: '客户订单：查看', group: '数据录入' },
  { key: 'entry.outbound_registration.write', label: '客户订单：编辑', group: '数据录入' },
  { key: 'entry.shipments.read', label: '库存与在途（船期）：查看', group: '数据录入' },
  { key: 'entry.shipments.write', label: '库存与在途（船期）：编辑', group: '数据录入' },
  { key: 'config.customer_workbench.read', label: '往来集团：查看', group: 'Folio' },
  { key: 'config.customer_workbench.write', label: '往来集团：维护', group: 'Folio' },
  { key: 'config.master_data.read', label: '产品与仓库：查看', group: 'Folio' },
  { key: 'config.master_data.write', label: '产品与仓库：维护', group: 'Folio' },
  { key: 'config.master_data.hard_delete', label: '产品与仓库：彻底删除', group: 'Folio' },
  { key: 'system.settings.read', label: 'Stoka 设置：查看', group: '设置与管理' },
  { key: 'system.parameters.manage', label: '业务规则：维护', group: '设置与管理' },
  { key: 'system.backups.manage', label: '备份与恢复：管理', group: '设置与管理' },
  { key: 'system.operation_logs.read', label: '操作日志：查看', group: '设置与管理' },
  { key: 'system.customer_scope.manage', label: '用户往来集团范围：维护', group: '设置与管理' },
  { key: 'scope.customers.all', label: '往来集团范围：查看全部集团', group: '设置与管理' },
  { key: 'system.business_calendar.manage', label: '业务日历：维护', group: '系统功能' },
  { key: 'system.calculation.run', label: '计算任务：执行', group: '系统功能' },
  { key: 'system.calculation_history.read', label: '计算历史：查看', group: '系统功能' },
] as const

export type PermissionKey = (typeof permissionCatalog)[number]['key']
export type PermissionOverrideEffect = 'allow' | 'deny'
export type PermissionOverrides = {
  allow: PermissionKey[]
  deny: PermissionKey[]
}

// This is presentation metadata for Stoka-owned roles. It deliberately lives
// beside the default permission definitions so management adapters do not
// maintain a second, divergent role vocabulary.
export const stokaRoleCatalog: ReadonlyArray<{ role: Role; label: string }> = [
  { role: 'admin', label: '管理员' },
  { role: 'planner', label: '计划员' },
  { role: 'sales_assistant', label: '销售助理' },
  { role: 'key_account', label: 'KA' },
  { role: 'upstream_china', label: '库存更新员' },
  { role: 'upstream_singapore', label: '船期计划员' },
  { role: 'dashboard_viewer', label: '总览看板' },
]

const permissionCatalogByKey = new Map(permissionCatalog.map((item) => [item.key, item]))
const permissionOrder = new Map(permissionCatalog.map((item, index) => [item.key, index]))
const allPermissionKeys = permissionCatalog.map((item) => item.key)
const protectedPermissionOverrideKeys = new Set<PermissionKey>([
  'system.parameters.manage',
  'system.backups.manage',
])

const roleDefaultPermissions: Record<Role, PermissionKey[]> = {
  admin: allPermissionKeys,
  planner: [
    'workbench.full_matrix.read',
    'workbench.shortage_worklist.read',
    'workbench.shortage_worklist.write',
    'workbench.sku_timeline.read',
    'entry.inventory.read',
    'entry.demands.read',
    'entry.demands.write',
    'entry.outbound_registration.read',
    'entry.outbound_registration.write',
    'entry.shipments.read',
    'config.customer_workbench.read',
    'config.customer_workbench.write',
    'config.master_data.read',
    'config.master_data.write',
    'system.settings.read',
    'system.operation_logs.read',
    'system.business_calendar.manage',
    'system.calculation.run',
    'system.calculation_history.read',
  ],
  sales_assistant: [
    'workbench.full_matrix.read',
    'workbench.shortage_worklist.read',
    'workbench.sku_timeline.read',
    'entry.inventory.read',
    'entry.inventory.write',
    'entry.demands.read',
    'entry.demands.write',
    'entry.outbound_registration.read',
    'entry.outbound_registration.write',
    'entry.shipments.read',
    'entry.shipments.write',
    'system.settings.read',
  ],
  key_account: [
    'workbench.full_matrix.read',
    'workbench.shortage_worklist.read',
    'workbench.sku_timeline.read',
    'entry.inventory.read',
    'entry.demands.read',
    'entry.demands.write',
    'entry.outbound_registration.read',
    'entry.outbound_registration.write',
    'entry.shipments.read',
    'system.settings.read',
  ],
  upstream_china: [
    'entry.inventory.read',
    'entry.inventory.write',
    'system.settings.read',
  ],
  upstream_singapore: [
    'workbench.shortage_worklist.read',
    'entry.shipments.read',
    'entry.shipments.write',
    'system.settings.read',
  ],
  dashboard_viewer: [
    'workbench.full_matrix.read',
    'workbench.shortage_worklist.read',
    'workbench.sku_timeline.read',
    'system.settings.read',
  ],
}

function sortPermissionKeys(keys: Iterable<PermissionKey>): PermissionKey[] {
  return [...new Set(keys)].sort((left, right) => (permissionOrder.get(left) ?? 0) - (permissionOrder.get(right) ?? 0))
}

export function isPermissionKey(value: string): value is PermissionKey {
  return permissionCatalogByKey.has(value as PermissionKey)
}

export function allStokaPermissionKeys(): PermissionKey[] {
  return [...allPermissionKeys]
}

export function isProtectedPermissionOverrideKey(key: PermissionKey): boolean {
  return protectedPermissionOverrideKeys.has(key)
}

export function defaultPermissionKeysForRole(role: Role): PermissionKey[] {
  return [...roleDefaultPermissions[role]]
}

export function computeStokaOverridesForEffectiveKeys(
  role: Role,
  desiredKeys: readonly PermissionKey[],
): PermissionOverrides {
  const defaultSet = new Set(defaultPermissionKeysForRole(role))
  const desiredSet = new Set(desiredKeys)
  return {
    allow: sortPermissionKeys([...desiredSet].filter((key) => !defaultSet.has(key) && !isProtectedPermissionOverrideKey(key))),
    deny: sortPermissionKeys([...defaultSet].filter((key) => !desiredSet.has(key) && !isProtectedPermissionOverrideKey(key))),
  }
}

export function resolveEffectivePermissionKeys(
  role: Role,
  overrides: PermissionOverrides = { allow: [], deny: [] },
  options: { locked?: boolean } = {},
): PermissionKey[] {
  if (options.locked) {
    return allStokaPermissionKeys()
  }

  const effective = new Set(defaultPermissionKeysForRole(role))
  for (const key of overrides.allow) {
    if (isProtectedPermissionOverrideKey(key)) continue
    effective.add(key)
  }
  for (const key of overrides.deny) {
    if (isProtectedPermissionOverrideKey(key)) continue
    effective.delete(key)
  }
  return sortPermissionKeys(effective)
}

export async function getUserPermissionOverrides(pool: Queryable, userId: string): Promise<PermissionOverrides> {
  const result = await pool.query<{ permission_key: string; effect: PermissionOverrideEffect }>(
    `select permission_key, effect
     from user_permission_overrides
     where user_id = $1
     order by permission_key`,
    [userId],
  )
  const allow: PermissionKey[] = []
  const deny: PermissionKey[] = []
  for (const row of result.rows) {
    if (!isPermissionKey(row.permission_key)) continue
    if (isProtectedPermissionOverrideKey(row.permission_key)) continue
    if (row.effect === 'allow') {
      allow.push(row.permission_key)
    } else if (row.effect === 'deny') {
      deny.push(row.permission_key)
    }
  }
  return {
    allow: sortPermissionKeys(allow),
    deny: sortPermissionKeys(deny),
  }
}

export async function getEffectivePermissionKeys(pool: Queryable, user: CurrentUser): Promise<PermissionKey[]> {
  return resolveEffectivePermissionKeys(
    user.role,
    await getUserPermissionOverrides(pool, user.id),
    { locked: user.isPlatformAdmin === true },
  )
}

declare module 'express-session' {
  interface SessionData {
    userId?: string
  }
}

declare global {
  namespace Express {
    interface Request {
      currentUser?: CurrentUser
      platformAuth?: PlatformAuthRequestContext
      pool: Queryable
    }
  }
}

export async function loadCurrentUser(request: Request, _response: Response, next: NextFunction) {
  const userId = request.session.userId
  if (!userId) {
    next()
    return
  }
  const result = await request.pool.query<{
    id: string
    username: string
    display_name: string
    role: Role
  }>(
    `select id, username, display_name, role
     from users
     where id = $1 and status = 'active'`,
    [userId],
  )
  const row = result.rows[0]
  if (row) {
    request.currentUser = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
    }
  }
  next()
}

export function requireAuth(request: Request, _response: Response, next: NextFunction) {
  if (!request.currentUser) {
    unauthorized()
  }
  next()
}

export function requireRole(...roles: Role[]) {
  return (request: Request, _response: Response, next: NextFunction) => {
    if (!request.currentUser) {
      unauthorized()
    }
    if (!roles.includes(request.currentUser.role)) {
      forbidden()
    }
    next()
  }
}

export function requireAnyPermission(...keys: PermissionKey[]) {
  return async (request: Request, _response: Response, next: NextFunction) => {
    try {
      if (!request.currentUser) {
        unauthorized()
      }
      const effective = await getEffectivePermissionKeys(request.pool, request.currentUser)
      if (!keys.some((key) => effective.includes(key))) {
        forbidden()
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function requireAllPermissions(...keys: PermissionKey[]) {
  return async (request: Request, _response: Response, next: NextFunction) => {
    try {
      if (!request.currentUser) {
        unauthorized()
      }
      const effective = await getEffectivePermissionKeys(request.pool, request.currentUser)
      if (!keys.every((key) => effective.includes(key))) {
        forbidden()
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function requirePermission(key: PermissionKey) {
  return requireAnyPermission(key)
}

export function canManageMasterData(user: CurrentUser): boolean {
  return user.role === 'admin' || user.role === 'planner'
}

export type CustomerScope = {
  restricted: boolean
  customerIds: string[]
}

const MAX_CUSTOMER_FILTER_IDS = 500
const MAX_CUSTOMER_FILTER_ID_LENGTH = 128

function parseRequestedCustomerIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  const segments = Array.isArray(value) ? value : [value]
  if (segments.length === 0 || segments.some((segment) => typeof segment !== 'string')) {
    badRequest('customerIds 必须是逗号分隔的客户 ID')
  }
  const ids = (segments as string[]).flatMap((segment) => segment.split(',')).map((id) => id.trim())
  if (ids.length === 0 || ids.some((id) => !id || id.length > MAX_CUSTOMER_FILTER_ID_LENGTH)) {
    badRequest('customerIds 包含无效的客户 ID')
  }
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length > MAX_CUSTOMER_FILTER_IDS) {
    badRequest(`customerIds 最多包含 ${MAX_CUSTOMER_FILTER_IDS} 个客户`)
  }
  return uniqueIds
}

export async function getCustomerScope(pool: Queryable, user: CurrentUser): Promise<CustomerScope> {
  if (user.isPlatformAdmin === true) return { restricted: false, customerIds: [] }
  const effective = await getEffectivePermissionKeys(pool, user)
  if (effective.includes('scope.customers.all')) return { restricted: false, customerIds: [] }
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id
     from user_customer_scopes
     where user_id = $1
     order by customer_id`,
    [user.id],
  )
  const customerIds = result.rows.map((row) => row.customer_id)
  return { restricted: customerIds.length > 0, customerIds }
}

export async function resolveCustomerIdFilter(
  pool: Queryable,
  user: CurrentUser | undefined,
  value: unknown,
): Promise<string[] | undefined> {
  if (!user) unauthorized()
  const requestedCustomerIds = parseRequestedCustomerIds(value)
  const scope = await getCustomerScope(pool, user)
  if (requestedCustomerIds) {
    if (scope.restricted && requestedCustomerIds.some((customerId) => !scope.customerIds.includes(customerId))) {
      forbidden()
    }
    return requestedCustomerIds
  }
  return scope.restricted ? scope.customerIds : undefined
}

export async function assertCanAccessCustomer(pool: Queryable, user: CurrentUser | undefined, customerId: string) {
  if (!user) unauthorized()
  const scope = await getCustomerScope(pool, user)
  if (scope.restricted && !scope.customerIds.includes(customerId)) {
    forbidden()
  }
}

export async function customerScopeQuery(
  pool: Queryable,
  user: CurrentUser | undefined,
  column: string,
  params: unknown[] = [],
): Promise<{ clause: string; params: unknown[] }> {
  if (!user) unauthorized()
  const scope = await getCustomerScope(pool, user)
  if (!scope.restricted) return { clause: 'true', params }
  if (scope.customerIds.length === 0) return { clause: 'false', params }
  const scopedParams = [...params, ...scope.customerIds]
  const placeholders = scope.customerIds.map((_, index) => `$${params.length + index + 1}`).join(', ')
  return { clause: `${column} in (${placeholders})`, params: scopedParams }
}
