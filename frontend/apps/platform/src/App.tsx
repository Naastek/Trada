import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { displayRemark } from '@trada/ui/displayRemark'
import { useEffect, useRef, useState } from 'react'
import {
  Home,
  LogOut,
  Menu,
  Search,
  Users,
  X,
} from 'lucide-react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button, IconButton } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Page, Panel } from '@trada/ui/surfaces'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { SidebarUserMenu, SidebarUserMenuAction, AppSwitchMenu, MobileMenuLogoutAction, SidebarCollapseButton, SidebarReleaseVersion, useMobileNavigationDisclosure, usePreviewChrome } from '@trada/ui/shell'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'

import { getCurrentAccount, logout, SESSION_EXPIRED_EVENT, type CurrentAccount } from './api'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'
import { PermissionDebug } from './routes/PermissionDebug'
import { isPassAuthNextPath, isTradaRootNextPath, loginDestinationIsAvailable, loginDestinationLaunchUrl, safeNextPath } from './routes/loginNextPath'

type PassAuthView = 'account' | 'permissions' | 'permission-debug'
const PASSAUTH_VIEWS: PassAuthView[] = ['account', 'permissions', 'permission-debug']

function initialPassAuthView(): PassAuthView {
  return readAllowedSearchParam('view', PASSAUTH_VIEWS) ?? 'account'
}

function writePassAuthViewToUrl(view: PassAuthView) {
  replaceSearchParams({ view })
}

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = MODULE_KEYS.map((key) => {
  const app = getTradaApp(key)
  return { key, label: app.label, href: app.publicBasePath }
})

const PLATFORM_SWITCH_OPTIONS = appSwitchOptionsFor('passauth')
const PASSAUTH_RELEASE_VERSION = getAppReleaseVersion('passauth')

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

interface PassAuthSidebarProps {
  account: CurrentAccount
  collapsed: boolean
  loggingOut: boolean
  view: PassAuthView
  onLogout: () => void
  onToggle: () => void
  onViewChange: (view: PassAuthView) => void
}

