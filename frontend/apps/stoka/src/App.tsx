import { useFeishuIntegrationEmbed } from '../../../integrations/feishuIdentity/useFeishuIntegrationEmbed'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { STOKA_DATA_CHANGED_EVENT } from './api/client'
import { getPlanViewToken, PERSONAL_PLAN_RESET_EVENT, setPlanViewToken } from './planViewContext'
import { PlanPublicationNotice } from './components/PlanPublicationNotice'
import { usePlanPublication, type PlanPublicationStatus } from './hooks/usePlanPublication'
import { dataReadActivity } from './api/dataReadActivity'
import { StokaBackendReadStatus } from './components/StokaBackendReadStatus'
import { displayRemark } from '@trada/ui/displayRemark'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { LogOut, Ellipsis } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { readSupplyDemandNavigationContext, writeSupplyDemandNavigationContext } from './supplyDemandNavigation'
import { type CustomerPlanRow, User } from './types'
import { navGroups, defaultActiveViewForUser, defaultWorkbenchSubviewForUser, APP_SWITCH_OPTIONS, canAccessNavItem, canAccessView, canAccessWorkbenchSubview, hasStokaPermission, readStoredActiveView, readWorkbenchSubview, writeStoredActiveView, type WorkbenchSubview } from './navigation'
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
import { useViewState } from './hooks/useViewState'
import { PassAuthRedirectPage, AccessDeniedPage } from './pages/auth/AuthPages'
import { dispatchToast } from './components/toastEvents'
import { PlanModelSelector } from './components/PlanModelSelector'
import { useStokaDataEvents } from './hooks/useStokaDataEvents'
import { StokaFeishuFloatingSync } from './components/StokaFeishuFloatingSync'
import { PlanScenarioControl } from './components/PlanScenarioControl'
import { InventoryCalculationHelp } from './components/InventoryCalculationHelp'
import { ContentRefreshTransition } from './components/ContentRefreshTransition'
import { Button } from './components/Primitives'
import { StokaFeishuPullStatus } from './components/StokaFeishuPullStatus'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { HelpTip } from '@trada/ui/surfaces'
import { FloatingToolbar } from '@trada/ui/floating'
import { SyncStatusBar } from '@trada/ui/syncStatus'
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from '@trada/ui/deletionNotices'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { SidebarUserMenu, SidebarUserMenuAction, AppShell, MobileMenuLogoutAction, PermissionDebugFloatingNotice as PermissionDebugNotice } from '@trada/ui/shell'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { DEFAULT_PLAN_MODEL, normalizePlanModel, type PlanModel } from './planModel'
import { CUSTOMER_OPERATION_ROLES } from './demandOrderWorkspace'
import { useRiskBadges, type MatrixAlertKind } from './hooks/useRiskBadges'
import { usePlanToolbarStack } from './hooks/usePlanToolbarStack'
import { stokaRoleLabel, permissionDebugAccountLabel } from './appIdentityLabels'
const CoverageBoardPage = lazy(() =>
  import('./pages/workbench/CoverageBoardPage').then((module) => ({ default: module.CoverageBoardPage })),
)
const FullMatrixPage = lazy(() =>
  import('./pages/workbench/FullMatrixPage').then((module) => ({ default: module.FullMatrixPage })),
)
const SupplyDemandTablePage = lazy(() =>
  import('./pages/workbench/SupplyDemandTablePage').then((module) => ({ default: module.SupplyDemandTablePage })),
)
const ComponentDemoPage = lazy(() =>
  import('./pages/workbench/ComponentDemoPage').then((module) => ({ default: module.ComponentDemoPage })),
)
const ResultPage = lazy(() =>
  import('./pages/analytics/ResultPage').then((module) => ({ default: module.ResultPage })),
)
const InventoryTimelinePage = lazy(() =>
  import('./pages/analytics/InventoryTimelinePage').then((module) => ({ default: module.InventoryTimelinePage })),
)
const PlanAnalysisPage = lazy(() =>
  import('./pages/analytics/PlanAnalysisPage').then((module) => ({ default: module.PlanAnalysisPage })),
)
const DemandOrderPage = lazy(() =>
  import('./pages/entry/DemandOrderPage').then((module) => ({ default: module.DemandOrderPage })),
)
const InventoryPage = lazy(() =>
  import('./pages/entry/InventoryPage').then((module) => ({ default: module.InventoryPage })),
)
const ShipmentPage = lazy(() =>
  import('./pages/entry/ShipmentPage').then((module) => ({ default: module.ShipmentPage })),
)
const ProductPage = lazy(() =>
  import('./pages/config/MasterDataPage').then((module) => ({ default: module.ProductPage })),
)
const WarehousePage = lazy(() =>
  import('./pages/config/MasterDataPage').then((module) => ({ default: module.WarehousePage })),
)
const CustomerWorkbenchPage = lazy(() =>
  import('./pages/config/CustomerWorkbenchPage').then((module) => ({ default: module.CustomerWorkbenchPage })),
)
const SystemSettingsPage = lazy(() =>
  import('./pages/system/SystemSettingsPage').then((module) => ({ default: module.SystemSettingsPage })),
)
const LogsPage = lazy(() =>
  import('./pages/system/LogsPage').then((module) => ({ default: module.LogsPage })),
)
const PLAN_MODEL_VIEWS = new Set(['coverage_board', 'full_matrix', 'warehouse_inventory', 'shortage_worklist', 'sku_trend', 'demands', 'outbound_registration', 'inventory'])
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

