import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { LogOut, Menu, X } from 'lucide-react'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { User, ThemeMode } from './types'
import { navGroups, defaultActiveViewForRole, APP_SWITCH_OPTIONS, canAccessNavItem, canAccessView, readStoredActiveView, writeStoredActiveView, readStoredTheme, writeStoredTheme } from './navigation'
import { requestErrorStatus, requestErrorMessage, requestJson, revokePassAuthSession } from './api/client'
import { useAppData } from './hooks/useAppData'
import { useSessionGuard } from './hooks/useSessionGuard'
import { useViewState } from './hooks/useViewState'
import { PassAuthRedirectPage, AccessDeniedPage } from './pages/auth/AuthPages'
import { ToastContainer } from './components/Toast'
import { STOKA_TOAST_EVENT, type ToastEventDetail } from './components/toastEvents'
import { useToast } from './hooks/useToast'
import { PlanModelSelector } from './components/PlanModelSelector'
import { ContentRefreshTransition } from './components/ContentRefreshTransition'
import { Page } from './components/Primitives'
import { IconButton } from '@trada/ui/controls'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { AppSwitchMenu, PermissionDebugFloatingNotice as PermissionDebugNotice, SidebarCollapseButton } from '@trada/ui/shell'
import { ErrorState } from '@trada/ui/states'
import { DEFAULT_PLAN_MODEL, normalizePlanModel, type PlanModel } from './planModel'

