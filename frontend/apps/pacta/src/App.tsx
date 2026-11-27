import { useCallback, useEffect, useState } from 'react'
import {
  FileCheck2,
  FilePenLine,
  Inbox,
  LogOut,
  Settings,
  SlidersHorizontal,
  Truck,
} from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_API_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import {
  AppShell,
  MobileMenuLogoutAction,
  SidebarNavGroup,
  SidebarUserMenu,
  SidebarUserMenuAction,
} from '@trada/ui/shell'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import {
  FeishuSettingsMobileAction,
  FeishuSettingsProvider,
  FeishuSettingsSidebarAction,
} from '../../../integrations/feishuIdentity'
import { ContractEntryPage } from '../../../integrations/contractEntry'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from './api'
import { ContractsOrdersPage } from './components/ContractsOrdersPage'
import { DispatchTransportPage } from './components/DispatchTransportPage'
import { PactaSettingsPage } from './components/PactaSettingsPage'
import { PendingAttributionPage } from './components/PendingAttributionPage'
import { PreferencesPage } from './components/PreferencesPage'
import type { PactaBootstrapResponse } from './types'

type PactaView = 'contract-entry' | 'contracts' | 'dispatch' | 'pending' | 'preferences' | 'settings'
type ContractKindFilter = 'all' | 'sale' | 'purchase'

const APP_BRAND = appBrandFor('pacta')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('pacta')
const LOGIN_HREF = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/pacta/')}`
const VALID_VIEWS: readonly PactaView[] = ['contract-entry', 'contracts', 'dispatch', 'pending', 'preferences', 'settings']

function readViewFromLocation(): PactaView {
  const value = new URLSearchParams(window.location.search).get('view')
  return VALID_VIEWS.includes(value as PactaView) ? (value as PactaView) : 'contracts'
}