type StoredRestoreReloginMarker = {
  version: 2
}

function restoreReloginStorageKey(userId: string) {
  return `stoka:restore-relogin-required:${userId}`
}

function readStoredRestoreReloginMarker(userId: string): StoredRestoreReloginMarker | null {
  if (isReadOnlyPreviewActive()) return null
  try {
    const raw = window.localStorage.getItem(restoreReloginStorageKey(userId))
    if (!raw) return null
    const value = JSON.parse(raw) as Record<string, unknown>
    if (value.version === 2) return { version: 2 }
    if (
      value.version === 1 &&
      typeof value.passAuthRevoked === 'boolean' &&
      typeof value.localRevoked === 'boolean'
    ) return { version: 2 }
    return null
  } catch {
    return null
  }
}

function writeStoredRestoreReloginMarker(userId: string) {
  if (isReadOnlyPreviewActive()) return
  try {
    window.localStorage.setItem(restoreReloginStorageKey(userId), JSON.stringify({
      version: 2,
    } satisfies StoredRestoreReloginMarker))
  } catch {
    // The in-memory hard gate remains authoritative if browser storage is unavailable.
  }
}

function clearStoredRestoreReloginMarker(userId: string) {
  if (isReadOnlyPreviewActive()) return
  try {
    window.localStorage.removeItem(restoreReloginStorageKey(userId))
  } catch {
    // A stale marker is safer than unlocking a restored workspace early.
  }
}

