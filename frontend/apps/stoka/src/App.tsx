import { readStoredRestoreReloginMarker, writeStoredRestoreReloginMarker, clearStoredRestoreReloginMarker } from './restoreReloginMarker'
import { useFeishuIntegrationEmbed } from '../../../integrations/feishuIdentity/useFeishuIntegrationEmbed'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { TableViewPreferenceProvider } from '../../../integrations/tableViewPreference'
import { StokaTableViewProvider } from './tableViewAdapter'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { STOKA_DATA_CHANGED_EVENT } from './api/client'
import { getPlanViewToken, PERSONAL_PLAN_RESET_EVENT, setPlanViewToken } from './planViewContext'
import { PlanPublicationNotice } from './components/PlanPublicationNotice'
import { usePlanPublication, type PlanPublicationStatus } from './hooks/usePlanPublication'
import { dataReadActivity } from './api/dataReadActivity'
import { appBrandFor } from '@trada/ui/appSwitch'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import { BookOpen, LogOut } from 'lucide-react'
import type { ManualDefaultTabKey } from '@trada/ui/visualManual'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { readSupplyDemandNavigationContext, writeSupplyDemandNavigationContext } from './supplyDemandNavigation'
import { type CustomerPlanRow, User } from './types'
import { navGroups, defaultActiveViewForUser, defaultWorkbenchSubviewForUser, APP_SWITCH_OPTIONS, canAccessNavItem, canAccessView, canAccessWorkbenchSubview, hasStokaPermission, readManualTab, readStoredActiveView, readWorkbenchSubview, writeStoredActiveView, type WorkbenchSubview } from './navigation'
import {
  SESSION_EXPIRED_EVENT,
  requestErrorStatus,
  requestErrorMessage,
  requestJson,
  RESTORE_REAUTH_REQUIRED_EVENT,
  revokePassAuthSession,
} from './api/client'
import { useAppData } from './hooks/useAppData'
import { useSessionGuard } from './hooks/useSessionGuard'
import { Page } from './components/Primitives'
import { useViewState } from './hooks/useViewState'
import { PassAuthRedirectPage, AccessDeniedPage } from './pages/auth/AuthPages'
import { dispatchToast } from './components/toastEvents'
import { PlanModelSelector } from './components/PlanModelSelector'
import { useStokaDataEvents } from './hooks/useStokaDataEvents'
import { planningCustomers } from './utils/format'
import { PlanDock } from './components/PlanDock'
import { PlanScenarioControl } from './components/PlanScenarioControl'
import { ContentRefreshTransition } from './components/ContentRefreshTransition'
import { Button } from './components/Primitives'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { SidebarFolioGroup, SidebarNavGroup, SidebarUserMenu, SidebarUserMenuAction, AppShell, MobileMenuLogoutAction, PermissionDebugFloatingNotice as PermissionDebugNotice } from '@trada/ui/shell'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { DEFAULT_PLAN_MODEL, normalizePlanModel, type PlanModel } from './planModel'
import { CUSTOMER_OPERATION_ROLES } from './demandOrderWorkspace'
import { permissionDebugAccountLabel } from './appIdentityLabels'
import { clearShellSessionSnapshot, isPassAuthDebugInLocation, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import {
  clearStokaSessionCache,
  invalidateStokaEndpointCaches,
  readCachedStokaEndpoint,
  readCachedStokaUser,
  writeCachedStokaEndpoint,
  writeCachedStokaUser,
} from './sessionDataCache'
const loadCoverageBoardPage = () => import('./pages/workbench/CoverageBoardPage').then((module) => ({ default: module.CoverageBoardPage }))
const loadFullMatrixPage = () => import('./pages/workbench/FullMatrixPage').then((module) => ({ default: module.FullMatrixPage }))
const loadSupplyDemandTablePage = () => import('./pages/workbench/SupplyDemandTablePage').then((module) => ({ default: module.SupplyDemandTablePage }))
const loadComponentDemoPage = () => import('./pages/workbench/ComponentDemoPage').then((module) => ({ default: module.ComponentDemoPage }))
const loadResultPage = () => import('./pages/analytics/ResultPage').then((module) => ({ default: module.ResultPage }))
const loadInventoryTimelinePage = () => import('./pages/analytics/InventoryTimelinePage').then((module) => ({ default: module.InventoryTimelinePage }))
const loadPlanAnalysisPage = () => import('./pages/analytics/PlanAnalysisPage').then((module) => ({ default: module.PlanAnalysisPage }))
const loadDemandOrderPage = () => import('./pages/entry/DemandOrderPage').then((module) => ({ default: module.DemandOrderPage }))
const loadCustomerOrdersPage = () => import('./pages/entry/CustomerOrdersPage').then((module) => ({ default: module.CustomerOrdersPage }))
const loadInventoryPage = () => import('./pages/entry/InventoryPage').then((module) => ({ default: module.InventoryPage }))
const loadDynamicInventoryPanel = () => import('./pages/inventory/DynamicInventoryPanel').then((module) => ({ default: module.DynamicInventoryPanel }))
const loadShipmentPage = () => import('./pages/entry/ShipmentPage').then((module) => ({ default: module.ShipmentPage }))
const loadProductPage = () => import('./pages/config/MasterDataPage').then((module) => ({ default: module.ProductPage }))
const loadWarehousePage = () => import('./pages/config/MasterDataPage').then((module) => ({ default: module.WarehousePage }))
const loadCustomerWorkbenchPage = () => import('./pages/config/CustomerWorkbenchPage').then((module) => ({ default: module.CustomerWorkbenchPage }))
const loadPreferencesPage = () => import('./pages/system/PreferencesPage').then((module) => ({ default: module.PreferencesPage }))
const loadSystemSettingsPage = () => import('./pages/system/SystemSettingsPage').then((module) => ({ default: module.SystemSettingsPage }))
const loadLogsPage = () => import('./pages/system/LogsPage').then((module) => ({ default: module.LogsPage }))
const loadStokaManualPage = () => import('./pages/manual/StokaManualPage').then((module) => ({ default: module.StokaManualPage }))

const CoverageBoardPage = lazy(loadCoverageBoardPage)
const FullMatrixPage = lazy(loadFullMatrixPage)
const SupplyDemandTablePage = lazy(loadSupplyDemandTablePage)
const ComponentDemoPage = lazy(loadComponentDemoPage)
const ResultPage = lazy(loadResultPage)
const InventoryTimelinePage = lazy(loadInventoryTimelinePage)
const PlanAnalysisPage = lazy(loadPlanAnalysisPage)
const DemandOrderPage = lazy(loadDemandOrderPage)
const CustomerOrdersPage = lazy(loadCustomerOrdersPage)
const InventoryPage = lazy(loadInventoryPage)
const DynamicInventoryPanel = lazy(loadDynamicInventoryPanel)
const ShipmentPage = lazy(loadShipmentPage)
const ProductPage = lazy(loadProductPage)
const WarehousePage = lazy(loadWarehousePage)
const CustomerWorkbenchPage = lazy(loadCustomerWorkbenchPage)
const PreferencesPage = lazy(loadPreferencesPage)
const SystemSettingsPage = lazy(loadSystemSettingsPage)
const LogsPage = lazy(loadLogsPage)
const StokaManualPage = lazy(loadStokaManualPage)

const STOKA_VIEW_PRELOAD_CONFIG: Record<string, { load: () => Promise<unknown>; priority: number }> = {
  coverage_board: { load: loadCoverageBoardPage, priority: 0 },
  full_matrix: { load: loadFullMatrixPage, priority: 0 },
  supply_demand_table: { load: loadSupplyDemandTablePage, priority: 0 },
  warehouse_inventory: { load: loadResultPage, priority: 0 },
  shortage_worklist: { load: loadPlanAnalysisPage, priority: 0 },
  demands: { load: loadDemandOrderPage, priority: 0 },
  customer_orders: { load: loadCustomerOrdersPage, priority: 0 },
  inventory: { load: loadInventoryPage, priority: 1 },
  inventory_forecast: { load: loadDynamicInventoryPanel, priority: 1 },
  shipments: { load: loadShipmentPage, priority: 1 },
  sku_trend: { load: loadInventoryTimelinePage, priority: 1 },
  products: { load: loadProductPage, priority: 1 },
  warehouses: { load: loadWarehousePage, priority: 1 },
  customer_workbench: { load: loadCustomerWorkbenchPage, priority: 1 },
  preferences: { load: loadPreferencesPage, priority: 2 },
  settings: { load: loadSystemSettingsPage, priority: 2 },
  logs: { load: loadLogsPage, priority: 2 },
  manual: { load: loadStokaManualPage, priority: 2 },
  component_demo: { load: loadComponentDemoPage, priority: 2 },
}
const PLAN_MODEL_VIEWS = new Set(['coverage_board', 'full_matrix', 'warehouse_inventory', 'shortage_worklist', 'sku_trend', 'demands', 'customer_orders', 'outbound_registration', 'inventory', 'inventory_forecast'])
const INTERNAL_DRILLDOWN_VIEWS = new Set(['sku_trend'])
const INVENTORY_WRITE_ROLES = new Set(['admin', 'sales_assistant', 'upstream_china'])
const SHIPMENT_WRITE_ROLES = new Set(['admin', 'sales_assistant', 'upstream_singapore'])
const WORKBENCH_SUBVIEWS: Array<{ id: WorkbenchSubview; label: string }> = [
  { id: 'overview', label: '总览' },
  { id: 'matrix', label: '矩阵' },
  { id: 'supply_demand_table', label: '供需明细表' },
]
function canRenderActiveView(viewId: string, user: User) {
  if (canAccessView(viewId, user)) return true
  if (!INTERNAL_DRILLDOWN_VIEWS.has(viewId)) return false
  return hasStokaPermission(user, 'workbench.sku_timeline.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'])
}
function canWriteInventory(user: User) {
  return hasStokaPermission(user, 'entry.inventory.write', [...INVENTORY_WRITE_ROLES])
}
function canReadInventory(user: User) {
  return hasStokaPermission(user, 'entry.inventory.read', ['admin', 'sales_assistant', 'upstream_china', 'key_account'])
}
function canReadTransit(user: User) {
  return hasStokaPermission(user, 'entry.shipments.read', ['admin', 'sales_assistant', 'upstream_singapore', 'key_account'])
}
function canWriteTransit(user: User) {
  return hasStokaPermission(user, 'entry.shipments.write', [...SHIPMENT_WRITE_ROLES])
}
function canUploadInventoryTransit(user: User) {
  return canWriteInventory(user) && canWriteTransit(user)
}
function removePassAuthDebugQuery() {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('passauthDebug')) {
    return
  }
  url.searchParams.delete('passauthDebug')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