function readKindFromLocation(): ContractKindFilter {
  const value = new URLSearchParams(window.location.search).get('kind')
  return value === 'sale' || value === 'purchase' ? value : 'all'
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<PactaBootstrapResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [authStatus, setAuthStatus] = useState(0)
  const [error, setError] = useState('')
  const [view, setView] = useState<PactaView>(readViewFromLocation)
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>(readKindFromLocation)
  const [pendingDispatchBatchId, setPendingDispatchBatchId] = useState<string | null>(null)
  const [editingContractId, setEditingContractId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)

  const actor = bootstrap?.actor ?? null
  const isAdmin = Boolean(actor && (actor.isPlatformAdmin || actor.role === 'admin'))

  const sessionExpired = useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled: Boolean(actor) && !loggingOut,
    passAuthKeepAlive: api.refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await api.bootstrap()
      setBootstrap(data)
      setAuthStatus(0)
      setError('')
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        setAuthStatus(cause.status)
      } else {
        setError(cause instanceof ApiError ? cause.message : '加载 Pacta 工作区失败')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  // Keep URL query synchronized for refresh-safe navigation
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const effectiveView: PactaView = view === 'settings' && bootstrap && !isAdmin ? 'contracts' : view
    if (effectiveView !== view) {
      setView(effectiveView)
      return
    }
    params.set('view', effectiveView)
    if (effectiveView === 'contracts' && kindFilter !== 'all') {
      params.set('kind', kindFilter)
    } else {
      params.delete('kind')
    }
    const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`
    if (nextUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [view, kindFilter, bootstrap, isAdmin])

  useEffect(() => {
    const onPopState = () => {
      setView(readViewFromLocation())
      setKindFilter(readKindFromLocation())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const handleLogout = async () => {
    setLoggingOut(true)
    try {
      await api.logout()
      notifySessionRevoked()
      window.location.assign(LOGIN_HREF)
    } catch {
      setLoggingOut(false)
      toast('退出登录失败，请稍后重试', 'error')
    }
  }

  const navigate = (next: PactaView) => {
    setView(next)
    setMenuOpen(false)
  }

  const openDispatchBatch = (batchId: string) => {
    setPendingDispatchBatchId(batchId)
    setView('dispatch')
  }

  if (loading) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在加载 Pacta 合同履约工作区..." />
      </FullscreenState>
    )
  }

  if (authStatus === 401) {
    return <PassAuthRedirectScreen module="pacta" />
  }

  if (authStatus === 403) {
    return (
      <AccessDeniedScreen
        eyebrow="Pacta｜合同履约"
        heading="无权访问 Pacta"
        message="当前账号尚未开通合同履约模块权限，请联系平台管理员授权。"
      />
    )
  }

  if (error || !bootstrap) {
    return (
      <FullscreenState>
        <ErrorState
          message={error || '无法加载 Pacta 工作区'}
          action={<Button onClick={() => void loadBootstrap()}>重试</Button>}
        />
      </FullscreenState>
    )
  }

  const pendingCount = bootstrap.pendingAttributionCount

  const navItems: Array<{
    key: PactaView
    label: string
    icon: typeof FileCheck2
    badge?: number
  }> = [
    { key: 'contract-entry', label: '合同录入', icon: FilePenLine },
    { key: 'contracts', label: '合同与订单', icon: FileCheck2 },
    { key: 'dispatch', label: '提货与运输', icon: Truck },
    { key: 'pending', label: '待归属单据', icon: Inbox, badge: pendingCount },
  ]

  const desktopNav = (
    <SidebarNavGroup label="履约工作台">
      {navItems.map((item) => {
        const Icon = item.icon
        const active = view === item.key
        return (
          <button
            key={item.key}
            type="button"
            className={`nav-link${active ? ' nav-link--active' : ''}`}
            aria-current={active ? 'page' : undefined}
            title={item.label}
            onClick={() => navigate(item.key)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{item.label}</span>
            {item.badge && item.badge > 0 ? <PendingCountBadge count={item.badge} label="待归属单据" /> : null}
          </button>
        )
      })}
    </SidebarNavGroup>
  )

  const sidebarFooter = (
    <>
      <div className="sidebar-utility-nav">
        <button
          type="button"
          className={`nav-link${view === 'preferences' ? ' nav-link--active' : ''}`}
          aria-current={view === 'preferences' ? 'page' : undefined}
          title="偏好设置"
          onClick={() => navigate('preferences')}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
          <span>偏好设置</span>
        </button>
        {isAdmin ? (
          <button
            type="button"
            className={`nav-link${view === 'settings' ? ' nav-link--active' : ''}`}
            aria-current={view === 'settings' ? 'page' : undefined}
            title="Pacta 设置"
            onClick={() => navigate('settings')}
          >
            <Settings size={16} aria-hidden="true" />
            <span>Pacta 设置</span>
          </button>
        ) : null}
      </div>
      <SidebarUserMenu
        productActions={<FeishuSettingsSidebarAction />}
        userIdentity={{
          displayName: bootstrap.actor.displayName,
          role: isAdmin ? '管理员' : '履约制单员',
          username: bootstrap.actor.username,
        }}
      >
        <SidebarUserMenuAction
          icon={<LogOut size={15} aria-hidden="true" />}
          label="退出登录"
          onClick={() => void handleLogout()}
        />
      </SidebarUserMenu>
    </>
  )

  const mobileMenu = (
    <>
      {navItems.map((item) => {
        const Icon = item.icon
        const active = view === item.key
        return (
          <button
            key={item.key}
            type="button"
            className={`nav-link${active ? ' nav-link--active' : ''}`}
            aria-current={active ? 'page' : undefined}
            onClick={() => navigate(item.key)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{item.label}</span>
            {item.badge && item.badge > 0 ? <PendingCountBadge count={item.badge} label="待归属单据" /> : null}
          </button>
        )
      })}
      <button
        type="button"
        className={`nav-link${view === 'preferences' ? ' nav-link--active' : ''}`}
        onClick={() => navigate('preferences')}
      >
        <SlidersHorizontal size={16} aria-hidden="true" />
        <span>偏好设置</span>
      </button>
      {isAdmin ? (
        <button
          type="button"
          className={`nav-link${view === 'settings' ? ' nav-link--active' : ''}`}
          onClick={() => navigate('settings')}
        >
          <Settings size={16} aria-hidden="true" />
          <span>Pacta 设置</span>
        </button>
      ) : null}
      <MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void handleLogout()} />
    </>
  )

  const activeTitle =
    view === 'contract-entry'
      ? '合同录入'
      : view === 'contracts'
        ? '合同与订单'
        : view === 'dispatch'
          ? '提货与运输'
          : view === 'pending'
            ? '待归属单据'
            : view === 'preferences'
              ? '偏好设置'
              : 'Pacta 设置'

  return (
    <AccountThemeProvider authUserId={bootstrap.actor.authUserId}>
      <FeishuSettingsProvider>
        <AppShell
          brand={APP_BRAND}
          version={getAppReleaseVersion('pacta')}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((v) => !v)}
          nav={desktopNav}
          footer={sidebarFooter}
          appSwitchOptions={APP_SWITCH_OPTIONS}
          mobile={{
            productActions: <FeishuSettingsMobileAction />,
            menuOpen,
            onToggleMenu: () => setMenuOpen((v) => !v),
            menu: mobileMenu,
            subtitle: activeTitle,
          }}
          overlay={
            <SessionExpiredDialog
              open={sessionExpired}
              loginHref={LOGIN_HREF}
            />
          }
        >
          <ContentRefreshTransition transitionKey={view}>
            {view === 'contract-entry' ? (
              <ContractEntryPage
                apiBasePath={TRADA_API_BASE_PATHS.pacta}
                sessionExpiredEventName={SESSION_EXPIRED_EVENT}
                onNotify={(message, tone) => toast(message, tone === 'error' ? 'error' : tone === 'info' ? 'info' : 'success')}
                onContractSaved={() => void loadBootstrap()}
                onOpenExistingContract={(contractId) => {
                  setEditingContractId(contractId)
                  setView('contracts')
                }}
              />
            ) : null}

            {view === 'contracts' ? (
              <ContractsOrdersPage
                catalog={bootstrap.catalog}
                preferences={bootstrap.preferences}
                kindFilter={kindFilter}
                onKindFilterChange={setKindFilter}
                onOpenDispatchBatch={openDispatchBatch}
                onOpenContractEntry={() => navigate('contract-entry')}
                externalEditContractId={editingContractId}
                onClearExternalEditContractId={() => setEditingContractId(null)}
                onDataChanged={() => void loadBootstrap()}
              />
            ) : null}

            {view === 'dispatch' ? (
              <DispatchTransportPage
                catalog={bootstrap.catalog}
                preferences={bootstrap.preferences}
                initialBatchId={pendingDispatchBatchId}
                onClearInitialBatchId={() => setPendingDispatchBatchId(null)}
                onDataChanged={() => void loadBootstrap()}
              />
            ) : null}

            {view === 'pending' ? (
              <PendingAttributionPage onDataChanged={() => void loadBootstrap()} />
            ) : null}

            {view === 'preferences' ? (
              <PreferencesPage
                catalog={bootstrap.catalog}
                preferences={bootstrap.preferences}
                signatures={bootstrap.personalSignatures}
                onUpdated={() => void loadBootstrap()}
              />
            ) : null}

            {view === 'settings' && isAdmin ? (
              <PactaSettingsPage
                catalog={bootstrap.catalog}
                onDataChanged={() => void loadBootstrap()}
              />
            ) : null}
          </ContentRefreshTransition>
        </AppShell>
      </FeishuSettingsProvider>
    </AccountThemeProvider>
  )
}