function PageLoadingFallback({ children = '读取页面中' }: { children?: string }) {
  return <div className="page-loading-fallback stoka-page-loading-fallback trada-route-loading"><LoadingState message={children} /></div>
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
  usePlanToolbarStack()
  const [activeView, setActiveView] = useViewState(readStoredActiveView(user))
  const [workbenchSubview, setWorkbenchSubview] = useState<WorkbenchSubview>(() => readWorkbenchSubview(user))
  useLayoutEffect(() => {
    dataReadActivity.enterScope(`${activeView}:${activeView === 'full_matrix' ? workbenchSubview : ''}`, user.id)
  }, [activeView, user.id, workbenchSubview])
  const [workbenchSyncStatus, setWorkbenchSyncStatus] = useState<ReactNode>(null)
  const [analysisContext, setAnalysisContext] = useState<AnalysisContext>(readSupplyDemandNavigationContext)
  const defaultPlanModel = normalizePlanModel(user.defaultPlanModel ?? DEFAULT_PLAN_MODEL)
  const [sessionPlanModelOverride, setSessionPlanModelOverride] = useState<PlanModel | null>(null)
  const planModel = sessionPlanModelOverride ?? defaultPlanModel
  const canReadMatrix = canAccessWorkbenchSubview('matrix', user)
  const riskBadges = useRiskBadges(canReadMatrix, planModel)
  const [planEditorRequest, setPlanEditorRequest] = useState<{ planId?: string; customerId?: string; requestId: number }>()

  const openPlanAmplification = useCallback((target: { planId?: string; customerId?: string }) => {
    setPlanEditorRequest((current) => ({ ...target, requestId: (current?.requestId ?? 0) + 1 }))
  }, [])

  function openViewFromNav(view: string) {
    setAnalysisContext({})
    if (view === 'full_matrix') {
      setWorkbenchSubview(defaultWorkbenchSubviewForUser(user))
    }
    replaceSearchParams({ section: null, panel: null, sdtContext: null })
    setActiveView(view)
  }

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const openMatrixAlert = useCallback((kind: MatrixAlertKind) => {
    const target = riskBadges.data.firstTargets[kind]
    const alertWindow = /^\d{4}-\d{2}-\d{2}$/.test(riskBadges.data.from)
      && /^\d{4}-\d{2}-\d{2}$/.test(riskBadges.data.to)
      && riskBadges.data.from <= riskBadges.data.to
      ? { from: riskBadges.data.from, to: riskBadges.data.to } : null
    replaceSearchParams({
      view: 'full_matrix', subview: 'matrix', section: null, panel: null, sdtContext: null,
      customerIds: null, productIds: null, warehouseIds: null, inspectionContext: null,
      matrixAlert: kind,
      matrixTarget: target ? JSON.stringify(target) : null,
      matrixAlertFrom: alertWindow?.from ?? null,
      matrixAlertTo: alertWindow?.to ?? null,
      matrixAlertGrain: alertWindow ? 'week' : null,
    })
    window.dispatchEvent(new Event('stoka:matrix-alert-change'))
    setAnalysisContext({})
    setWorkbenchSyncStatus(null)
    setWorkbenchSubview('matrix')
    setMobileMenuOpen(false)
    setActiveView('full_matrix')
  }, [riskBadges.data.firstTargets, riskBadges.data.from, riskBadges.data.to, setActiveView])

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
  const eventsReady = useStokaDataEvents(user.id, !loggingOut && !restoreReloginRequired && !sessionExpired)
  const { data, loading, loadError, planLoadError, reload, refreshSharedPlans } = useAppData({ user, ready: eventsReady })
  const [personalPlanActive, setPersonalPlanActive] = useState(false)
  const planPublication = usePlanPublication(user.id, eventsReady && !isReadOnlyPreviewActive())
  const deletionNoticeAdapter = useMemo<DeletionNoticeAdapter>(() => ({
    load: (signal) => requestJson('/trada/folio/api/deletion-notices?app=stoka', { signal }),
    markRead: (id) => requestJson(`/trada/folio/api/deletion-notices/${encodeURIComponent(id)}/read?app=stoka`, { method: 'POST', body: JSON.stringify({}) }),
    restore: (id, version) => requestJson(`/trada/folio/api/deletions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ version }) }),
    bindRestore: (id, version, externalId) => requestJson(`/trada/folio/api/deletions/${encodeURIComponent(id)}/restore-binding`, { method: 'POST', body: JSON.stringify({ version, externalId, confirmed: true }) }),
  }), [])
  useEffect(() => {
    const handleSharedChange = () => setPersonalPlanActive(Boolean(getPlanViewToken()))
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
      ? 'demands'
      : activeView
  const activeViewLabel = useMemo(
    () => {
      if (activeWorkspaceView === 'sku_trend') return 'SKU 时间线'
      return visibleNavGroups.flatMap((group) => group.items).find((item) => item.id === activeWorkspaceView)?.label ?? '全盘透视'
    },
    [activeWorkspaceView, visibleNavGroups],
  )
  const activeNavView = activeWorkspaceView === 'sku_trend' ? 'full_matrix' : activeWorkspaceView
  const canOpenInventoryTimeline = hasStokaPermission(user, 'workbench.sku_timeline.read', ['admin', 'planner', 'sales_assistant', 'key_account', 'dashboard_viewer'])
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
    setWorkbenchSyncStatus(null)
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
      setAnalysisContext(readSupplyDemandNavigationContext())
      setActiveView(nextView)
      replaceSearchParams({ view: nextView, ...(nextView === 'full_matrix' ? { subview: nextSubview } : {}) })
      if (nextSubview !== workbenchSubview) {
        setWorkbenchSubview(nextSubview)
        setWorkbenchSyncStatus(null)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [setActiveView, user, workbenchSubview])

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
      await requestJson('/api/auth/permission-debug', { method: 'DELETE' })
      removePassAuthDebugQuery()
      await onPermissionDebugExit()
      dispatchToast('已回到默认账号。', 'success')
    } catch (error) {
      dispatchToast(error instanceof Error ? error.message : '退出模拟失败。', 'error')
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
              onSyncStatusChange={setWorkbenchSyncStatus}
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
            {canAccessWorkbenchSubview('overview', user) ? (
              <Button onClick={() => {
                setWorkbenchSubview('overview')
                setAnalysisContext({})
                replaceSearchParams({ sdtContext: null })
                setWorkbenchSyncStatus(null)
              }}>返回总览</Button>
            ) : null}
            <ResultPage
              data={data}
              embedded
              planModel={planModel}
              initialContext={analysisContext}
              user={user}
              canOpenTrend={canOpenInventoryTimeline}
              onSyncStatusChange={setWorkbenchSyncStatus}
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
              onSyncStatusChange={setWorkbenchSyncStatus}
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
              onSyncStatusChange={setWorkbenchSyncStatus}
              onOpenShortage={canAccessWorkbenchSubview('shortage_processing', user) ? openShortageProcessing : undefined}
              onOpenTrend={canOpenInventoryTimeline ? openInventoryTimeline : undefined}
            />
          </Suspense>
        )
    }
  }

  function renderSupplyWorkbenchView() {
    return (
      <WorkspaceTabsPage
        title="全盘透视"
        label="工作台视角"
        options={workbenchSubviewOptions}
        value={workbenchSubview === 'shortage_processing' && canAccessWorkbenchSubview('overview', user) ? 'overview' : workbenchSubview}
        onChange={(nextSubview) => {
          if (workbenchSubview !== nextSubview) {
            setAnalysisContext({})
            replaceSearchParams({ sdtContext: null })
            setWorkbenchSyncStatus(null)
            setWorkbenchSubview(nextSubview)
          }
        }}
      >
        <InventoryCalculationHelp data={data} onOpenRules={hasStokaPermission(user, 'system.parameters.manage') ? () => {
          replaceSearchParams({ view: 'settings', section: 'parameters', panel: null })
          setActiveView('settings')
        } : undefined} />
        {renderWorkbenchSubview()}
      </WorkspaceTabsPage>
    )
  }

  function renderActiveView() {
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
      case 'settings':
        return (
          <SystemSettingsPage
            data={data}
            reload={reload}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
            canManageBackups={hasStokaPermission(user, 'system.backups.manage')}
            canManageParameters={hasStokaPermission(user, 'system.parameters.manage')}
            onRestoreCompleted={requireReloginAfterRestore}
          />
        )
      case 'plan_analysis':
        return <PlanAnalysisPage user={user} data={data} />
      case 'demands':
      case 'outbound_registration':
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
            initialFocus={activeView === 'outbound_registration' ? 'orders' : 'plans'}
          />
        )
      case 'inventory':
        return <InventoryPage data={data} reload={reload} canEditTransit={canWriteTransit(user)} canEdit={canWriteInventory(user)} canReadInventory={canReadInventory(user)} canReadTransit={canReadTransit(user)} canUploadInventoryTransit={canUploadInventoryTransit(user)} canReadDynamicInventory={canReadInventory(user) && hasStokaPermission(user, 'workbench.sku_timeline.read')} planModel={planModel} />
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
        return <ProductPage data={data} reload={reload} canManage={hasStokaPermission(user, 'config.master_data.write', ['admin', 'planner'])} />
      case 'warehouses':
        return <WarehousePage data={data} reload={reload} />
      case 'customer_workbench':
        return <CustomerWorkbenchPage data={data} reload={reload} canManage={hasStokaPermission(user, 'config.customer_workbench.write', ['admin', 'planner'])} />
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
    {canAccessView('settings', user) ? <SystemSettingsPage integrationEmbed data={data} reload={reload} user={user} onUserPreferencesChange={onUserPreferencesChange} canManageBackups={false} canManageParameters={hasStokaPermission(user, 'system.parameters.manage')} onRestoreCompleted={requireReloginAfterRestore} /> : <ErrorState message="当前账号无系统设置权限。" />}
  </Suspense><SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} /></main>

  const showMatrixBadges = canReadMatrix && !riskBadges.loading && !riskBadges.error
  const badgeKinds: MatrixAlertKind[] = ['missing', 'plan_risk', 'critical', 'risk']
  const visibleBadgeKinds = badgeKinds.filter((kind) => riskBadges.data.counts[kind] > 0).slice(0, 3)
  const matrixRiskControls = <>
                      {showMatrixBadges ? <span className="matrix-risk-badges" aria-label={riskBadges.data.incomplete ? '全权限范围未来30天连续风险事件计数，仍有待确认范围' : '全权限范围未来30天连续风险事件计数'}>
                        {visibleBadgeKinds.map((kind) => (
                          <button aria-label={`${({ missing: '断供', plan_risk: '计划风险', critical: '高风险', risk: '风险' } as const)[kind]} ${riskBadges.data.counts[kind]} 项，查看矩阵`} className={`matrix-risk-badge matrix-risk-badge--${kind}`} key={kind} type="button" onClick={() => openMatrixAlert(kind)}>
                            <span>{({ missing: '断供', plan_risk: '计划', critical: '高', risk: '风险' } as const)[kind]}</span><strong>{riskBadges.data.counts[kind]}</strong>
                          </button>
                        ))}
                        {visibleBadgeKinds.length > 0 || riskBadges.data.incomplete ? <HelpTip label="风险角标说明" content="统计全部获准仓库与产品未来30天内的风险事件，不受页面筛选影响。同仓同SKU连续缺货跨周只计一次，库存恢复后再次缺货另计；同一事件在每类角标内只计一次，各类数字不能相加，点击可查看涉及的全部卡片。" /> : null}
                        {riskBadges.data.incomplete ? <span className="matrix-risk-read-state">预警未完整</span> : null}
                      </span> : null}
                      {canReadMatrix && riskBadges.error ? <button className="matrix-risk-read-state" onClick={() => void riskBadges.reload()} type="button">预警读取失败，重试</button> : null}
  </>

  return (
    <FeishuSettingsProvider key={user.id} disabled={sessionExpired}><AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
      brand={{ title: 'Stoka', subtitle: '供应链调度' }}
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('stoka')}
      collapsedModifier="app-shell--collapsed"
      brandRowClassName="brand-row"
      mainClassName="main-area"
      nav={
        <nav className="nav-list" aria-label="主导航">
          {visibleNavGroups.map((group) => (
            <section className="nav-group" key={group.label} aria-label={group.label}>
              <div className="nav-group-title">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <div className={item.id === 'full_matrix' && showMatrixBadges ? 'nav-item-with-badges' : undefined} key={item.id}>
                      <button className={activeNavView === item.id ? 'nav-item nav-item--active' : 'nav-item'} onClick={() => openViewFromNav(item.id)} type="button">
                        <Icon size={17} />
                        <span>{item.label}</span>
                      </button>
                      {item.id === 'full_matrix' ? matrixRiskControls : null}
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </nav>
      }
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={(() => {
              const role = user.isPlatformAdmin ? 'admin' : user.role
              const label = stokaRoleLabel(role)
              const remark = displayRemark(user.roleLabel, [role, label, ...(user.isPlatformAdmin ? ['平台管理员'] : [])])
              return { displayName: user.displayName, role: label, note: remark }
            })()}>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={16} />} label="退出" onClick={() => void logout()} />
</SidebarUserMenu>
      }
      mobile={{ productActions: <FeishuSettingsMobileAction />,
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((value) => !value),
        light: false,
        subtitle: activeViewLabel,
        menu: (
          <>
            {canReadMatrix ? <div className="mobile-menu__risk-badges" aria-label="全盘透视预警">{matrixRiskControls}</div> : null}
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
            {APP_SWITCH_OPTIONS.map((option) => (
              <a
                aria-current={option.current ? 'page' : undefined}
                aria-label={`${option.label} ${option.description}`}
                className="mobile-menu__item"
                href={option.href}
                key={option.label}
                onClick={option.current ? (event) => event.preventDefault() : undefined}
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            <MobileMenuLogoutAction disabled={loggingOut} label="退出" onLogout={() => void logout()} />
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
      <FloatingToolbar bare className="stoka-plan-toolbar stoka-plan-toolbar--with-status" label="全局计划工具">
        {(
          <SyncStatusBar className="stoka-data-freshness" label="数据时效">
            {activeView === 'full_matrix' && workbenchSyncStatus ? workbenchSyncStatus : <StokaBackendReadStatus />}
            {isReadOnlyPreviewActive() ? <span className="muted">飞书连接状态不可模拟</span> : <StokaFeishuPullStatus key={user.id} user={user} />}
          </SyncStatusBar>
        )}
        <div className="stoka-plan-toolbar__actions">
        {!isReadOnlyPreviewActive() ? <StokaFeishuFloatingSync user={user} /> : null}
        {activeView !== 'plan_analysis' && (hasStokaPermission(user, 'entry.demands.read', [...CUSTOMER_OPERATION_ROLES]) || canAccessWorkbenchSubview('matrix', user)) ? (
          <PlanScenarioControl customers={data.customers} products={data.products} warehouses={data.warehouses}
            editorRequest={planEditorRequest}
            plans={data.customerPlans} canEdit={!isReadOnlyPreviewActive()} canPush={!isReadOnlyPreviewActive() && hasStokaPermission(user, 'entry.demands.write', [...CUSTOMER_OPERATION_ROLES]) && Boolean(planPublication.status)} publicationVersion={planPublication.status?.version ?? 0} personal={personalPlanActive} onApply={applyPlanAmplifications} onPreview={previewPlanAmplification}
            loading={loading} loadError={loadError || planLoadError} onReload={() => { void (loadError ? reload() : refreshSharedPlans()) }} />
        ) : null}
        <PlanPublicationNotice notice={planPublication.notice} onAcknowledged={() => planPublication.setNotice(null)} onChanged={() => planPublication.reload(true)} />
        {PLAN_MODEL_VIEWS.has(activeView) ? (
          <PlanModelSelector
            value={planModel}
            onChange={(nextPlanModel) => void changePlanModel(nextPlanModel)}
          />
        ) : null}
        <div className="stoka-plan-toolbar__notices"><DeletionNoticeCenter identityKey={isReadOnlyPreviewActive() ? null : user.id} adapter={deletionNoticeAdapter} mobileTrigger={{ label: '更多', icon: <Ellipsis aria-hidden="true" size={16} /> }} /></div>
        </div>
      </FloatingToolbar>
      <ContentRefreshTransition preserveScroll={false} transitionKey={activeView}>
        <Suspense fallback={<PageLoadingFallback />}>
          {renderActiveView()}
        </Suspense>
      </ContentRefreshTransition>
    </AppShell></FeishuSettingsProvider>
  )
}

export function App() {
  const [needsIntegrationLogin, setNeedsIntegrationLogin] = useState(false)
  const integrationEmbed = new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  const [user, setUser] = useState<User | null>(null)
  useFeishuIntegrationEmbed({ enabled: integrationEmbed && !user, sessionExpired: needsIntegrationLogin, sessionExpiredEvent: SESSION_EXPIRED_EVENT })
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [ready, setReady] = useState(false)

  const loadCurrentUser = useCallback(async () => {
    setReady(false)
    await requestJson<{ user: User | null }>('/api/me')
      .then((data) => {
        setUser(data.user)
        setNeedsIntegrationLogin(!data.user)
        setAccessDeniedMessage('')
      })
      .catch((error) => {
        const status = requestErrorStatus(error)
        setNeedsIntegrationLogin(status === 401)
        setUser(null)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, '无权访问库存调度'))
      })
      .finally(() => setReady(true))
  }, [])

  useEffect(() => {
    void loadCurrentUser()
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
      return nextUser
    })
  }

  if (!ready) {
    return <FullscreenState loading><LoadingState message="Stoka 正在加载" /></FullscreenState>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedPage message={accessDeniedMessage} />
  }

  if (!user) {
    if (integrationEmbed) return <SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} />
    return <PassAuthRedirectPage />
  }

  return (
    <AccountThemeProvider toastEventName="stoka:toast" authUserId={user.authUserId ?? null}><SummaryPreferencesProvider appId="stoka" userId={user.id}>
      <StokaWorkspace
        key={user.id}
        user={user}
        onLogout={() => {
          setAccessDeniedMessage('')
          setUser(null)
        }}
        onPermissionDebugExit={loadCurrentUser}
        onUserPreferencesChange={mergeUserPreferences}
      />
    </SummaryPreferencesProvider></AccountThemeProvider>
  )
}

export default App
