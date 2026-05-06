import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, ChevronDown, LogOut, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { User, ThemeMode } from './types'
import { navGroups, defaultActiveViewForRole, APP_SWITCH_OPTIONS, ResultWorkspaceTab, resultTabFromView, normalizeActiveView, canAccessNavItem, canAccessView, readStoredActiveView, readStoredResultTab, writeStoredResultTab, writeStoredActiveView, readStoredTheme, writeStoredTheme } from './navigation'
import { requestErrorStatus, requestErrorMessage, requestJson, revokePassAuthSession } from './api/client'
import { useAppData } from './hooks/useAppData'
import { useViewState } from './hooks/useViewState'
import { PassAuthRedirectPage, AccessDeniedPage } from './pages/auth/AuthPages'
import { CoverageBoardPage } from './pages/workbench/CoverageBoardPage'
import { WeeklyMatrixPage } from './pages/workbench/WeeklyMatrixPage'
import { SnapshotDiffPage } from './pages/workbench/SnapshotDiffPage'
import { ComponentDemoPage } from './pages/workbench/ComponentDemoPage'
import { ResultPage } from './pages/analytics/ResultPage'
import { InventoryTimelinePage } from './pages/analytics/InventoryTimelinePage'
import { DemandPage } from './pages/entry/DemandPage'
import { InventoryPage } from './pages/entry/InventoryPage'
import { QuotaPage } from './pages/entry/QuotaPage'
import { ShipmentPage } from './pages/entry/ShipmentPage'
import { OutboundRegistrationPage } from './pages/entry/OutboundRegistrationPage'
import { ParameterPage } from './pages/config/ParameterPage'
import { MasterDataPage } from './pages/config/MasterDataPage'
import { CustomerCenterPage } from './pages/config/CustomerCenterPage'
import { CustomerWorkbenchPage } from './pages/config/CustomerWorkbenchPage'
import { SystemSettingsPage } from './pages/system/SystemSettingsPage'
import { LogsPage } from './pages/system/LogsPage'

const STOKA_ROLE_LABELS: Record<string, string> = {
  admin: '管理员',
  planner: '计划员',
  upstream_china: '上游中国库存',
  upstream_singapore: '上游新加坡船期',
  dashboard_viewer: '总览看板',
}

function stokaRoleLabel(role: string) {
  return STOKA_ROLE_LABELS[role] ?? role
}