function PassAuthSidebar({ account, collapsed, loggingOut, view, onLogout, onToggle, onViewChange }: PassAuthSidebarProps) {
  return (
    <aside className="passauth-sidebar" aria-label="PassAuth 侧边栏">
      <div className="passauth-sidebar-top">
        <div aria-hidden={collapsed ? 'true' : undefined} className="passauth-sidebar-brand">
          <strong>PassAuth</strong>
          <span>账号权限中心</span>
        </div>
        <SidebarCollapseButton
          collapsed={collapsed}
          collapseLabel="折叠菜单"
          expandLabel="展开菜单"
          onToggle={onToggle}
        />
      </div>

      <nav className="passauth-sidebar-nav" aria-label="PassAuth 导航">
        <button
          className={`nav-item passauth-nav-item ${view === 'account' ? 'nav-item--active' : ''}`}
          type="button"
          onClick={() => onViewChange('account')}
        >
          <Home aria-hidden="true" size={16} />
          <span className="passauth-nav-label">我的账号</span>
        </button>
        {account.isPlatformAdmin ? (
          <>
            <button
              className={`nav-item passauth-nav-item ${view === 'permissions' ? 'nav-item--active' : ''}`}
              type="button"
              onClick={() => onViewChange('permissions')}
            >
              <Users aria-hidden="true" size={16} />
              <span className="passauth-nav-label">用户与权限</span>
            </button>
            <button
              className={`nav-item passauth-nav-item ${view === 'permission-debug' ? 'nav-item--active' : ''}`}
              type="button"
              onClick={() => onViewChange('permission-debug')}
            >
              <Search aria-hidden="true" size={16} />
              <span className="passauth-nav-label">权限调试</span>
            </button>
          </>
        ) : null}
      </nav>

      {collapsed ? null : (
        <div className="sidebar-switch-cluster">
          <SidebarReleaseVersion version={PASSAUTH_RELEASE_VERSION} appKey="passauth" />
          <AppSwitchMenu options={PLATFORM_SWITCH_OPTIONS} />
        </div>
      )}

      <div className="passauth-sidebar-end">
        <div className="passauth-sidebar-footer">
          <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} identity={<>
            <strong>{accountDisplayName(account)}</strong>
            <span>
              {account.username} · {accountRoleLabel(account)}
            </span>
            {(() => {
              const remark = displayRemark(account.platformRoleLabel, [accountRoleLabel(account), ...(account.isPlatformAdmin ? ['admin', 'platform_admin', '管理员'] : ['standard', '普通用户'])])
              return remark ? <small>备注：{remark}</small> : null
            })()}
          </>}>
          <SidebarUserMenuAction disabled={loggingOut} icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" onClick={onLogout} />
          </SidebarUserMenu>
        </div>
      </div>
    </aside>
  )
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
              <span
                aria-label={enabled ? `${module.label} 已开通` : `${module.label} 未开通`}
                className={`module-check ${enabled ? 'module-check-on' : 'module-check-off'}`}
              >
                {enabled ? '✓' : ' '}
              </span>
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
                <span className={`status-pill status-${account.status}`}>{accountStatusLabel(account.status)}</span>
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const previewChrome = usePreviewChrome()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { headerRef: mobileHeaderRef, menuRef: mobileMenuRef } = useMobileNavigationDisclosure({
    open: mobileMenuOpen,
    onClose: () => setMobileMenuOpen(false),
  })
  const activeViewLabel = view === 'permissions' ? '用户与权限' : view === 'permission-debug' ? '权限调试' : '我的账号'

  useEffect(() => {
    if (!account.isPlatformAdmin && view !== 'account') {
      setView('account')
      return
    }
    writePassAuthViewToUrl(view)
  }, [account.isPlatformAdmin, view])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [view])

  function changeView(nextView: PassAuthView) {
    setView(nextView)
  }

  return (
    <FeishuSettingsProvider key={account.id} disabled={sessionExpired}><SummaryPreferencesProvider appId="passauth" userId={account.id}>
    <div className={sidebarCollapsed ? 'passauth-layout passauth-layout--sidebar-collapsed trada-root-ready' : 'passauth-layout trada-root-ready'}>
      <header className="mobile-header passauth-mobile-header" ref={mobileHeaderRef}>
        <div className="mobile-header__brand">
          <strong>PassAuth</strong>
          <span>{activeViewLabel}</span>
        </div>
        <IconButton
          aria-expanded={mobileMenuOpen}
          className="mobile-menu-toggle"
          icon={mobileMenuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
          label={mobileMenuOpen ? '关闭导航菜单' : '打开导航菜单'}
          light={false}
          onClick={() => setMobileMenuOpen((value) => !value)}
        />
        {mobileMenuOpen ? (
          <nav aria-label="手机导航" className="mobile-menu" ref={mobileMenuRef}>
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
                  className={
                    view === 'permission-debug' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'
                  }
                  onClick={() => changeView('permission-debug')}
                  type="button"
                >
                  <Search aria-hidden="true" size={16} />
                  <span>权限调试</span>
                </button>
              </>
            ) : null}
            {PLATFORM_SWITCH_OPTIONS.map((option) => (
              <a
                aria-current={option.current ? 'page' : undefined}
                className="mobile-menu__item"
                href={option.href}
                key={option.label}
                onClick={option.current ? (event) => event.preventDefault() : undefined}
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            <MobileMenuLogoutAction disabled={loggingOut} label="退出" onLogout={onLogout} />
            <FeishuSettingsMobileAction />
            {previewChrome?.action}
          </nav>
        ) : null}
      </header>
      <PassAuthSidebar
        account={account}
        collapsed={sidebarCollapsed}
        loggingOut={loggingOut}
        view={view}
        onLogout={onLogout}
        onToggle={() => setSidebarCollapsed((current) => !current)}
        onViewChange={changeView}
      />
      <main className="passauth-main">
        <ContentRefreshTransition preserveScroll={false} transitionKey={view}>
          {view === 'permissions' && account.isPlatformAdmin ? (
            <IdManager currentAccount={account} onCurrentAccountChange={onAccountChange} />
          ) : view === 'permission-debug' && account.isPlatformAdmin ? (
            <PermissionDebug currentAccount={account} />
          ) : (
            <MyAccountDashboard
              account={account}
              onOpenPermissions={() => setView('permissions')}
              onPasswordChanged={onPasswordChanged}
            />
          )}
        </ContentRefreshTransition>
      </main>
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
    </div>
    </SummaryPreferencesProvider></FeishuSettingsProvider>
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
        setError(requestError instanceof Error ? requestError.message : '无法加载 PassAuth 会话')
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
      const detail = requestError instanceof Error ? requestError.message : ''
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
    return <RequiredPasswordChange account={account} onPasswordChanged={() => setAccount(null)} />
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
      onPasswordChanged={() => setAccount(null)}
      sessionExpired={sessionExpired}
    />
  )
}
