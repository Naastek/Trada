import { BarChart3, ClipboardList, Cog, FileClock, History, Home, Package, Search, Ship, SlidersHorizontal, Truck, Users, Warehouse } from 'lucide-react'
import { User, ThemeMode, themeModes, defaultThemeMode, themeStoragePrefix, legacyThemeStorageKey } from './types'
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
      { id: 'coverage_board', label: '覆盖看板', icon: Home },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'demands', label: '客户计划', icon: ClipboardList },
      { id: 'outbound_registration', label: '实际提货', icon: Truck, roles: ['admin', 'planner'] },
      { id: 'inventory', label: '当前库存', icon: Warehouse },
      { id: 'shipments', label: '船期安排', icon: Ship },
    ],
  },
  {
    label: '分析处理',
    items: [
      { id: 'shortage_worklist', label: '缺口处理', icon: Search },
      { id: 'sku_trend', label: 'SKU 趋势', icon: BarChart3 },
    ],
  },
  {
    label: '配置系统',
    items: [
      { id: 'customer_workbench', label: '客户工作台', icon: Users },
      { id: 'master', label: '产品与仓库', icon: Package },
      { id: 'parameters', label: '参数管理', icon: SlidersHorizontal },
      { id: 'calculation_history', label: '计算历史', icon: History, roles: ['admin', 'planner'] },
      { id: 'settings', label: '系统设置', icon: Cog },
      { id: 'logs', label: '操作日志', icon: FileClock, roles: ['admin', 'planner'] },
    ],
  },
]

export const defaultActiveView = 'coverage_board'
export function defaultActiveViewForRole(role: string) {
  void role
  return defaultActiveView
}
export const APP_SWITCH_OPTIONS = [
  { href: '/stoka/', label: 'Stoka', description: '计划', current: true },
  { href: '/formdesk/', label: 'FormDesk', description: '制单' },
  { href: '/passauth/', label: 'PassAuth', description: '账号' },
]
export const activeViewStoragePrefix = 'stoka:active-view:'

export function normalizeActiveView(viewId: string) {
  return viewId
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

export function canAccessView(viewId: string, role: string) {
  if (viewId === 'component_demo') return true
  return navGroups.some((group) => group.items.some((item) => item.id === viewId && canAccessNavItem(item, role)))
}

export function readStoredActiveView(user: User) {
  try {
    if (window.location.pathname.endsWith('/_components')) {
      return 'component_demo'
    }
    const urlView = new URLSearchParams(window.location.search).get('view')
    const storedView = urlView || localStorage.getItem(activeViewStorageKey(user))
    const normalizedView = storedView ? normalizeActiveView(storedView) : ''
    return normalizedView && canAccessView(normalizedView, user.role) ? normalizedView : defaultActiveViewForRole(user.role)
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
  return themeModes.includes(value as ThemeMode)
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