const CoverageBoardPage = lazy(() =>
  import('./pages/workbench/CoverageBoardPage').then((module) => ({ default: module.CoverageBoardPage })),
)
const FullMatrixPage = lazy(() =>
  import('./pages/workbench/FullMatrixPage').then((module) => ({ default: module.FullMatrixPage })),
)
const WarehouseInventoryPage = lazy(() =>
  import('./pages/workbench/WarehouseInventoryPage').then((module) => ({ default: module.WarehouseInventoryPage })),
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
const DemandPage = lazy(() =>
  import('./pages/entry/DemandPage').then((module) => ({ default: module.DemandPage })),
)
const InventoryPage = lazy(() =>
  import('./pages/entry/InventoryPage').then((module) => ({ default: module.InventoryPage })),
)
const ShipmentPage = lazy(() =>
  import('./pages/entry/ShipmentPage').then((module) => ({ default: module.ShipmentPage })),
)
const OutboundRegistrationPage = lazy(() =>
  import('./pages/entry/OutboundRegistrationPage').then((module) => ({ default: module.OutboundRegistrationPage })),
)
const MasterDataPage = lazy(() =>
  import('./pages/config/MasterDataPage').then((module) => ({ default: module.MasterDataPage })),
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

const STOKA_ROLE_LABELS: Record<string, string> = {
  admin: '管理员',
  planner: '计划员',
  sales_assistant: '销售助理',
  key_account: 'KA',
  upstream_china: '库存更新员',
  upstream_singapore: '船期计划员',
  dashboard_viewer: '总览看板',
}

const PLAN_MODEL_VIEWS = new Set(['coverage_board', 'full_matrix', 'warehouse_inventory', 'shortage_worklist', 'sku_trend', 'demands', 'outbound_registration'])
const INTERNAL_DRILLDOWN_VIEWS = new Set(['sku_trend'])
const INVENTORY_WRITE_ROLES = new Set(['admin', 'sales_assistant', 'upstream_china'])

type WorkbenchSubview = 'overview' | 'matrix' | 'warehouse_pool'

const WORKBENCH_SUBVIEWS: Array<{ id: WorkbenchSubview; label: string }> = [
  { id: 'overview', label: '总览' },
  { id: 'matrix', label: '矩阵' },
  { id: 'warehouse_pool', label: '仓库产品池' },
]

function stokaRoleLabel(role: string) {
  return STOKA_ROLE_LABELS[role] ?? role
}

function permissionDebugAccountLabel(account: { displayName: string; username: string }) {
  return account.displayName.trim() || account.username
}

function canRenderActiveView(viewId: string, role: string) {
  if (canAccessView(viewId, role)) return true
  if (!INTERNAL_DRILLDOWN_VIEWS.has(viewId)) return false

  return canAccessView('full_matrix', role)
}

function canWriteInventory(role: string) {
  return INVENTORY_WRITE_ROLES.has(role)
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
  return (
    <main className="loading-screen page-loading-fallback trada-route-loading" aria-live="polite">
      <span>{children}</span>
    </main>
  )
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
  'customerScope' | 'defaultCustomerId' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers' | 'defaultPlanModel'
>>

export function AppShell({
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
  const [workbenchSubview, setWorkbenchSubview] = useState<WorkbenchSubview>('matrix')
  const [workbenchSyncStatus, setWorkbenchSyncStatus] = useState<ReactNode>(null)
  const [analysisContext, setAnalysisContext] = useState<AnalysisContext>({})
  const [planModel, setPlanModel] = useState<PlanModel>(() => normalizePlanModel(user.defaultPlanModel ?? DEFAULT_PLAN_MODEL))
  const [savingPlanModel, setSavingPlanModel] = useState(false)

  function openViewFromNav(view: string) {
    setAnalysisContext({})
    if (view === 'full_matrix') {
      setWorkbenchSubview('matrix')
    }
    setActiveView(view)
  }
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('stoka:sidebar') === 'collapsed')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme(user))
  const [permissionDebugExiting, setPermissionDebugExiting] = useState(false)
  const [sidebarNavScrolling, setSidebarNavScrolling] = useState(false)
  const sidebarNavScrollTimerRef = useRef<number | null>(null)
  const { data, loading, loadError, reload } = useAppData({ user, activeView })
  const { toasts, pushToast } = useToast()
  const sessionExpired = useSessionGuard()
  const visibleNavGroups = useMemo(
    () =>
      navGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => canAccessNavItem(item, user.role)),
        }))
        .filter((group) => group.items.length > 0),
    [user.role],
  )
  const activeViewLabel = useMemo(
    () => {
      if (activeView === 'sku_trend') return 'SKU 时间线'
      return visibleNavGroups.flatMap((group) => group.items).find((item) => item.id === activeView)?.label ?? '全盘透视'
    },
    [activeView, visibleNavGroups],
  )
  const activeNavView = activeView === 'sku_trend' ? 'full_matrix' : activeView
  const canOpenInventoryTimeline = canAccessView('full_matrix', user.role)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStoredTheme(user, theme)
  }, [theme, user])

  useEffect(() => {
    localStorage.setItem('stoka:sidebar', sidebarCollapsed ? 'collapsed' : 'expanded')
  }, [sidebarCollapsed])

  useEffect(() => {
    if (!canRenderActiveView(activeView, user.role)) {
      setActiveView(defaultActiveViewForRole(user.role))
      return
    }
    writeStoredActiveView(user, activeView)
  }, [activeView, setActiveView, user])

  useEffect(() => {
    setPlanModel(normalizePlanModel(user.defaultPlanModel ?? DEFAULT_PLAN_MODEL))
  }, [user.defaultPlanModel])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [activeView])

  useEffect(() => {
    function handleToast(event: Event) {
      const detail = (event as CustomEvent<ToastEventDetail>).detail
      if (!detail?.message) return
      pushToast(detail.message, detail.tone)
    }

    window.addEventListener(STOKA_TOAST_EVENT, handleToast)
    return () => window.removeEventListener(STOKA_TOAST_EVENT, handleToast)
  }, [pushToast])

  useEffect(() => {
    return () => {
      if (sidebarNavScrollTimerRef.current) {
        window.clearTimeout(sidebarNavScrollTimerRef.current)
      }
    }
  }, [])

  const handleSidebarNavScroll = useCallback(() => {
    setSidebarNavScrolling(true)

    if (sidebarNavScrollTimerRef.current) {
      window.clearTimeout(sidebarNavScrollTimerRef.current)
    }

    sidebarNavScrollTimerRef.current = window.setTimeout(() => {
      setSidebarNavScrolling(false)
      sidebarNavScrollTimerRef.current = null
    }, 700)
  }, [])

  async function logout() {
    await Promise.allSettled([
      requestJson('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
      revokePassAuthSession(),
    ])
    onLogout()
  }

  async function exitPermissionDebug() {
    setPermissionDebugExiting(true)
    try {
      await requestJson('/api/auth/permission-debug', { method: 'DELETE' })
      removePassAuthDebugQuery()
      await onPermissionDebugExit()
      pushToast('已回到默认账号。', 'success')
    } catch (error) {
      pushToast(error instanceof Error ? error.message : '退出模拟失败。', 'error')
    } finally {
      setPermissionDebugExiting(false)
    }
  }

  async function changePlanModel(nextPlanModel: PlanModel) {
    setPlanModel(nextPlanModel)
    setSavingPlanModel(true)
    try {
      const preferences = await requestJson<UserPreferenceUpdate>('/api/user-preferences/default-plan-model', {
        method: 'PUT',
        body: JSON.stringify({ planModel: nextPlanModel }),
      })
      onUserPreferencesChange(preferences)
    } catch (error) {
      pushToast(error instanceof Error ? error.message : '计划口径偏好保存失败。', 'error')
    } finally {
      setSavingPlanModel(false)
    }
  }

  function renderWorkbenchToolbar() {
    return (
      <div className="workbench-tab-toolbar" role="toolbar" aria-label="全盘透视视角切换">
        <div className="result-tabs workbench-subview-tabs" role="tablist" aria-label="工作台视角">
          {WORKBENCH_SUBVIEWS.map((subview) => (
            <button
              aria-selected={workbenchSubview === subview.id}
              className={workbenchSubview === subview.id ? 'result-tab result-tab--active' : 'result-tab'}
              key={subview.id}
              onClick={() => {
                if (workbenchSubview !== subview.id) {
                  setWorkbenchSyncStatus(null)
                  setWorkbenchSubview(subview.id)
                }
              }}
              role="tab"
              tabIndex={workbenchSubview === subview.id ? 0 : -1}
              type="button"
            >
              {subview.label}
            </button>
          ))}
        </div>
        <div className="workbench-tab-toolbar__sync">
          {workbenchSyncStatus}
        </div>
      </div>
    )
  }

  function renderWorkbenchSubview() {
    switch (workbenchSubview) {
      case 'overview':
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <CoverageBoardPage
              embedded
              planModel={planModel}
              onSyncStatusChange={setWorkbenchSyncStatus}
              onOpenShortage={(context) => {
                setAnalysisContext(context)
                setActiveView('shortage_worklist')
              }}
            />
          </Suspense>
        )
      case 'warehouse_pool':
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <WarehouseInventoryPage
              embedded
              planModel={planModel}
              onSyncStatusChange={setWorkbenchSyncStatus}
              onOpenTrend={(context) => {
                setAnalysisContext(context)
                setActiveView('sku_trend')
              }}
            />
          </Suspense>
        )
      case 'matrix':
      default:
        return (
          <Suspense fallback={<PageLoadingFallback />}>
            <FullMatrixPage
              data={data}
              embedded
              planModel={planModel}
              onSyncStatusChange={setWorkbenchSyncStatus}
              onOpenShortage={(context) => {
                setAnalysisContext(context)
                setActiveView('shortage_worklist')
              }}
              onOpenTrend={(context) => {
                setAnalysisContext(context)
                setActiveView('sku_trend')
              }}
            />
          </Suspense>
        )
    }
  }

  function renderSupplyWorkbenchView() {
    return (
      <Page
        title="全盘透视"
        description="统一查看总览结论、SKU x 大仓 x 周期矩阵明细，以及仓库产品池的库存与备选覆盖。"
      >
        {renderWorkbenchToolbar()}
        {renderWorkbenchSubview()}
      </Page>
    )
  }

  function renderActiveView() {
    if (loading) return <PageLoadingFallback>读取数据中</PageLoadingFallback>
    if (loadError) {
      return (
        <main className="loading-screen">
          <ErrorState title="数据加载失败" message={loadError} />
        </main>
      )
    }

    switch (activeView) {
      case 'coverage_board':
        return (
          <CoverageBoardPage
            planModel={planModel}
            onOpenShortage={(context) => {
              setAnalysisContext(context)
              setActiveView('shortage_worklist')
            }}
          />
        )
      case 'component_demo':
        return <ComponentDemoPage />
      case 'full_matrix':
        return renderSupplyWorkbenchView()
      case 'warehouse_inventory':
        return (
          <WarehouseInventoryPage
            planModel={planModel}
            onOpenTrend={(context) => {
              setAnalysisContext(context)
              setActiveView('sku_trend')
            }}
          />
        )
      case 'shortage_worklist':
        return (
          <ResultPage
            data={data}
            planModel={planModel}
            initialContext={analysisContext}
            user={user}
            canOpenTrend={canOpenInventoryTimeline}
            onOpenTrend={(context) => {
              if (!canOpenInventoryTimeline) return
              setAnalysisContext(context)
              setActiveView('sku_trend')
            }}
            onOpenShipments={(context) => {
              if (context) setAnalysisContext(context)
              setActiveView('shipments')
            }}
          />
        )
      case 'settings':
        return (
          <SystemSettingsPage
            data={data}
            reload={reload}
            user={user}
            onUserPreferencesChange={onUserPreferencesChange}
            theme={theme}
            onThemeChange={setTheme}
            sidebarCollapsed={sidebarCollapsed}
            onSidebarCollapsedChange={setSidebarCollapsed}
            canManageBackups={user.role === 'admin'}
            canManageParameters={user.role === 'admin'}
          />
        )
      case 'demands':
        return <DemandPage data={data} reload={reload} user={user} planModel={planModel} />
      case 'outbound_registration':
        return <OutboundRegistrationPage data={data} reload={reload} user={user} planModel={planModel} />
      case 'inventory':
        return <InventoryPage data={data} reload={reload} canEdit={user.role !== 'key_account'} />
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
            data={data}
            reload={reload}
            initialContext={analysisContext}
            canEdit={user.role !== 'key_account'}
            canEnterInventory={canWriteInventory(user.role)}
          />
        )
      case 'master':
        return <MasterDataPage data={data} reload={reload} />
      case 'customer_workbench':
        return <CustomerWorkbenchPage data={data} reload={reload} />
      case 'logs':
        return <LogsPage data={data} />
      default:
        return renderSupplyWorkbenchView()
    }
  }

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--collapsed' : 'app-shell'}>
      <header className="mobile-header">
        <div className="mobile-header__brand">
          <strong>Stoka</strong>
          <span>{activeViewLabel}</span>
        </div>
        <IconButton
          aria-expanded={mobileMenuOpen}
          className="mobile-menu-toggle"
          icon={mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
          label={mobileMenuOpen ? '关闭手机菜单' : '打开手机菜单'}
          light={false}
          onClick={() => setMobileMenuOpen((value) => !value)}
        />
        {mobileMenuOpen ? (
          <nav aria-label="手机导航" className="mobile-menu" role="menu">
            {visibleNavGroups.flatMap((group) =>
              group.items.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={`${group.label}-${item.id}`}
                    className={activeNavView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                    onClick={() => openViewFromNav(item.id)}
                    role="menuitem"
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
                role="menuitem"
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            <button
              className="mobile-menu__item mobile-menu__item--logout"
              onClick={() => void logout()}
              role="menuitem"
              type="button"
            >
              <LogOut aria-hidden="true" size={16} />
              <span>退出</span>
            </button>
          </nav>
        ) : null}
      </header>
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-block">
            <strong>Stoka</strong>
            <span>供应链调度</span>
          </div>
          <SidebarCollapseButton
            collapsed={sidebarCollapsed}
            onToggle={() => setSidebarCollapsed((value) => !value)}
          />
        </div>
        <nav
          className={sidebarNavScrolling ? 'nav-list nav-list--scrolling' : 'nav-list'}
          aria-label="主导航"
          onScroll={handleSidebarNavScroll}
        >
          {visibleNavGroups.map((group) => (
            <section className="nav-group" key={group.label} aria-label={group.label}>
              <div className="nav-group-title">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      className={activeNavView === item.id ? 'nav-item nav-item--active' : 'nav-item'}
                      onClick={() => openViewFromNav(item.id)}
                      type="button"
                    >
                      <Icon size={17} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
        </nav>
        <AppSwitchMenu options={APP_SWITCH_OPTIONS} collapsed={sidebarCollapsed} />
        <div className="sidebar-footer">
          <div>
            <strong>{user.displayName}</strong>
            <span>{user.roleLabel?.trim() || stokaRoleLabel(user.role)}</span>
          </div>
          <IconButton icon={<LogOut size={16} />} label="退出" light={false} onClick={() => void logout()} />
        </div>
      </aside>
      <main className="main-area">
        <PermissionDebugFloatingNotice
          isExiting={permissionDebugExiting}
          onExit={() => void exitPermissionDebug()}
          user={user}
        />
        <ContentRefreshTransition preserveScroll={false} transitionKey={activeView}>
          <Suspense fallback={<PageLoadingFallback />}>
            {renderActiveView()}
          </Suspense>
        </ContentRefreshTransition>
        {PLAN_MODEL_VIEWS.has(activeView) ? (
          <PlanModelSelector
            saving={savingPlanModel}
            value={planModel}
            onChange={(nextPlanModel) => void changePlanModel(nextPlanModel)}
          />
        ) : null}
      </main>
      <ToastContainer toasts={toasts} />
      <SessionExpiredDialog
        open={sessionExpired}
        loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.stoka}`}
      />
    </div>
  )
}

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [ready, setReady] = useState(false)

  const loadCurrentUser = useCallback(async () => {
    setReady(false)
    await requestJson<{ user: User | null }>('/api/me')
      .then((data) => {
        setUser(data.user)
        setAccessDeniedMessage('')
      })
      .catch((error) => {
        const status = requestErrorStatus(error)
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
    return <main className="loading-screen">Stoka</main>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedPage message={accessDeniedMessage} />
  }

  if (!user) {
    return <PassAuthRedirectPage />
  }

  return (
    <AppShell
      user={user}
      onLogout={() => {
        setAccessDeniedMessage('')
        setUser(null)
      }}
      onPermissionDebugExit={loadCurrentUser}
      onUserPreferencesChange={mergeUserPreferences}
    />
  )
}

export default App