export function AppShell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [activeView, setActiveView] = useViewState(readStoredActiveView(user))
  const [resultTab, setResultTab] = useState<ResultWorkspaceTab>(() => readStoredResultTab(user))
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('stoka:sidebar') === 'collapsed')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme(user))
  const { data, busy, loading, loadError, reload, recalculate } = useAppData({ user, activeView })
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
    () => visibleNavGroups.flatMap((group) => group.items).find((item) => item.id === activeView)?.label ?? '覆盖看板',
    [activeView, visibleNavGroups],
  )

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStoredTheme(user, theme)
  }, [theme, user])

  useEffect(() => {
    localStorage.setItem('stoka:sidebar', sidebarCollapsed ? 'collapsed' : 'expanded')
  }, [sidebarCollapsed])

  useEffect(() => {
    writeStoredResultTab(user, resultTab)
  }, [resultTab, user])

  useEffect(() => {
    const normalizedView = normalizeActiveView(activeView)
    if (normalizedView !== activeView) {
      const legacyTab = resultTabFromView(activeView)
      if (legacyTab) setResultTab(legacyTab)
      setActiveView(normalizedView)
      return
    }

    if (!canAccessView(normalizedView, user.role)) {
      setActiveView(defaultActiveViewForRole(user.role))
      return
    }
    writeStoredActiveView(user, normalizedView)
  }, [activeView, setActiveView, user])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [activeView])

  async function logout() {
    await Promise.allSettled([
      requestJson('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
      revokePassAuthSession(),
    ])
    onLogout()
  }

  function renderActiveView() {
    if (loading) return <main className="loading-screen">读取数据中</main>
    if (loadError) {
      return (
        <main className="loading-screen">
          <strong>数据加载失败</strong>
          <span>{loadError}</span>
        </main>
      )
    }

    switch (activeView) {
      case 'coverage_board':
        return <CoverageBoardPage onRecalculate={() => recalculate()} busy={busy} />
      case 'weekly_matrix':
        return <WeeklyMatrixPage />
      case 'snapshot_diff':
        return <SnapshotDiffPage />
      case 'component_demo':
        return <ComponentDemoPage />
      case 'dashboard':
        return <CoverageBoardPage onRecalculate={() => recalculate()} busy={busy} />
      case 'result':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab={resultTab} onTabChange={setResultTab} />
      case 'parameters':
        return <ParameterPage data={data} reload={reload} />
      case 'settings':
        return (
          <SystemSettingsPage
            data={data}
            reload={reload}
            theme={theme}
            onThemeChange={setTheme}
            sidebarCollapsed={sidebarCollapsed}
            onSidebarCollapsedChange={setSidebarCollapsed}
            canManageBackups={user.role === 'admin'}
          />
        )
      case 'demands':
        return <DemandPage data={data} reload={reload} onOpenOutbound={() => setActiveView('outbound_registration')} />
      case 'outbound_registration':
        return <OutboundRegistrationPage data={data} reload={reload} onRecalculate={() => recalculate()} />
      case 'inventory':
        return <InventoryPage data={data} reload={reload} />
      case 'inventoryTimeline':
        return <InventoryTimelinePage data={data} />
      case 'shipments':
        return <ShipmentPage data={data} reload={reload} />
      case 'quotas':
        return <QuotaPage data={data} reload={reload} />
      case 'allocations':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="allocations" onTabChange={setResultTab} />
      case 'shortages':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="shortages" onTabChange={setResultTab} />
      case 'alerts':
        return <ResultPage data={data} onRecalculate={recalculate} busy={busy} activeTab="alerts" onTabChange={setResultTab} />
      case 'master':
        return <MasterDataPage data={data} reload={reload} />
      case 'customers':
        return <CustomerCenterPage data={data} reload={reload} />
      case 'customer_workbench':
        return <CustomerWorkbenchPage data={data} reload={reload} />
      case 'logs':
        return <LogsPage data={data} />
      default:
        return <CoverageBoardPage onRecalculate={() => recalculate()} busy={busy} />
    }
  }

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--collapsed' : 'app-shell'}>
      <header className="mobile-header">
        <div className="mobile-header__brand">
          <strong>Stoka</strong>
          <span>{activeViewLabel}</span>
        </div>
        <button
          aria-expanded={mobileMenuOpen}
          aria-label={mobileMenuOpen ? '关闭手机菜单' : '打开手机菜单'}
          className="icon-button mobile-menu-toggle"
          onClick={() => setMobileMenuOpen((value) => !value)}
          type="button"
        >
          {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
        </button>
        {mobileMenuOpen ? (
          <nav aria-label="手机导航" className="mobile-menu" role="menu">
            {visibleNavGroups.flatMap((group) =>
              group.items.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={`${group.label}-${item.id}`}
                    className={activeView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                    onClick={() => setActiveView(item.id)}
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
            <span>Supply Plan</span>
          </div>
          <button
            className="icon-button"
            type="button"
            title={sidebarCollapsed ? '展开导航' : '收起导航'}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <nav className="nav-list" aria-label="主导航">
          {visibleNavGroups.map((group) => (
            <section className="nav-group" key={group.label} aria-label={group.label}>
              <div className="nav-group-title">{group.label}</div>
              <div className="nav-group-items">
                {group.items.map((item) => {
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      className={activeView === item.id ? 'nav-item nav-item--active' : 'nav-item'}
                      onClick={() => setActiveView(item.id)}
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
        <details className="sidebar-app-switch">
          <summary className="sidebar-app-switch__summary">
            <span aria-hidden="true" className="sidebar-app-switch__icon">
              <ArrowLeftRight size={15} />
            </span>
            <span className="sidebar-app-switch__label">切换软件</span>
            <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
          </summary>
          <div className="sidebar-app-switch__menu">
            <a
              className="sidebar-app-switch__option"
              href="/stoka/"
              aria-current="page"
              onClick={(event) => event.preventDefault()}
            >
              <span className="sidebar-app-switch__option-name">Stoka</span>
              <span className="sidebar-app-switch__action">计划</span>
            </a>
            <a
              className="sidebar-app-switch__option"
              href="/formdesk/"
            >
              <span className="sidebar-app-switch__option-name">FormDesk</span>
              <span className="sidebar-app-switch__action">制单</span>
            </a>
            <a className="sidebar-app-switch__option" href="/passauth/">
              <span className="sidebar-app-switch__option-name">PassAuth</span>
              <span className="sidebar-app-switch__action">账号</span>
            </a>
          </div>
        </details>
        <div className="sidebar-footer">
          <div>
            <strong>{user.displayName}</strong>
            <span>{stokaRoleLabel(user.role)}</span>
          </div>
          <button className="icon-button" onClick={() => void logout()} title="退出" type="button">
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <main className="main-area">{renderActiveView()}</main>
    </div>
  )
}

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    requestJson<{ user: User | null }>('/api/me')
      .then((data) => {
        setUser(data.user)
        setAccessDeniedMessage('')
      })
      .catch((error) => {
        const status = requestErrorStatus(error)
        setUser(null)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, 'Stoka access denied'))
      })
      .finally(() => setReady(true))
  }, [])

  if (!ready) {
    return <main className="loading-screen">Stoka</main>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedPage message={accessDeniedMessage} />
  }

  if (!user) {
    return <PassAuthRedirectPage />
  }

  return <AppShell user={user} onLogout={() => {
    setAccessDeniedMessage('')
    setUser(null)
  }} />
}

export default App
