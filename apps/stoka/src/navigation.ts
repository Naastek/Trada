import { BarChart3, ClipboardList, Cog, FileClock, Home, Package, Search, Ship, Table2, Truck, Users, Warehouse } from 'lucide-react'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { isTradaThemeMode } from '@trada/ui/theme'
import { User, ThemeMode, defaultThemeMode, themeStoragePrefix, legacyThemeStorageKey } from './types'
export type NavItem = {
  id: string
  label: string
  icon: typeof Home
  adminOnly?: boolean
  roles?: string[]
}

export type NavGroup = {
  label: string
  items: NavItem[]
}

export const navGroups: NavGroup[] = [
  {
    label: '工作台',
    items: [
      { id: 'coverage_board', label: '供货总览', icon: Home, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
      { id: 'full_matrix', label: '全盘透视', icon: Table2, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
      { id: 'shortage_worklist', label: '补货清单', icon: Search, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
      { id: 'warehouse_inventory', label: '仓库库存', icon: Warehouse, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
      { id: 'sku_trend', label: '库存走势', icon: BarChart3, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'inventory', label: '当前库存', icon: Warehouse, roles: ['admin', 'sales_assistant', 'upstream_china', 'key_account'] },
      { id: 'demands', label: '客户计划', icon: ClipboardList, roles: ['admin', 'planner', 'sales_assistant', 'key_account'] },
      { id: 'outbound_registration', label: '客户订单', icon: Truck, roles: ['admin', 'planner', 'sales_assistant', 'key_account'] },
      { id: 'shipments', label: '船期安排', icon: Ship, roles: ['admin', 'sales_assistant', 'upstream_singapore', 'key_account'] },
    ],
  },
  {
    label: '配置系统',
    items: [
      { id: 'customer_workbench', label: '客户管理', icon: Users, roles: ['admin', 'planner'] },
      { id: 'master', label: '产品与仓库', icon: Package, roles: ['admin', 'planner'] },
      { id: 'settings', label: '系统设置', icon: Cog, roles: ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'] },
      { id: 'logs', label: '操作日志', icon: FileClock, roles: ['admin', 'planner'] },
    ],
  },
]

export const defaultActiveView = 'coverage_board'
export function defaultActiveViewForRole(role: string) {
  if (role === 'upstream_china') return 'inventory'
  if (role === 'upstream_singapore') return 'shipments'
  return defaultActiveView
}
export const APP_SWITCH_OPTIONS = appSwitchOptionsFor('stoka')
export const activeViewStoragePrefix = 'stoka:active-view:'
const retiredViewMap: Record<string, string> = {
  parameters: 'settings',
}
type NavigationOptions = {
  allowInternalDemo?: boolean
}

function allowsInternalDemo(options?: NavigationOptions) {
  return options?.allowInternalDemo ?? import.meta.env.DEV
}

export function normalizeActiveView(viewId: string) {
  return retiredViewMap[viewId] ?? viewId
}

export function activeViewStorageKey(user: User) {
  return `${activeViewStoragePrefix}${user.id || user.username}`
}

export function canAccessNavItem(item: NavItem, role: string) {
  if (item.adminOnly && role !== 'admin') {
    return false
  }

  return item.roles ? item.roles.includes(role) : true
}

export function canAccessView(viewId: string, role: string, options?: NavigationOptions) {
  const normalizedView = normalizeActiveView(viewId)
  if (normalizedView === 'component_demo') return allowsInternalDemo(options)
  return navGroups.some((group) => group.items.some((item) => item.id === normalizedView && canAccessNavItem(item, role)))
}

export function readStoredActiveView(user: User, options?: NavigationOptions) {
  try {
    if (window.location.pathname.endsWith('/_components') && allowsInternalDemo(options)) {
      return 'component_demo'
    }
    const urlView = new URLSearchParams(window.location.search).get('view')
    const storedView = urlView || localStorage.getItem(activeViewStorageKey(user))
    const normalizedView = storedView ? normalizeActiveView(storedView) : ''
    return normalizedView && canAccessView(normalizedView, user.role, options) ? normalizedView : defaultActiveViewForRole(user.role)
  } catch {
    return defaultActiveViewForRole(user.role)
  }
}

export function writeStoredActiveView(user: User, viewId: string) {
  try {
    localStorage.setItem(activeViewStorageKey(user), viewId)
  } catch {
    // Ignore storage failures so navigation still works in restricted browser modes.
  }
}

export function themeStorageKey(user: User) {
  return `${themeStoragePrefix}${user.id || user.username}`
}

export function isThemeMode(value: string | null): value is ThemeMode {
  return isTradaThemeMode(value)
}

export function readStoredTheme(user: User): ThemeMode {
  try {
    const storedTheme = localStorage.getItem(themeStorageKey(user))
    if (isThemeMode(storedTheme)) {
      return storedTheme
    }

    const legacyTheme = localStorage.getItem(legacyThemeStorageKey)
    if (isThemeMode(legacyTheme)) {
      return legacyTheme
    }

    if (legacyTheme === 'light') {
      return 'sage'
    }
    if (legacyTheme === 'dark') {
      return 'blue'
    }
  } catch {
    return defaultThemeMode
  }

  return defaultThemeMode
}

export function writeStoredTheme(user: User, theme: ThemeMode) {
  try {
    localStorage.setItem(themeStorageKey(user), theme)
  } catch {
    // Ignore storage failures so theme changes still apply for the current page.
  }
}