function PageLoadingFallback({ children = '读取页面中' }: { children?: string }) {
  return <LoadingState variant="page" className="stoka-page-loading-fallback" message={children} />
}

function PermissionDebugFloatingNotice({
  user,
  isExiting,
  onExit,
}: {
  user: User
  isExiting: boolean
  onExit: () => void
}) {
  const permissionDebug = user.permissionDebug

  if (!permissionDebug) {
    return null
  }

  return (
    <PermissionDebugNotice
      title={`正在模拟：${permissionDebugAccountLabel(permissionDebug.target)}`}
      subtitle={`默认账号：${permissionDebugAccountLabel(permissionDebug.actor)}`}
      isExiting={isExiting}
      onExit={onExit}
    />
  )
}

type AnalysisContext = {
  customerId?: string | null
  warehouseId?: string | null
  productId?: string | null
  periodKey?: string
  from?: string
  to?: string
  rowKey?: string
}

type UserPreferenceUpdate = Partial<Pick<
  User,
  'customerScope' | 'defaultCustomerId' | 'defaultAllCustomers' | 'responsibleCustomerIds' | 'defaultCustomerIds' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers' | 'defaultPlanModel'
>>

function StokaWorkspace({
  user,
  onLogout,
  onPermissionDebugExit,
  onUserPreferencesChange,
}: {
  user: User
  onLogout: () => void
  onPermissionDebugExit: () => Promise<void>
  onUserPreferencesChange: (preferences: UserPreferenceUpdate) => void
}) {
  const [activeView, setActiveView] = useViewState(readStoredActiveView(user))
  const [visitedFolioViews, setVisitedFolioViews] = useState<Set<'products' | 'warehouses' | 'customer_workbench'>>(() => {
    const initial = new Set<'products' | 'warehouses' | 'customer_workbench'>()
    if (activeView === 'products' || activeView === 'warehouses' || activeView === 'customer_workbench') {
      initial.add(activeView)
    }
    return initial
  })
  if (
    (activeView === 'products' || activeView === 'warehouses' || activeView === 'customer_workbench') &&
    !visitedFolioViews.has(activeView)
  ) {
    const next = new Set(visitedFolioViews)
    next.add(activeView)
    setVisitedFolioViews(next)
  }
  const [workbenchSubview, setWorkbenchSubview] = useState<WorkbenchSubview>(() => readWorkbenchSubview(user))
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(readManualTab)
  useLayoutEffect(() => {
    dataReadActivity.enterScope(`${activeView}:${activeView === 'full_matrix' ? workbenchSubview : ''}`, user.id)
  }, [activeView, user.id, workbenchSubview])
  const [analysisContext, setAnalysisContext] = useState<AnalysisContext>(readSupplyDemandNavigationContext)
  const defaultPlanModel = normalizePlanModel(user.defaultPlanModel ?? DEFAULT_PLAN_MODEL)
  const [sessionPlanModelOverride, setSessionPlanModelOverride] = useState<PlanModel | null>(null)
  const planModel = sessionPlanModelOverride ?? defaultPlanModel
  const [planEditorRequest, setPlanEditorRequest] = useState<{ planId?: string; customerId?: string; requestId: number }>()

  const openPlanAmplification = useCallback((target: { planId?: string; customerId?: string }) => {
    setPlanEditorRequest((current) => ({ ...target, requestId: (current?.requestId ?? 0) + 1 }))
  }, [])

  function openViewFromNav(view: string) {
    setAnalysisContext({})
    if (view === 'full_matrix') {
      setWorkbenchSubview(defaultWorkbenchSubviewForUser(user))
    }
    replaceSearchParams({
      section: null,
      panel: null,
      sdtContext: null,
      ...(view === 'manual' ? { manualTab } : { manualTab: null }),
    })
    setActiveView(view)
  }

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('stoka:sidebar') === 'collapsed')
  const [permissionDebugExiting, setPermissionDebugExiting] = useState(false)
  const [initialRestoreReloginMarker] = useState(() => readStoredRestoreReloginMarker(user.id))
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [restoreReloginRequired, setRestoreReloginRequired] = useState(Boolean(initialRestoreReloginMarker))
  const [restoreReloginError, setRestoreReloginError] = useState(
    initialRestoreReloginMarker ? '检测到恢复后的安全退出尚未完成，请继续退出并重新登录。' : '',
  )
  const logoutProgressRef = useRef({ passAuthRevoked: false, localRevoked: false })
  const logoutInFlightRef = useRef(false)
  const restoreHardGateStartedRef = useRef(Boolean(initialRestoreReloginMarker))
  const sessionExpired = useSessionGuard(!loggingOut && !restoreReloginRequired)
  const integrationEmbed = new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  useFeishuIntegrationEmbed({ enabled: integrationEmbed, sessionExpired, sessionExpiredEvent: SESSION_EXPIRED_EVENT })
  const dataEnabled = !loggingOut && !restoreReloginRequired && !sessionExpired
  const eventsReady = useStokaDataEvents(user.id, dataEnabled)
  const { data, loading, loadError, commonDataError, planLoadError, reload, refreshSharedPlans } = useAppData({ user, ready: dataEnabled, activeView })
  useEffect(() => {
    if (sessionExpired || restoreReloginRequired) {
      clearShellSessionSnapshot()
      clearStokaSessionCache()
    }
  }, [restoreReloginRequired, sessionExpired])
  const [personalPlanActive, setPersonalPlanActive] = useState(false)
  const planPublication = usePlanPublication(user.id, eventsReady && !isReadOnlyPreviewActive())
  useEffect(() => {
    const handleSharedChange = () => {
      invalidateStokaEndpointCaches()
      setPersonalPlanActive(Boolean(getPlanViewToken()))
    }
    const reset = (event: Event) => {
      setPersonalPlanActive(false)
      dispatchToast((event as CustomEvent<{ message: string }>).detail.message, 'info')
      window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'personal-plan' } }))
    }
    window.addEventListener(PERSONAL_PLAN_RESET_EVENT, reset)
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, handleSharedChange)
    return () => { window.removeEventListener(PERSONAL_PLAN_RESET_EVENT, reset); window.removeEventListener(STOKA_DATA_CHANGED_EVENT, handleSharedChange); setPlanViewToken(null) }
  }, [user.id])
  useEffect(() => {
    const clearRetiredScenario = () => replaceSearchParams({ planScenario: null })
    clearRetiredScenario()
    window.addEventListener('popstate', clearRetiredScenario)
    return () => window.removeEventListener('popstate', clearRetiredScenario)
  }, [])

  const previewPlanAmplification = useCallback(async (change: { planId: string; amplificationPct: string; expectedRevision: number }) => {
    const query = new URLSearchParams({ amplificationPct: change.amplificationPct, expectedRevision: String(change.expectedRevision) })
    const result = await requestJson<{ row: CustomerPlanRow }>(`/api/plan-amplifications/${encodeURIComponent(change.planId)}/preview?${query}`)
    return result.row
  }, [])

  async function applyPlanAmplifications(
    items: Array<{ planId: string; amplificationPct: string; expectedRevision: number }>,
    publish?: { publishToAll: true; expectedVersion: number },
  ) {
    if (publish) {
      const result = await requestJson<PlanPublicationStatus & { updatedCount: number }>('/api/plan-amplifications/publish', {
        method: 'POST', body: JSON.stringify({ items, expectedVersion: publish.expectedVersion }),
      })
      planPublication.setStatus({ version: result.version, publication: result.publication })
      if (result.updatedCount === 0) dispatchToast('全员设置没有变化。', 'info')
      else dispatchToast('计划放大已推送给所有人。', 'success')
      // A successful publication always returns this page to the shared view.
      const hadPersonalView = Boolean(getPlanViewToken())
      setPlanViewToken(null); setPersonalPlanActive(false)
      if (hadPersonalView) window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'personal-plan' } }))
    } else {
      const overrides = new Map(items.map((item) => [item.planId, item]))
      const context = data.customerPlans.filter((plan) => plan.status === 'active').map((plan) => overrides.get(plan.id) ?? {
        planId: plan.id, amplificationPct: plan.amplificationPct ?? '100.00', expectedRevision: plan.amplificationRevision ?? 0,
      })
      const result = await requestJson<{ viewToken: string }>('/api/plan-amplifications/scenarios', {
        method: 'POST', body: JSON.stringify({ items: context }),
      })
      setPlanViewToken(result.viewToken); setPersonalPlanActive(true)
      window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'personal-plan' } }))
      dispatchToast('计划放大已应用到当前页面。', 'success')
    }
  }
  const visibleNavGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => canAccessNavItem(item, user)),
        }))
        .filter((group) => group.items.length > 0),
    [user],
  )
  const activeWorkspaceView = activeView === 'shipments'
    ? 'inventory'
    : activeView === 'outbound_registration'
      ? 'customer_orders'
      : activeView
  const activeViewLabel = useMemo(
    () => {
      if (activeWorkspaceView === 'manual') return '操作指南'
      if (activeWorkspaceView === 'sku_trend') return 'SKU 时间线'
      return visibleNavGroups.flatMap((group) => group.items).find((item) => item.id === activeWorkspaceView)?.label ?? '全盘透视'
    },
    [activeWorkspaceView, visibleNavGroups],
  )
  const activeNavView = activeWorkspaceView === 'sku_trend' ? 'full_matrix' : activeWorkspaceView
  const canOpenInventoryTimeline = hasStokaPermission(user, 'workbench.sku_timeline.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'])
  const stokaPreloadItems = useMemo<ChunkPreloadItem[]>(() => {
    const items: ChunkPreloadItem[] = []
    const folioViews = new Set(['products', 'warehouses', 'customer_workbench'])
    const authUserId = user?.authUserId ?? user?.id
    const prefetchEndpoint = (endpointKey: string, url: string): Promise<unknown> => {
      if (!authUserId) return Promise.resolve()
      const cached = readCachedStokaEndpoint(authUserId, endpointKey)
      if (cached && Date.now() - cached.savedAt <= 60_000) return Promise.resolve()
      return requestJson(url)
        .then((res) => writeCachedStokaEndpoint(authUserId, endpointKey, res))
        .catch(() => undefined)
    }
    const prefetchFolio = () =>
      import('../../../integrations/folioCatalog/api').then((m) => m.prefetchFolioBootstrap(authUserId))
    for (const group of visibleNavGroups) {
      for (const item of group.items) {
        const config = STOKA_VIEW_PRELOAD_CONFIG[item.id]
        if (config) {
          const dataPrefetch = folioViews.has(item.id)
            ? { dataKey: 'folio-bootstrap', prefetchData: prefetchFolio }
            : item.id === 'inventory'
              ? { dataKey: 'stoka-inventory-matrix', prefetchData: () => prefetchEndpoint('/api/inventory-matrix', '/api/inventory-matrix') }
              : item.id === 'full_matrix'
                ? {
                    dataKey: `stoka-full-matrix:${planModel}`,
                    prefetchData: () => {
                      const url = `/api/inspection/full-matrix?planModel=${encodeURIComponent(planModel)}`
                      return prefetchEndpoint(url, url)
                    },
                  }
                : {}
          items.push({
            key: item.id,
            load: config.load,
            priority: config.priority,
            ...dataPrefetch,
          })
        }
      }
    }
    if (canOpenInventoryTimeline) {
      items.push({ key: 'sku_trend', ...STOKA_VIEW_PRELOAD_CONFIG.sku_trend })
    }
    if (canReadInventory(user)) {
      items.push({ key: 'shipments', ...STOKA_VIEW_PRELOAD_CONFIG.shipments })
    }
    items.push({ key: 'manual', ...STOKA_VIEW_PRELOAD_CONFIG.manual })
    return items
  }, [canOpenInventoryTimeline, user, visibleNavGroups])
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(user),
    activeKey: activeNavView,
    items: stokaPreloadItems,
  })
  const workbenchSubviewOptions = useMemo(
    () => (canAccessWorkbenchSubview('overview', user) ? WORKBENCH_SUBVIEWS : [{ id: 'shortage_processing' as const, label: '总览' }])
      .filter(({ id }) => canAccessWorkbenchSubview(id, user))
      .map(({ id, label }) => ({ value: id, label })),
    [user],
  )

  const openShortageProcessing = useCallback((context: AnalysisContext = {}) => {
    if (!canAccessWorkbenchSubview('shortage_processing', user)) return
    writeSupplyDemandNavigationContext(context)
    setAnalysisContext(context)
    setWorkbenchSubview('shortage_processing')
    setActiveView('full_matrix')
  }, [setActiveView, user])

  const openInventoryTimeline = useCallback((context: AnalysisContext) => {
    if (!canOpenInventoryTimeline) return
    writeSupplyDemandNavigationContext(context)
    setAnalysisContext(context)
    setActiveView('sku_trend')
  }, [canOpenInventoryTimeline, setActiveView])

  useEffect(() => {
    localStorage.setItem('stoka:sidebar', sidebarCollapsed ? 'collapsed' : 'expanded')
  }, [sidebarCollapsed])

  useEffect(() => {
    if (!canRenderActiveView(activeView, user)) {
      setActiveView(defaultActiveViewForUser(user))
      return
    }
    writeStoredActiveView(user, activeView)
  }, [activeView, setActiveView, user])

  useEffect(() => {
    const onPopState = () => {
      const nextView = readStoredActiveView(user)
      const nextSubview = readWorkbenchSubview(user)
      const nextManualTab = readManualTab()
      setAnalysisContext(readSupplyDemandNavigationContext())
      setActiveView(nextView)
      setManualTab(nextManualTab)
      replaceSearchParams({
        view: nextView,
        ...(nextView === 'full_matrix' ? { subview: nextSubview } : {}),
        ...(nextView === 'manual' ? { manualTab: nextManualTab } : { manualTab: null }),
      })
      if (nextSubview !== workbenchSubview) {
        setWorkbenchSubview(nextSubview)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [setActiveView, user, workbenchSubview])

  useEffect(() => {
    if (activeView === 'manual') {
      replaceSearchParams({ manualTab })
    } else {
      replaceSearchParams({ manualTab: null })
    }
  }, [activeView, manualTab])

  useEffect(() => {
    if (activeView !== 'full_matrix') return
    const permittedSubview = canAccessWorkbenchSubview(workbenchSubview, user)
      ? workbenchSubview
      : readWorkbenchSubview(user)
    if (permittedSubview !== workbenchSubview) {
      setWorkbenchSubview(permittedSubview)
      return
    }
    replaceSearchParams({ subview: permittedSubview })
  }, [activeView, user, workbenchSubview])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [activeView])

  const completeOrderedLogout = useCallback(async (context: 'normal' | 'restore') => {
    if (logoutInFlightRef.current) return
    logoutInFlightRef.current = true
    setLoggingOut(true)
    if (context === 'restore') {
      setRestoreReloginError('')
    } else {
      setLogoutError('')
    }
    try {
      if (!logoutProgressRef.current.passAuthRevoked) {
        try {
          await revokePassAuthSession()
          logoutProgressRef.current.passAuthRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'PassAuth 会话撤销请求失败')
          if (context === 'restore') {
            setRestoreReloginError(`恢复已完成，必须重新登录。PassAuth 退出失败：${detail}。请重试安全退出。`)
          } else {
            setLogoutError(`PassAuth 退出失败：${detail}。Stoka 工作区仍保留，请重试。`)
          }
          return
        }
      }

      if (!logoutProgressRef.current.localRevoked) {
        try {
          await requestJson('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) })
          logoutProgressRef.current.localRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'Stoka 会话撤销请求失败')
          if (context === 'restore') {
            setRestoreReloginError(`恢复已完成且 PassAuth 已退出，但 Stoka 退出失败：${detail}。请重试完成退出。`)
          } else {
            setLogoutError(`PassAuth 已退出，但 Stoka 退出失败：${detail}。当前 Stoka 会话仍可能有效，请重试完成退出。`)
          }
          return
        }
      }

      if (logoutProgressRef.current.localRevoked) {
        notifySessionRevoked()
        if (context === 'restore') {
          clearStoredRestoreReloginMarker(user.id)
        }
        onLogout()
      }
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }, [onLogout, user.id])

  async function logout() {
    await completeOrderedLogout('normal')
  }

  const requireReloginAfterRestore = useCallback(async () => {
    if (restoreHardGateStartedRef.current) return
    restoreHardGateStartedRef.current = true
    writeStoredRestoreReloginMarker(user.id)
    setRestoreReloginRequired(true)
    setRestoreReloginError('')
    logoutProgressRef.current = { passAuthRevoked: false, localRevoked: false }
    await completeOrderedLogout('restore')
  }, [completeOrderedLogout, user.id])

  useEffect(() => {
    const handleRestoreReauthRequired = () => {
      void requireReloginAfterRestore()
    }
    window.addEventListener(RESTORE_REAUTH_REQUIRED_EVENT, handleRestoreReauthRequired)
    return () => window.removeEventListener(RESTORE_REAUTH_REQUIRED_EVENT, handleRestoreReauthRequired)
  }, [requireReloginAfterRestore])

  async function exitPermissionDebug() {
    setPermissionDebugExiting(true)
    try {
      clearShellSessionSnapshot()
      clearStokaSessionCache()
      await requestJson('/api/auth/permission-debug', { method: 'DELETE' })
      removePassAuthDebugQuery()
      await onPermissionDebugExit()
      dispatchToast('已回到默认账号。', 'success')
    } catch (error) {
      dispatchToast(requestErrorMessage(error, '退出模拟失败。'), 'error')
    } finally {
      setPermissionDebugExiting(false)
    }
  }

  function changePlanModel(nextPlanModel: PlanModel) {
    setSessionPlanModelOverride(nextPlanModel)
  }

  function renderWorkbenchSubview() {
    switch (workbenchSubview) {
      case 'supply_demand_table':
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <SupplyDemandTablePage
              key={user.id}
              data={data}
              user={user}
              embedded
              planModel={planModel}
              canOpenTrend={canOpenInventoryTimeline}
              canOpenShortage={canAccessWorkbenchSubview('shortage_processing', user)}
              onOpenShortage={(context) => {
                if (!canAccessWorkbenchSubview('shortage_processing', user)) return
                writeSupplyDemandNavigationContext(context)
                openShortageProcessing(context)
              }}
              onOpenTrend={(context) => {
                if (!canOpenInventoryTimeline) return
                openInventoryTimeline(context)
              }}
            />
          </Suspense>
        )
      case 'shortage_processing':
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <ResultPage
              data={data}
              embedded
              planModel={planModel}
              initialContext={analysisContext}
              user={user}
              canOpenTrend={canOpenInventoryTimeline}
              onOpenTrend={openInventoryTimeline}
              onOpenShipments={(context) => {
                if (context) setAnalysisContext(context)
                setActiveView('shipments')
              }}
            />
          </Suspense>
        )
      case 'overview':
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <CoverageBoardPage
              embedded
              planModel={planModel}
              canReadShortage={canAccessWorkbenchSubview('shortage_processing', user)}
              onOpenShortage={openShortageProcessing}
              onOpenTrend={canOpenInventoryTimeline ? openInventoryTimeline : undefined}
            />
          </Suspense>
        )
      case 'matrix':
      default:
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <FullMatrixPage
              data={data}
              user={user}
              embedded
              planModel={planModel}
              canRecalculate={hasStokaPermission(user, 'system.calculation.run')}
              onOpenShortage={canAccessWorkbenchSubview('shortage_processing', user) ? openShortageProcessing : undefined}
              onOpenTrend={canOpenInventoryTimeline ? openInventoryTimeline : undefined}
            />
          </Suspense>
        )
    }
  }

  function renderSupplyWorkbenchView() {
    const workbenchActions =
      workbenchSubview === 'shortage_processing' && canAccessWorkbenchSubview('overview', user) ? (
        <Button onClick={() => {
          setWorkbenchSubview('overview')
          setAnalysisContext({})
          replaceSearchParams({ sdtContext: null })
        }}>返回总览</Button>
      ) : undefined

    return (
      <WorkspaceTabsPage
        title="全盘透视"
        label="工作台视角"
        options={workbenchSubviewOptions}
        value={workbenchSubview === 'shortage_processing' && canAccessWorkbenchSubview('overview', user) ? 'overview' : workbenchSubview}
        actions={workbenchActions}
        onChange={(nextSubview) => {
          if (workbenchSubview !== nextSubview) {
            setAnalysisContext({})
            replaceSearchParams({ sdtContext: null })
            setWorkbenchSubview(nextSubview)
          }
        }}
      >
        {renderWorkbenchSubview()}
      </WorkspaceTabsPage>
    )
  }

  function renderActiveView() {
    if (activeView === 'manual') {
      return (
        <StokaManualPage
          activeTab={manualTab}
          onTabChange={setManualTab}
          canAccessView={(viewId) => canAccessView(viewId, user)}
          onNavigate={(viewId) => openViewFromNav(viewId)}
        />
      )
    }
    if (loading) return <PageLoadingFallback>读取数据中</PageLoadingFallback>
    if (loadError) {
      return (
        <div className="page-loading-fallback stoka-page-loading-fallback">
          <ErrorState
            title="数据加载失败"
            message={loadError}
            action={<Button onClick={() => void reload()}>重试</Button>}
          />
        </div>
      )
    }

    switch (activeView) {
      case 'coverage_board':
        return (
          <CoverageBoardPage
            planModel={planModel}
            canReadShortage={canAccessWorkbenchSubview('shortage_processing', user)}
            onOpenShortage={openShortageProcessing}
            onOpenTrend={canOpenInventoryTimeline ? openInventoryTimeline : undefined}
          />
        )
      case 'component_demo':
        return <ComponentDemoPage />
      case 'full_matrix':
        return renderSupplyWorkbenchView()
      case 'preferences':
        return (
          <PreferencesPage
            data={data}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
          />
        )
      case 'settings':
        return (
          <SystemSettingsPage
            data={data}
            reload={reload}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
            canManagePlanningProducts={!isReadOnlyPreviewActive() && (
              hasStokaPermission(user, 'config.master_data.write', ['admin', 'planner'])
              || hasStokaPermission(user, 'system.parameters.manage')
              || canWriteInventory(user)
              || canWriteTransit(user)
              || hasStokaPermission(user, 'entry.demands.write', [...CUSTOMER_OPERATION_ROLES])
            )}
            canManagePlanningCustomers={!isReadOnlyPreviewActive() && (
              hasStokaPermission(user, 'config.customer_workbench.write', ['admin', 'planner'])
              || hasStokaPermission(user, 'config.master_data.write', ['admin', 'planner'])
              || hasStokaPermission(user, 'system.parameters.manage')
              || hasStokaPermission(user, 'entry.demands.write', [...CUSTOMER_OPERATION_ROLES])
            )}
            canManageBackups={hasStokaPermission(user, 'system.backups.manage')}
            canManageParameters={hasStokaPermission(user, 'system.parameters.manage')}
            onOpenCustomerSupplyProducts={canAccessView('customer_workbench', user) ? (customerId) => {
              replaceSearchParams({ section: null, panel: null, customerId, customerSection: 'supply-products' })
              setActiveView('customer_workbench')
            } : undefined}
            onRestoreCompleted={requireReloginAfterRestore}
          />
        )
      case 'plan_analysis':
        return <PlanAnalysisPage user={user} data={data} />
      case 'demands':
        return (
          <DemandOrderPage
            data={data}
            reload={reload}
            user={user}
            planModel={planModel}
            onOpenPlanAmplification={openPlanAmplification}
            onUserPreferencesChange={onUserPreferencesChange}
            canReadPlans={hasStokaPermission(user, 'entry.demands.read', [...CUSTOMER_OPERATION_ROLES])}
            canEditPlans={hasStokaPermission(user, 'entry.demands.write', [...CUSTOMER_OPERATION_ROLES])}
            canReadOrders={hasStokaPermission(user, 'entry.outbound_registration.read', [...CUSTOMER_OPERATION_ROLES])}
            canEditOrders={hasStokaPermission(user, 'entry.outbound_registration.write', [...CUSTOMER_OPERATION_ROLES])}
            initialFocus="plans"
          />
        )
      case 'customer_orders':
      case 'outbound_registration':
        return (
          <CustomerOrdersPage
            data={data}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
          />
        )
      case 'inventory':
        return <InventoryPage data={data} reload={reload} canEditTransit={canWriteTransit(user)} canEdit={canWriteInventory(user)} canReadInventory={canReadInventory(user)} canReadTransit={canReadTransit(user)} canUploadInventoryTransit={canUploadInventoryTransit(user)} planModel={planModel} />
      case 'inventory_forecast':
        return (
          <Page title="库存预测">
            <DynamicInventoryPanel data={data} planModel={planModel} />
          </Page>
        )
      case 'sku_trend':
        return (
          <InventoryTimelinePage
            data={data}
            initialContext={analysisContext}
            planModel={planModel}
            onBackToWorkbench={() => setActiveView('full_matrix')}
          />
        )
      case 'shipments':
        return (
          <ShipmentPage
            canEdit={canWriteTransit(user)}
            data={data}
            reload={reload}
            canReadInventory={canReadInventory(user)}
            canReadTransit={canReadTransit(user)}
          />
        )
      case 'products':
      case 'warehouses':
      case 'customer_workbench':
        return null
      case 'logs':
        return <LogsPage />
      default:
        return renderSupplyWorkbenchView()
    }
  }


  if (restoreReloginRequired) {
    return (
      <main className="login-shell restore-relogin-gate">
        <section className="login-panel" aria-labelledby="restore-relogin-title">
          <div>
            <h1 id="restore-relogin-title">恢复已完成，请重新登录</h1>
          </div>
          <p className="summary-copy">业务数据已经恢复。为避免继续使用恢复前的会话状态，当前工作区已锁定。</p>
          {restoreReloginError ? (
            <p className="inline-error" role="alert">{restoreReloginError}</p>
          ) : (
            <p role="status">{loggingOut ? '正在安全退出...' : '请完成安全退出后重新登录。'}</p>
          )}
          <Button disabled={loggingOut} onClick={() => void completeOrderedLogout('restore')} variant="primary">
            {loggingOut ? '正在退出...' : '重试退出并重新登录'}
          </Button>
        </section>
      </main>
    )
  }
  if (integrationEmbed) return <main className="stoka-integration-embed"><Suspense fallback={<PageLoadingFallback />}>
    {canAccessView('settings', user) ? <SystemSettingsPage integrationEmbed data={data} reload={reload} user={user} onUserPreferencesChange={onUserPreferencesChange} canManageBackups={false} canManageParameters={hasStokaPermission(user, 'system.parameters.manage')} onRestoreCompleted={requireReloginAfterRestore} /> : <ErrorState message="当前账号无 Stoka 设置权限。" />}
  </Suspense><SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} /></main>

  return (
    <FeishuSettingsProvider key={user.id} disabled={sessionExpired}><AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
      brand={appBrandFor('stoka')}
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('stoka')}
      mainClassName="main-area"
      nav={
        <nav className="nav-list" aria-label="主导航">
          {visibleNavGroups.map((group) => (
            group.variant === 'folio' ? (
              <SidebarFolioGroup key={group.label} label={group.label}>
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <button className={activeNavView === item.id ? 'nav-item nav-item--active' : 'nav-item'} key={item.id} {...getPreloadProps(item.id)} onClick={() => openViewFromNav(item.id)} type="button">
                      <Icon size={17} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </SidebarFolioGroup>
            ) : (
              <SidebarNavGroup key={group.label} label={group.label}>
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <button className={activeNavView === item.id ? 'nav-item nav-item--active' : 'nav-item'} key={item.id} {...getPreloadProps(item.id)} onClick={() => openViewFromNav(item.id)} type="button">
                      <Icon size={17} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </SidebarNavGroup>
            )
          ))}
          <button
            className={activeNavView === 'manual' ? 'nav-item nav-item--active' : 'nav-item'}
            aria-current={activeNavView === 'manual' ? 'page' : undefined}
            title="操作指南"
            {...getPreloadProps('manual')}
            onClick={() => openViewFromNav('manual')}
            type="button"
          >
            <BookOpen size={16} aria-hidden="true" />
            <span>操作指南</span>
          </button>
        </nav>
      }
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{
              displayName: user.displayName,
              role: user.isPlatformAdmin ? '系统管理员' : '普通用户',
            }}>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={16} />} label="退出登录" onClick={() => void logout()} />
