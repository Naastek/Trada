import { Boxes, ClipboardList, Cog, FileClock, Home, Package, Search, Table2, Users, Warehouse } from 'lucide-react'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { readAllowedSearchParam } from '@trada/shared/navigationState'
import { User } from './types'
export type NavItem = {
  id: string
  label: string
  icon: typeof Home
  adminOnly?: boolean
  roles?: string[]
  permissionKey?: string
  /** An explicit grant for any listed key exposes a composite workspace. */
  permissionKeysAny?: string[]
}

export type NavGroup = {
  label: string
  items: NavItem[]
}

export const navGroups: NavGroup[] = [
  {
    label: '工作台',
    items: [
      { id: 'full_matrix', label: '全盘透视', icon: Table2, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'], permissionKey: 'workbench.full_matrix.read' },
      { id: 'shortage_worklist', label: '补货队列', icon: Search, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_singapore'], permissionKey: 'workbench.shortage_worklist.read' },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'inventory', label: '库存与在途', icon: Warehouse, roles: ['admin', 'sales_assistant', 'upstream_china', 'upstream_singapore', 'key_account'], permissionKeysAny: ['entry.inventory.read', 'entry.shipments.read'] },
      { id: 'demands', label: '计划与订单', icon: ClipboardList, roles: ['admin', 'planner', 'sales_assistant', 'key_account'], permissionKeysAny: ['entry.demands.read', 'entry.outbound_registration.read'] },
    ],
  },
  {
    label: '配置系统',
    items: [
      { id: 'customer_workbench', label: '客户管理', icon: Users, roles: ['admin', 'planner'], permissionKey: 'config.customer_workbench.read' },
      { id: 'products', label: '产品管理', icon: Package, roles: ['admin', 'planner'], permissionKey: 'config.master_data.read' },
      { id: 'warehouses', label: '仓库管理', icon: Boxes, roles: ['admin', 'planner'], permissionKey: 'config.master_data.read' },
      { id: 'settings', label: '系统设置', icon: Cog, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_china', 'upstream_singapore'], permissionKey: 'system.settings.read' },
      { id: 'logs', label: '操作日志', icon: FileClock, roles: ['admin', 'planner'], permissionKey: 'system.operation_logs.read' },
    ],
  },
]

export const defaultActiveView = 'full_matrix'
export function defaultActiveViewForRole(role: string) {
  if (role === 'upstream_china') return 'inventory'
  if (role === 'upstream_singapore') return 'inventory'
  return defaultActiveView
}
export const APP_SWITCH_OPTIONS = appSwitchOptionsFor('stoka')
export const activeViewStoragePrefix = 'stoka:active-view:'
const legacyWorkbenchViews = new Set(['coverage_board', 'warehouse_inventory'])
const legacyViewReplacements = new Map([['master', 'products']])
const urlViewIds = [
  ...navGroups.flatMap((group) => group.items.map((item) => item.id)),
  'shipments',
  'outbound_registration',
  'sku_trend',
  ...legacyViewReplacements.keys(),
  ...legacyWorkbenchViews,
] as const
type NavigationOptions = {
  allowInternalDemo?: boolean
}
type NavigationUserInput = User | string

function allowsInternalDemo(options?: NavigationOptions) {
  return options?.allowInternalDemo ?? import.meta.env.DEV
}

export function activeViewStorageKey(user: User) {
  return `${activeViewStoragePrefix}${user.id || user.username}`
}

function explicitPermissionKeys(user: User): string[] | null {
  const keys = user.modulePermissions?.effectivePermissionKeys
  return Array.isArray(keys) ? keys : null
}

function navigationUser(input: NavigationUserInput): User {
  if (typeof input !== 'string') return input

  return {
    id: '',
    username: input,
    displayName: input,
    role: input,
  }
}

export function hasStokaPermission(user: User, permissionKey: string, fallbackRoles: string[] = ['admin']) {
  const keys = explicitPermissionKeys(user)
  if (keys) return keys.includes(permissionKey)

  return fallbackRoles.includes(user.role)
}

export function canAccessNavItem(item: NavItem, input: NavigationUserInput) {
  const user = navigationUser(input)
  if (item.adminOnly && user.role !== 'admin') {
    return false
  }

  if (item.permissionKeysAny && explicitPermissionKeys(user)) {
    return item.permissionKeysAny.some((permissionKey) => hasStokaPermission(user, permissionKey, item.roles ?? ['admin']))
  }

  if (item.permissionKey && explicitPermissionKeys(user)) {
    return hasStokaPermission(user, item.permissionKey, item.roles ?? ['admin'])
  }

  return item.roles ? item.roles.includes(user.role) : true
}

export function canAccessView(viewId: string, input: NavigationUserInput, options?: NavigationOptions) {
  const user = navigationUser(input)
  if (viewId === 'component_demo') return allowsInternalDemo(options)
  if (viewId === 'shipments') return canAccessView('inventory', user, options)
  if (viewId === 'outbound_registration') return canAccessView('demands', user, options)
  return navGroups.some((group) => group.items.some((item) => item.id === viewId && canAccessNavItem(item, user)))
}

export function defaultActiveViewForUser(user: User) {
  const firstAllowedItem = navGroups.flatMap((group) => group.items).find((item) => canAccessNavItem(item, user))
  return firstAllowedItem?.id ?? defaultActiveViewForRole(user.role)
}

export function readStoredActiveView(user: User, options?: NavigationOptions) {
  try {
    if (window.location.pathname.endsWith('/_components') && allowsInternalDemo(options)) {
      return 'component_demo'
    }
    const urlView = readAllowedSearchParam('view', urlViewIds)
    const requestedView = urlView || localStorage.getItem(activeViewStorageKey(user))
    const replacedView = requestedView ? legacyViewReplacements.get(requestedView) ?? requestedView : requestedView
    const storedView = replacedView && legacyWorkbenchViews.has(replacedView) ? defaultActiveView : replacedView
    if (storedView === 'sku_trend' && canAccessView('full_matrix', user, options)) return storedView
    return storedView && canAccessView(storedView, user, options) ? storedView : defaultActiveViewForUser(user)
  } catch {
    return defaultActiveViewForUser(user)
  }
}

export type WorkbenchSubview = 'overview' | 'matrix' | 'supply_demand_table' | 'warehouse_pool'
const workbenchSubviews = new Set<WorkbenchSubview>(['overview', 'matrix', 'supply_demand_table', 'warehouse_pool'])

export function readWorkbenchSubview(): WorkbenchSubview {
  return readAllowedSearchParam('subview', [...workbenchSubviews]) ?? 'matrix'
}

export function writeStoredActiveView(user: User, viewId: string) {
  try {
    localStorage.setItem(activeViewStorageKey(user), viewId)
  } catch {
    // Ignore storage failures so navigation still works in restricted browser modes.
  }
}
