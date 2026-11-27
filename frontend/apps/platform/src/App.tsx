import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { displayRemark } from '@trada/ui/displayRemark'
import { useEffect, useRef, useState } from 'react'
import {
  Home,
  Link2,
  LogOut,
  Network,
  Search,
  Users,
} from 'lucide-react'
import { getTradaApp, type RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { readAllowedSearchParam } from '@trada/shared/navigationState'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Page, Panel } from '@trada/ui/surfaces'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { AppShell, SidebarUserMenu, SidebarUserMenuAction, MobileMenuLogoutAction, usePreviewChrome } from '@trada/ui/shell'
import { ErrorState, FullscreenState, LoadingState, StatusBadge } from '@trada/ui/states'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'

import { requestErrorMessage, getCurrentAccount, logout, SESSION_EXPIRED_EVENT, type CurrentAccount } from './api'
import { TrustedDevicesPanel } from './components/TrustedDevicesPanel'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { IdManager, PASSAUTH_DETAIL_NAVIGATION_EVENT } from './routes/IdManager'
import { pushPassAuthViewHistory } from './routes/passAuthHistory'
import { Login } from './routes/Login'
import { OrgRoleManager } from './routes/OrgRoleManager'
import { PermissionDebug } from './routes/PermissionDebug'
import { FeishuIntegration } from './routes/FeishuIntegration'
import { TradaOverviewPage } from './routes/TradaOverviewPage'
import { isGuideAppKey } from './routes/tradaGuideCatalog'
import { isPassAuthNextPath, isTradaRootNextPath, loginDestinationIsAvailable, loginDestinationLaunchUrl, safeNextPath } from './routes/loginNextPath'

type PassAuthView = 'account' | 'permissions' | 'org' | 'permission-debug' | 'feishu' | 'overview'
const PASSAUTH_VIEWS: PassAuthView[] = ['account', 'permissions', 'org', 'permission-debug', 'feishu', 'overview']

function initialPassAuthView(): PassAuthView {
  return readAllowedSearchParam('view', PASSAUTH_VIEWS) ?? 'account'
}

function initialOverviewApp(): RuntimeEnabledAppKey | null {
  const value = new URLSearchParams(window.location.search).get('app')
  return isGuideAppKey(value) ? value : null
}

function writePassAuthViewToUrl(view: PassAuthView) {
  const url = new URL(window.location.href)
  url.searchParams.set('view', view)
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
}

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = MODULE_KEYS.map((key) => {
  const app = getTradaApp(key)
  return { key, label: app.label, href: app.publicBasePath }
})

const PLATFORM_BRAND = appBrandFor('passauth')
const PLATFORM_SWITCH_OPTIONS = appSwitchOptionsFor('passauth')

function accountStatusLabel(status: CurrentAccount['status']) {
  return status === 'active' ? '启用' : '停用'
}