</SidebarUserMenu>
      }
      mobile={{ productActions: <FeishuSettingsMobileAction />,
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((value) => !value),
        light: false,
        subtitle: activeViewLabel,
        menu: (
          <>
            {visibleNavGroups.flatMap((group) =>
              group.items.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={`${group.label}-${item.id}`}
                    className={activeNavView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                    onClick={() => openViewFromNav(item.id)}
                    type="button"
                  >
                    <Icon aria-hidden="true" size={16} />
                    <span>{item.label}</span>
                  </button>
                )
              }),
            )}
            <button
              className={activeNavView === 'manual' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
              aria-current={activeNavView === 'manual' ? 'page' : undefined}
              onClick={() => openViewFromNav('manual')}
              type="button"
            >
              <BookOpen aria-hidden="true" size={16} />
              <span>操作指南</span>
            </button>
            <MobileMenuLogoutAction disabled={loggingOut} label="退出登录" onLogout={() => void logout()} />
          </>
        ),
      }}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button onClick={() => void logout()}>重试退出</Button>}
            />
          ) : null}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.stoka}`}
          />
        </>
      }
    >
      <PermissionDebugFloatingNotice
        isExiting={permissionDebugExiting}
        onExit={() => void exitPermissionDebug()}
        user={user}
      />
      <PlanPublicationNotice notice={planPublication.notice} onAcknowledged={() => planPublication.setNotice(null)} onChanged={() => planPublication.reload(true)} />
      <ContentRefreshTransition
        preserveScroll={false}
        ready={activeView === 'manual' || !loading}
        transitionIndex={
          activeNavView === 'manual'
            ? visibleNavGroups.flatMap((group) => group.items).length
            : Math.max(0, visibleNavGroups.flatMap((group) => group.items).findIndex((item) => item.id === activeNavView))
        }
        transitionKey={activeView}
      >
        {commonDataError ? (
          <div className="stoka-common-data-notices">
            <ErrorState title="共同资料刷新失败" message={commonDataError} />
          </div>
        ) : null}
        {!loading && !loadError && visitedFolioViews.has('products') ? (
          <div hidden={activeView !== 'products'} style={activeView === 'products' ? undefined : { display: 'none' }}>
            <Suspense fallback={<PageLoadingFallback />}>
              <ProductPage data={data} reload={reload} canManage={hasStokaPermission(user, 'config.master_data.write', ['admin', 'planner'])} />
            </Suspense>
          </div>
        ) : null}
        {!loading && !loadError && visitedFolioViews.has('warehouses') ? (
          <div hidden={activeView !== 'warehouses'} style={activeView === 'warehouses' ? undefined : { display: 'none' }}>
            <Suspense fallback={<PageLoadingFallback />}>
              <WarehousePage data={data} reload={reload} canManage={hasStokaPermission(user, 'config.master_data.write', ['admin', 'planner'])} />
            </Suspense>
          </div>
        ) : null}
        {!loading && !loadError && visitedFolioViews.has('customer_workbench') ? (
          <div hidden={activeView !== 'customer_workbench'} style={activeView === 'customer_workbench' ? undefined : { display: 'none' }}>
            <Suspense fallback={<PageLoadingFallback />}>
              <CustomerWorkbenchPage data={data} reload={reload} canManage={hasStokaPermission(user, 'config.customer_workbench.write', ['admin', 'planner'])} />
            </Suspense>
          </div>
        ) : null}
        <Suspense fallback={<PageLoadingFallback />}>
          {renderActiveView()}
        </Suspense>
      </ContentRefreshTransition>
      {activeView !== 'manual' ? (
        <PlanDock
          customers={planningCustomers(data)}
          loadError={loadError || planLoadError}
          loading={loading}
          modelSelector={
            <PlanModelSelector
              value={planModel}
              onChange={(nextPlanModel) => void changePlanModel(nextPlanModel)}
            />
          }
          personal={personalPlanActive}
          planModel={planModel}
          plans={data.customerPlans}
          scenarioControl={
            <PlanScenarioControl
              customers={planningCustomers(data)}
              products={data.products}
              warehouses={data.warehouses}
              editorRequest={planEditorRequest}
              plans={data.customerPlans}
              canEdit={!isReadOnlyPreviewActive()}
              canPush={!isReadOnlyPreviewActive() && hasStokaPermission(user, 'entry.demands.write', [...CUSTOMER_OPERATION_ROLES]) && Boolean(planPublication.status)}
              publicationVersion={planPublication.status?.version ?? 0}
              personal={personalPlanActive}
              onApply={applyPlanAmplifications}
              onPreview={previewPlanAmplification}
              loading={loading}
              loadError={loadError || planLoadError}
              onReload={() => { void (loadError ? reload() : refreshSharedPlans()) }}
            />
          }
          showPlanModel={PLAN_MODEL_VIEWS.has(activeView)}
          showPlanScenario={activeView !== 'plan_analysis' && (hasStokaPermission(user, 'entry.demands.read', [...CUSTOMER_OPERATION_ROLES]) || canAccessWorkbenchSubview('matrix', user))}
        />
      ) : null}
    </AppShell></FeishuSettingsProvider>
  )
}

export function App() {
  const [needsIntegrationLogin, setNeedsIntegrationLogin] = useState(false)
  const integrationEmbed = new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  const [shellSnapshot] = useState(() => (integrationEmbed || isPassAuthDebugInLocation() || isReadOnlyPreviewActive() ? null : readShellSessionSnapshot()))
  const [user, setUser] = useState<User | null>(() => {
    if (integrationEmbed || isPassAuthDebugInLocation() || isReadOnlyPreviewActive()) return null
    const cachedUser = readCachedStokaUser(shellSnapshot?.authUserId)
    if (!cachedUser || readStoredRestoreReloginMarker(cachedUser.id)) return null
    return cachedUser
  })
  useFeishuIntegrationEmbed({ enabled: integrationEmbed && !user, sessionExpired: needsIntegrationLogin, sessionExpiredEvent: SESSION_EXPIRED_EVENT })
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [ready, setReady] = useState(() => user !== null)

  const loadCurrentUser = useCallback(async (options: { blocking?: boolean } = {}) => {
    if (options.blocking) setReady(false)
    await requestJson<{ user: User | null }>('/api/me')
      .then((data) => {
        if (data.user) {
          if (data.user.permissionDebug || isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) {
            clearShellSessionSnapshot()
            clearStokaSessionCache()
          } else {
            writeShellSessionSnapshot({
              authUserId: data.user.authUserId ?? data.user.id,
              displayName: data.user.displayName,
              isPlatformAdmin: data.user.isPlatformAdmin === true,
            })
            writeCachedStokaUser(data.user)
          }
        } else {
          clearShellSessionSnapshot()
          clearStokaSessionCache()
        }
        setUser((previous) => (previous && data.user && JSON.stringify(previous) === JSON.stringify(data.user) ? previous : data.user))
        setNeedsIntegrationLogin(!data.user)
        setAccessDeniedMessage('')
      })
      .catch((error) => {
        const status = requestErrorStatus(error)
        if (status === 401 || status === 403 || !status) {
          clearShellSessionSnapshot()
          clearStokaSessionCache()
        }
        setNeedsIntegrationLogin(status === 401)
        setUser(null)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, `无权访问${appBrandFor('stoka').subtitle}`))
      })
      .finally(() => setReady(true))
  }, [])

  useEffect(() => {
    void loadCurrentUser({ blocking: user === null })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadCurrentUser])

  function mergeUserPreferences(preferences: UserPreferenceUpdate) {
    setUser((currentUser) => {
      if (!currentUser) return currentUser
      const nextUser = { ...currentUser }
      if ('customerScope' in preferences) nextUser.customerScope = preferences.customerScope
      if ('defaultCustomerId' in preferences) nextUser.defaultCustomerId = preferences.defaultCustomerId ?? null
      if ('defaultAllCustomers' in preferences) nextUser.defaultAllCustomers = preferences.defaultAllCustomers
      if ('responsibleCustomerIds' in preferences) nextUser.responsibleCustomerIds = preferences.responsibleCustomerIds ?? []
      if ('defaultCustomerIds' in preferences) nextUser.defaultCustomerIds = preferences.defaultCustomerIds ?? null
      if ('defaultPlanModel' in preferences) nextUser.defaultPlanModel = preferences.defaultPlanModel
      if ('defaultManagedCustomerIds' in preferences) {
        nextUser.defaultManagedCustomerIds = preferences.defaultManagedCustomerIds ?? []
      }
      if ('defaultManagedCustomers' in preferences) {
        nextUser.defaultManagedCustomers = preferences.defaultManagedCustomers ?? []
      }
      writeCachedStokaUser(nextUser)
      return nextUser
    })
  }

  if (!ready) {
    if (shellSnapshot) {
      const skeletonCollapsed = (() => {
        try {
          return localStorage.getItem('stoka:sidebar') === 'collapsed'
        } catch {
          return false
        }
      })()
      return (
        <AccountThemeProvider toastEventName="stoka:toast" authUserId={shellSnapshot.authUserId ?? null}>
          <AppShell
            collapsed={skeletonCollapsed}
            onToggleCollapsed={() => undefined}
            brand={appBrandFor('stoka')}
            appSwitchOptions={APP_SWITCH_OPTIONS}
            version={getAppReleaseVersion('stoka')}
            mainClassName="main-area"
            nav={<nav className="nav-list" aria-label="主导航" />}
            footer={
              <SidebarUserMenu
                userIdentity={{
                  displayName: shellSnapshot.displayName,
                  role: shellSnapshot.isPlatformAdmin ? '系统管理员' : '普通用户',
                }}
              >
                <SidebarUserMenuAction disabled icon={<LogOut size={16} />} label="退出登录" onClick={() => undefined} />
              </SidebarUserMenu>
            }
            mobile={{ menuOpen: false, onToggleMenu: () => undefined, light: false, subtitle: '正在加载 Stoka…', menu: null }}
          >
            <PageLoadingFallback>正在加载 Stoka…</PageLoadingFallback>
          </AppShell>
        </AccountThemeProvider>
      )
    }
    return <FullscreenState loading><LoadingState message="正在加载 Stoka…" /></FullscreenState>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedPage message={accessDeniedMessage} />
  }

  if (!user) {
    if (integrationEmbed) return <SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} />
    return <PassAuthRedirectPage />
  }

  return (
    <AccountThemeProvider toastEventName="stoka:toast" authUserId={user.authUserId ?? null}><TableViewPreferenceProvider toastEventName="stoka:toast" authUserId={user.authUserId ?? null}><StokaTableViewProvider userLabel={user.displayName || user.username}><SummaryPreferencesProvider appId="stoka" userId={user.id}>
      <StokaWorkspace
        key={user.id}
        user={user}
        onLogout={() => {
          clearShellSessionSnapshot()
          clearStokaSessionCache()
          setAccessDeniedMessage('')
          setUser(null)
        }}
        onPermissionDebugExit={() => loadCurrentUser({ blocking: true })}
        onUserPreferencesChange={mergeUserPreferences}
      />
    </SummaryPreferencesProvider></StokaTableViewProvider></TableViewPreferenceProvider></AccountThemeProvider>
  )
}

export default App
