import { BarChart3, ClipboardList, Cog, FileClock, Grid3X3, History, Home, ListFilter, Package, Search, Ship, SlidersHorizontal, Truck, Users, Warehouse } from 'lucide-react'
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
      { id: 'weekly_matrix', label: '周度矩阵', icon: Grid3X3 },
      { id: 'snapshot_diff', label: '快照对比', icon: History, roles: ['admin', 'planner'] },
    ],
  },
  {
    label: '数据录入',
    items: [
      { id: 'demands', label: '客户需求', icon: ClipboardList },
      { id: 'outbound_registration', label: '出库登记', icon: Truck, roles: ['admin', 'planner'] },
      { id: 'inventory', label: '当前库存', icon: Warehouse },
      { id: 'shipments', label: '未来供应', icon: Ship },
      { id: 'quotas', label: '仓库额度', icon: ListFilter },
    ],
  },
  {
    label: '分析',
    items: [
      { id: 'result', label: '结果工作区', icon: Search },
      { id: 'inventoryTimeline', label: '库存水位', icon: BarChart3 },
    ],
  },
  {
    label: '配置',
    items: [
      { id: 'customer_workbench', label: '客户工作台', icon: Users },
      { id: 'master', label: '产品与仓库', icon: Package },
      { id: 'parameters', label: '参数管理', icon: SlidersHorizontal },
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
export const resultTabStoragePrefix = 'stoka:result-tab:'
export type ResultWorkspaceTab = 'shortages' | 'allocations' | 'alerts'
export const resultWorkspaceTabs: readonly ResultWorkspaceTab[] = ['shortages', 'allocations', 'alerts']

export const legacyResultViewTabs: Record<string, ResultWorkspaceTab> = {
  allocations: 'allocations',
  shortages: 'shortages',
  alerts: 'alerts',
}

export const legacyViewRedirects: Record<string, string> = {
  dashboard: 'coverage_board',
  customers: 'customer_workbench',
}

export function resultTabFromView(viewId: string): ResultWorkspaceTab | null {
  return legacyResultViewTabs[viewId] ?? null
}

export function normalizeActiveView(viewId: string) {
  if (resultTabFromView(viewId)) return 'result'
  return legacyViewRedirects[viewId] ?? viewId
}

export function activeViewStorageKey(user: User) {
  return `${activeViewStoragePrefix}${user.id || user.username}`
}

export function resultTabStorageKey(user: User) {
  return `${resultTabStoragePrefix}${user.id || user.username}`
}

export function isResultWorkspaceTab(value: string | null): value is ResultWorkspaceTab {
  return resultWorkspaceTabs.includes(value as ResultWorkspaceTab)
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
    if (storedView && legacyViewRedirects[storedView]) {
      console.warn(`[Stoka] legacy view "${storedView}" redirected to "${legacyViewRedirects[storedView]}"`)
    }
    const normalizedView = storedView ? normalizeActiveView(storedView) : ''
    return normalizedView && canAccessView(normalizedView, user.role) ? normalizedView : defaultActiveViewForRole(user.role)
  } catch {
    return defaultActiveViewForRole(user.role)
  }
}

export function readStoredResultTab(user: User): ResultWorkspaceTab {
  try {
    const storedView = localStorage.getItem(activeViewStorageKey(user))
    const legacyTab = storedView ? resultTabFromView(storedView) : null
    if (legacyTab) return legacyTab

    const storedTab = localStorage.getItem(resultTabStorageKey(user))
    return isResultWorkspaceTab(storedTab) ? storedTab : 'shortages'
  } catch {
    return 'shortages'
  }
}

export function writeStoredResultTab(user: User, tab: ResultWorkspaceTab) {
  try {
    localStorage.setItem(resultTabStorageKey(user), tab)
  } catch {
    // Ignore storage failures so tab changes still work in the current page.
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
