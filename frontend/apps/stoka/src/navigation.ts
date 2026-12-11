import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Boxes, ChartNoAxesCombined, ClipboardList, Cog, FileClock, Home, Package, ReceiptText, SlidersHorizontal, Table2, Users, Warehouse } from 'lucide-react'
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
  /** All keys are required for analysis across independent business lines. */
  permissionKeysAll?: string[]
}

export type NavGroup = {
  label: string
  variant?: 'folio'
  items: NavItem[]
}

export const navGroups: NavGroup[] = [
  {
    label: '工作台',
    items: [
      {
        id: 'full_matrix',
        label: '全盘透视',
        icon: Table2,
        roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_singapore'],
        permissionKeysAny: ['workbench.full_matrix.read', 'workbench.shortage_worklist.read'],
      },
      { id: 'plan_analysis', label: '计划分析', icon: ClipboardList, roles: ['admin', 'planner', 'sales_assistant', 'key_account'], permissionKeysAll: ['entry.demands.read', 'entry.outbound_registration.read'] },
      {
        id: 'inventory_forecast',
        label: '库存预测',
        icon: ChartNoAxesCombined,
        roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_china', 'upstream_singapore'],
        permissionKeysAll: ['entry.inventory.read', 'workbench.sku_timeline.read'],
      },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'inventory', label: '库存与在途', icon: Warehouse, roles: ['admin', 'sales_assistant', 'upstream_china', 'upstream_singapore', 'key_account'], permissionKeysAny: ['entry.inventory.read', 'entry.shipments.read'] },
      { id: 'demands', label: '客户计划', icon: ClipboardList, roles: ['admin', 'planner', 'sales_assistant', 'key_account'], permissionKey: 'entry.demands.read' },
      { id: 'customer_orders', label: '客户订单', icon: ReceiptText, roles: ['admin', 'planner', 'sales_assistant', 'key_account'], permissionKey: 'entry.outbound_registration.read' },
    ],
  },
  {
    label: 'Folio',
    variant: 'folio',
    items: [
      { id: 'customer_workbench', label: '往来集团', icon: Users, roles: ['admin', 'planner'], permissionKey: 'config.customer_workbench.read' },
      { id: 'products', label: '产品', icon: Package, roles: ['admin', 'planner'], permissionKey: 'config.master_data.read' },
      { id: 'warehouses', label: '仓库', icon: Boxes, roles: ['admin', 'planner'], permissionKey: 'config.master_data.read' },
    ],
  },
  {
    label: '设置与管理',
    items: [
      { id: 'preferences', label: '偏好设置', icon: SlidersHorizontal, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_china', 'upstream_singapore'], permissionKey: 'system.settings.read' },
      { id: 'settings', label: 'Stoka 设置', icon: Cog, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_china', 'upstream_singapore'], permissionKey: 'system.settings.read' },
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
const legacyViewReplacements = new Map([['master', 'products'], ['shortage_worklist', 'full_matrix']])
const urlViewIds = [
  ...navGroups.flatMap((group) => group.items.map((item) => item.id)),
  'manual',
  'shipments',
  'outbound_registration',
  'sku_trend',
  ...legacyViewReplacements.keys(),
  ...legacyWorkbenchViews,
] as const

export type StokaManualTabKey = 'flow' | 'anatomy' | 'rules'

export function readManualTab(): StokaManualTabKey {
  const value = readAllowedSearchParam('manualTab', ['flow', 'anatomy', 'rules'] as const)
  return value ?? 'flow'
}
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

  if (item.permissionKeysAll) {
    return item.permissionKeysAll.every((permissionKey) => hasStokaPermission(user, permissionKey, item.roles ?? ['admin']))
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
  if (viewId === 'manual') return true
  const user = navigationUser(input)
  if (viewId === 'component_demo') return allowsInternalDemo(options)
  if (viewId === 'shipments') return canAccessView('inventory', user, options)
  if (viewId === 'outbound_registration') return canAccessView('customer_orders', user, options)
  if (viewId === 'shortage_worklist') {
    return hasStokaPermission(user, 'workbench.shortage_worklist.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer', 'upstream_singapore'])
  }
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
    const searchParams = new URLSearchParams(window.location.search)
    const urlSection = searchParams.get('section')
    const urlInvView = searchParams.get('invView')
    const normalizedUrlView = urlView === 'settings' && urlSection === 'preferences'
      ? 'preferences'
      : urlView === 'inventory' && urlInvView === 'dynamic'
        ? 'inventory_forecast'
        : urlView
    const requestedView = normalizedUrlView || (isReadOnlyPreviewActive() ? null : localStorage.getItem(activeViewStorageKey(user)))
    const replacedView = requestedView ? legacyViewReplacements.get(requestedView) ?? requestedView : requestedView
    const storedView = replacedView && legacyWorkbenchViews.has(replacedView) ? defaultActiveView : replacedView
    if (storedView === 'sku_trend' && hasStokaPermission(user, 'workbench.sku_timeline.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'])) return storedView
    return storedView && canAccessView(storedView, user, options) ? storedView : defaultActiveViewForUser(user)
  } catch {
    return defaultActiveViewForUser(user)
  }
}

export type WorkbenchSubview = 'overview' | 'matrix' | 'supply_demand_table' | 'shortage_processing'
const workbenchSubviews = new Set<WorkbenchSubview>(['overview', 'matrix', 'supply_demand_table', 'shortage_processing'])

export function canAccessWorkbenchSubview(subview: WorkbenchSubview, user: User) {
  if (subview === 'shortage_processing') return canAccessView('shortage_worklist', user)
  return hasStokaPermission(user, 'workbench.full_matrix.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'])
}

export function defaultWorkbenchSubviewForUser(user: User): WorkbenchSubview {
  return canAccessWorkbenchSubview('matrix', user) ? 'matrix' : 'shortage_processing'
}

export function readWorkbenchSubview(user?: User): WorkbenchSubview {
  const rawSubview = readAllowedSearchParam('subview', [...workbenchSubviews, 'warehouse_pool'])
  let storedView: string | null = null
  try {
    storedView = user && !isReadOnlyPreviewActive() ? localStorage.getItem(activeViewStorageKey(user)) : null
  } catch {
    // A blocked storage API must not prevent URL navigation.
  }
  const urlView = new URLSearchParams(window.location.search).get('view')
  const isLegacyShortageWorklist = urlView === 'shortage_worklist'
    || (!urlView && storedView === 'shortage_worklist')
  const isLegacyOverview = urlView === 'coverage_board' || urlView === 'warehouse_inventory'
  const requestedSubview = isLegacyShortageWorklist
    ? 'shortage_processing'
    : isLegacyOverview || rawSubview === 'warehouse_pool'
      ? 'overview'
      : rawSubview ?? 'matrix'
  return user && !canAccessWorkbenchSubview(requestedSubview, user) ? defaultWorkbenchSubviewForUser(user) : requestedSubview
}

export function writeStoredActiveView(user: User, viewId: string) {
  if (isReadOnlyPreviewActive()) return
  try {
    localStorage.setItem(activeViewStorageKey(user), viewId)
  } catch {
    // Ignore storage failures so navigation still works in restricted browser modes.
  }
}