function accountRoleLabel(account: CurrentAccount) {
  return account.isPlatformAdmin ? '平台管理员' : '普通账号'
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

function moduleGrantEnabled(account: CurrentAccount, moduleKey: ModuleKey) {
  if (account.isPlatformAdmin) return account.status === 'active'
  return account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
}

function ModuleAccessCard({ account }: { account: CurrentAccount }) {
  return (
    <Panel title="平台开通状态" titleHint="显示共享 App 开通开关。实际能否进入还取决于账号状态、密码修改要求和模块资料状态。">
      <div className="account-module-grid">
        {MODULES.map((module) => {
          const enabled = moduleGrantEnabled(account, module.key)

          return (
            <div className="account-module-row" key={module.key}>
              <span>{module.label}</span>
              <Checkbox ariaLabel={enabled ? `${module.label} 已开通` : `${module.label} 未开通`} checked={enabled} readOnly size="compact" />
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

interface MyAccountDashboardProps {
  account: CurrentAccount
  onOpenPermissions: () => void
  onPasswordChanged: () => void
}

function MyAccountDashboard({
  account,
  onOpenPermissions,
  onPasswordChanged,
}: MyAccountDashboardProps) {
  return (
    <Page
      className="account-dashboard"
      title="我的账号"
      action={account.isPlatformAdmin ? (
        <Button icon={<Users aria-hidden="true" size={16} />} variant="primary" onClick={onOpenPermissions}>
          <span>管理所有账号</span>
        </Button>
      ) : null}
    >
      <div className="account-summary-grid">
        <Panel title="账号状态">
          <dl className="field-list compact-field-list">
            <div>
              <dt>显示名</dt>
              <dd>{accountDisplayName(account)}</dd>
            </div>
            <div>
              <dt>用户名</dt>
              <dd>{account.username}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>
                <StatusBadge tone={account.status === 'active' ? 'ok' : 'neutral'} indicator="dot">{accountStatusLabel(account.status)}</StatusBadge>
              </dd>
            </div>
            <div>
              <dt>身份</dt>
              <dd>{accountRoleLabel(account)}</dd>
            </div>
            {account.platformRoleLabel?.trim() ? (
              <div><dt>显示备注</dt><dd>{account.platformRoleLabel.trim()}</dd></div>
            ) : null}
          </dl>
        </Panel>

        <ModuleAccessCard account={account} />

        <ChangeOwnPasswordPanel username={account.username} onPasswordChanged={onPasswordChanged} />
        {!account.readonlyPreview ? <TrustedDevicesPanel key={account.id} onCurrentDeviceRemoved={onPasswordChanged} /> : null}
      </div>
    </Page>
  )
}

function RequiredPasswordChange({
  account,
  onPasswordChanged,
}: {
  account: CurrentAccount
  onPasswordChanged: () => void
}) {
  return (
    <main className="login-shell">
      <div className="login-panel">
        <p className="eyebrow">PASSAUTH</p>
        <h1>请先修改临时密码</h1>
        <p className="summary-copy">修改完成并重新登录后，将继续打开所选软件。</p>
        <ChangeOwnPasswordPanel
          description="为保护账号安全，一次性重置密码不能用于访问任何 Trada 软件。"
          title="修改密码"
          username={account.username}
          onPasswordChanged={onPasswordChanged}
        />
      </div>
    </main>
  )
}

interface PassAuthWorkspaceProps {
  account: CurrentAccount
  loggingOut: boolean
  logoutError: string
  onAccountChange: (account: CurrentAccount) => void
  onLogout: () => void
  onPasswordChanged: () => void
  sessionExpired: boolean
}

function PassAuthWorkspace({
  account,
  loggingOut,
  logoutError,
  onAccountChange,
  onLogout,
  onPasswordChanged,
  sessionExpired,
}: PassAuthWorkspaceProps) {
  const [view, setView] = useState<PassAuthView>(initialPassAuthView)
  const [overviewApp, setOverviewApp] = useState<RuntimeEnabledAppKey | null>(initialOverviewApp)
  const detailLeaveGuardRef = useRef<(() => Promise<boolean>) | null>(null)
  const feishuLeaveGuardRef = useRef<(() => Promise<boolean>) | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const activeViewLabel = view === 'permissions' ? '用户与权限' : view === 'org' ? '角色与组织' : view === 'permission-debug' ? '权限检查' : view === 'feishu' ? '飞书集成' : view === 'overview' ? '应用总览' : '我的账号'

  useEffect(() => {
    if (!account.isPlatformAdmin && view !== 'account' && view !== 'feishu' && view !== 'overview') {
      setView('account')
      return
    }
    writePassAuthViewToUrl(view)
  }, [account.isPlatformAdmin, view])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [view])

  useEffect(() => {
    const syncView = () => {
      const requested = readAllowedSearchParam('view', PASSAUTH_VIEWS) ?? 'account'
      setView(account.isPlatformAdmin || requested === 'feishu' || requested === 'overview' ? requested : 'account')
      setOverviewApp(initialOverviewApp())
    }
    const onHistory = () => {
      if (view === 'feishu' && new URLSearchParams(window.location.search).get('view') === 'feishu') return
      if (view === 'feishu' && feishuLeaveGuardRef.current) {
        void feishuLeaveGuardRef.current().then(allowed => { if (allowed) syncView() })
      } else if (view !== 'permissions') syncView()
    }
    window.addEventListener('popstate', onHistory)
    window.addEventListener(PASSAUTH_DETAIL_NAVIGATION_EVENT, syncView)
    return () => {
      window.removeEventListener('popstate', onHistory)
      window.removeEventListener(PASSAUTH_DETAIL_NAVIGATION_EVENT, syncView)
    }
  }, [account.isPlatformAdmin, view])

  async function changeView(nextView: PassAuthView) {
    if (nextView === view) return
    if (view === 'feishu' && feishuLeaveGuardRef.current && !await feishuLeaveGuardRef.current()) return
    if (view === 'permissions' && detailLeaveGuardRef.current && !await detailLeaveGuardRef.current()) return
    const url = new URL(window.location.href)
    url.searchParams.set('view', nextView)
    if (nextView !== 'permissions') {
      url.searchParams.delete('account')
      url.searchParams.delete('section')
    }
    if (nextView !== 'overview') {
      url.searchParams.delete('app')
    }
    pushPassAuthViewHistory(url)
    setView(nextView)
  }

  function selectOverviewApp(nextApp: RuntimeEnabledAppKey | null) {
    const url = new URL(window.location.href)
    url.searchParams.set('view', 'overview')
    if (nextApp) url.searchParams.set('app', nextApp)
    else url.searchParams.delete('app')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    setOverviewApp(nextApp)
  }

  async function requestLogout() {
    if (view === 'feishu' && feishuLeaveGuardRef.current && !await feishuLeaveGuardRef.current()) return
    onLogout()
  }

  async function openPersonalFeishu() {
    if (view === 'permissions' && detailLeaveGuardRef.current && !await detailLeaveGuardRef.current()) return
    const url = new URL(window.location.href)
    url.searchParams.set('view', 'feishu')
    url.searchParams.set('integration', 'personal')
    for (const key of ['account', 'section', 'connection', 'integrationPage']) url.searchParams.delete(key)
    if (url.href !== window.location.href) pushPassAuthViewHistory(url)
    setView('feishu')
    setMobileMenuOpen(false)
    // The current integration workspace owns the editor leave guard and URL rollback.
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  return (
    <AccountThemeProvider authUserId={account.id} toastEventName={PASSAUTH_TOAST_EVENT}><FeishuSettingsProvider key={account.id} disabled={sessionExpired} onOpenPage={() => { void openPersonalFeishu() }}><SummaryPreferencesProvider appId="passauth" userId={account.id}>
      {view === 'overview' ? (
        <>
          <TradaOverviewPage
            account={account}
            selectedApp={overviewApp}
            loggingOut={loggingOut}
            onSelectApp={selectOverviewApp}
            onOpenAccountCenter={() => void changeView('account')}
            onLogout={() => void requestLogout()}
          />
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button disabled={loggingOut} onClick={onLogout}>重试退出</Button>}
            />
          ) : null}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/passauth/?view=overview')}`}
          />
        </>
      ) : (
        <AppShell
      appSwitchOptions={PLATFORM_SWITCH_OPTIONS}
      brand={PLATFORM_BRAND}
      brandHiddenWhenCollapsed
      collapseLabel="折叠菜单"
      collapsed={sidebarCollapsed}
      expandLabel="展开菜单"
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{
          displayName: accountDisplayName(account),
          username: account.username,
          role: account.isPlatformAdmin ? '管理员' : '普通用户',
          note: displayRemark(account.platformRoleLabel, [accountRoleLabel(account), ...(account.isPlatformAdmin ? ['admin', 'platform_admin', '管理员'] : ['standard', '普通用户'])]),
        }}>
          <SidebarUserMenuAction disabled={loggingOut} icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" onClick={() => void requestLogout()} />
        </SidebarUserMenu>
      }
      mobile={{
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((value) => !value),
        subtitle: activeViewLabel,
        productActions: <FeishuSettingsMobileAction />,
        menu: (
          <>
            <button
              className={view === 'account' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
              onClick={() => changeView('account')}
              type="button"
            >
              <Home aria-hidden="true" size={16} />
              <span>我的账号</span>
            </button>
            {account.isPlatformAdmin ? (
              <>
                <button
                  className={view === 'permissions' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                  onClick={() => changeView('permissions')}
                  type="button"
                >
                  <Users aria-hidden="true" size={16} />
                  <span>用户与权限</span>
                </button>
                <button
                  className={view === 'org' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                  onClick={() => changeView('org')}
                  type="button"
                >
                  <Network aria-hidden="true" size={16} />
                  <span>角色与组织</span>
                </button>
                <button
                  className={
                    view === 'permission-debug' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'
                  }
                  onClick={() => changeView('permission-debug')}
                  type="button"
                >
                  <Search aria-hidden="true" size={16} />
                  <span>权限检查</span>
                </button>
              </>
            ) : null}
            <button className={view === 'feishu' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'} onClick={() => changeView('feishu')} type="button"><Link2 aria-hidden="true" size={16} /><span>飞书集成</span></button>
            <MobileMenuLogoutAction disabled={loggingOut} label="退出" onLogout={() => void requestLogout()} />
          </>
        ),
      }}
      nav={
        <nav aria-label="PassAuth 导航" className="nav-list passauth-sidebar-nav">
          <button
            className={`nav-item passauth-nav-item ${view === 'account' ? 'nav-item--active' : ''}`}
            type="button"
            onClick={() => changeView('account')}
          >
            <Home aria-hidden="true" size={16} />
            <span className="passauth-nav-label">我的账号</span>
          </button>
          {account.isPlatformAdmin ? (
            <>
              <button
                className={`nav-item passauth-nav-item ${view === 'permissions' ? 'nav-item--active' : ''}`}
                type="button"
                onClick={() => changeView('permissions')}
              >
                <Users aria-hidden="true" size={16} />
                <span className="passauth-nav-label">用户与权限</span>
              </button>
              <button
                className={`nav-item passauth-nav-item ${view === 'org' ? 'nav-item--active' : ''}`}
                type="button"
                onClick={() => changeView('org')}
              >
                <Network aria-hidden="true" size={16} />
                <span className="passauth-nav-label">角色与组织</span>
              </button>
              <button
                className={`nav-item passauth-nav-item ${view === 'permission-debug' ? 'nav-item--active' : ''}`}
                type="button"
                onClick={() => changeView('permission-debug')}
              >
                <Search aria-hidden="true" size={16} />
                <span className="passauth-nav-label">权限检查</span>
              </button>
            </>
          ) : null}
          <button className={`nav-item passauth-nav-item ${view === 'feishu' ? 'nav-item--active' : ''}`} type="button" onClick={() => changeView('feishu')}><Link2 aria-hidden="true" size={16} /><span className="passauth-nav-label">飞书集成</span></button>
        </nav>
      }
      onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button disabled={loggingOut} onClick={onLogout}>重试退出</Button>}
            />
          ) : null}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`}
          />
        </>
      }
      sidebarLabel="PassAuth 侧边栏"
      version={getAppReleaseVersion('passauth')}
    >
      <ContentRefreshTransition preserveScroll={false} transitionKey={view}>
        {view === 'permissions' && account.isPlatformAdmin ? (
          <IdManager currentAccount={account} onCurrentAccountChange={onAccountChange} onRegisterLeaveGuard={(guard) => { detailLeaveGuardRef.current = guard }} />
        ) : view === 'org' && account.isPlatformAdmin ? (
          <OrgRoleManager
            onOpenAccountPermissions={(accountId) => {
              const url = new URL(window.location.href)
              url.searchParams.set('view', 'permissions')
              url.searchParams.set('account', accountId)
              url.searchParams.set('section', 'business')
              pushPassAuthViewHistory(url)
              setView('permissions')
            }}
          />
        ) : view === 'permission-debug' && account.isPlatformAdmin ? (
          <PermissionDebug currentAccount={account} />
        ) : view === 'feishu' ? (
          <FeishuIntegration account={account} onRegisterLeaveGuard={(guard) => { feishuLeaveGuardRef.current = guard }} />
        ) : (
          <MyAccountDashboard
            account={account}
            onOpenPermissions={() => void changeView('permissions')}
            onPasswordChanged={onPasswordChanged}
          />
        )}
      </ContentRefreshTransition>
    </AppShell>
      )}
    </SummaryPreferencesProvider></FeishuSettingsProvider></AccountThemeProvider>
  )
}

export function App() {
  const previewChrome = usePreviewChrome()
  const [account, setAccount] = useState<CurrentAccount | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRedirecting, setIsRedirecting] = useState(false)
  const [error, setError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const logoutInFlightRef = useRef(false)
  const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
  const [isLoginFlow, setIsLoginFlow] = useState(() => window.location.pathname === TRADA_LOGIN_PATH)
  const sessionExpired = useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled: Boolean(account) && !loggingOut,
    keepAlive: async () => {
      const response = await getCurrentAccount()

      if (!response.account) {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      }
    },
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })

  useEffect(() => {
    async function loadSession() {
      setIsLoading(true)
      setError('')

      try {
        const response = await getCurrentAccount()

        if (
          response.account &&
          !response.account.mustChangePassword &&
          !isLoginFlow &&
          nextPath &&
          !isTradaRootNextPath(nextPath) &&
          !isPassAuthNextPath(nextPath) &&
          loginDestinationIsAvailable(response.account, nextPath)
        ) {
          setIsRedirecting(true)
          window.location.assign(loginDestinationLaunchUrl(nextPath))
          return
        }

        setAccount(response.account)
      } catch (requestError) {
        setError(requestErrorMessage(requestError, '无法加载 PassAuth 会话'))
      } finally {
        setIsLoading(false)
      }
    }

    void loadSession()
  }, [isLoginFlow, nextPath])

  async function handleLogout() {
    if (logoutInFlightRef.current) return
    logoutInFlightRef.current = true
    setLoggingOut(true)
    setLogoutError('')
    try {
      await logout()
      notifySessionRevoked()
      setAccount(null)
    } catch (requestError) {
      const detail = requestErrorMessage(requestError, '')
      setLogoutError(detail ? `退出失败：${detail}。请重试。` : '退出失败，请重试。')
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }

  if (isLoading) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在加载 PassAuth..." />
      </FullscreenState>
    )
  }

  if (isRedirecting) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在打开登录目标..." />
      </FullscreenState>
    )
  }

  if (error) {
    return (
      <FullscreenState>
        <ErrorState title="PassAuth 暂不可用" message={error} />
      </FullscreenState>
    )
  }

  if (!account) {
    return (
      <>
        <Login
          onAuthenticated={(nextAccount) => {
            setAccount(nextAccount)
            setIsLoginFlow(false)
            if (!nextAccount.mustChangePassword) void previewChrome?.refreshIdentity?.()
          }}
          onCredentialsVerified={(nextAccount) => {
            setAccount(nextAccount)
            setIsLoginFlow(true)
          }}
          onSessionCleared={() => setAccount(null)}
          onSessionUpdated={setAccount}
        />
        <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} />
      </>
    )
  }

  if (account.mustChangePassword) {
    return <RequiredPasswordChange account={account} onPasswordChanged={() => { notifySessionRevoked(); setAccount(null) }} />
  }

  if (isLoginFlow) {
    return (
      <>
        <Login
          initialAccount={account}
          onAuthenticated={(nextAccount) => {
            setAccount(nextAccount)
            setIsLoginFlow(false)
            if (!nextAccount.mustChangePassword) void previewChrome?.refreshIdentity?.()
          }}
          onCredentialsVerified={(nextAccount) => {
            setAccount(nextAccount)
            setIsLoginFlow(true)
          }}
          onSessionCleared={() => setAccount(null)}
          onSessionUpdated={setAccount}
        />
        <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} />
      </>
    )
  }

  return (
    <PassAuthWorkspace
      account={account}
      loggingOut={loggingOut}
      logoutError={logoutError}
      onAccountChange={setAccount}
      onLogout={() => void handleLogout()}
      onPasswordChanged={() => { notifySessionRevoked(); setAccount(null) }}
      sessionExpired={sessionExpired}
    />
  )
}
