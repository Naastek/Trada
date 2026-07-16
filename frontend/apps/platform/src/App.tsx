import { useEffect, useState } from 'react'
import {
  Home,
  LogOut,
  Menu,
  Search,
  Users,
  X,
} from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button, IconButton } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Page, Panel } from '@trada/ui/surfaces'
import { AppSwitchMenu, SidebarCollapseButton, ThemeChoiceGroup, useMobileNavigationDisclosure } from '@trada/ui/shell'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { useIdleSessionGuard } from '@trada/ui/sessionGuard'
import {
  DEFAULT_THEME_MODE,
  isTradaThemeMode,
  type ThemeMode,
} from '@trada/ui/theme'

import { getCurrentAccount, logout, SESSION_EXPIRED_EVENT, type CurrentAccount } from './api'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { ToastContainer } from './components/Toast'
import { PASSAUTH_TOAST_EVENT, type ToastEventDetail } from './components/toastEvents'
import { useToast } from './hooks/useToast'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'
import { PermissionDebug } from './routes/PermissionDebug'
import { isTradaRootNextPath, loginDestinationLaunchUrl, safeNextPath } from './routes/loginNextPath'
import { FAPIAO_SHARED_TOOL, getFapiaoAccessState } from './sharedToolAccess'

type PassAuthView = 'account' | 'permissions' | 'permission-debug'

const PASSAUTH_THEME_STORAGE_PREFIX = 'passauth-theme'

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = [
  { key: 'formdesk', label: 'FormDesk', href: TRADA_DEPLOY_BASE_PATHS.formdesk },
  { key: 'stoka', label: 'Stoka', href: TRADA_DEPLOY_BASE_PATHS.stoka },
  { key: 'seal', label: 'Seal', href: TRADA_DEPLOY_BASE_PATHS.seal },
]

const PLATFORM_SWITCH_OPTIONS = appSwitchOptionsFor('passauth')

function accountStatusLabel(status: CurrentAccount['status']) {
  return status === 'active' ? '启用' : '停用'
}

function accountRoleLabel(account: CurrentAccount) {
  return account.platformRoleLabel?.trim() || (account.isPlatformAdmin ? '平台管理员' : '普通用户')
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

function moduleGrantEnabled(account: CurrentAccount, moduleKey: ModuleKey) {
  return account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
}

function isThemeMode(value: string | null): value is ThemeMode {
  return isTradaThemeMode(value)
}

function getThemeStorageKey(account: CurrentAccount) {
  return `${PASSAUTH_THEME_STORAGE_PREFIX}:${account.id}`
}

function readStoredThemeMode(account: CurrentAccount): ThemeMode {
  try {
    const storedTheme = window.localStorage.getItem(getThemeStorageKey(account))
    return isThemeMode(storedTheme) ? storedTheme : DEFAULT_THEME_MODE
  } catch {
    return DEFAULT_THEME_MODE
  }
}

function writeStoredThemeMode(account: CurrentAccount, themeMode: ThemeMode) {
  try {
    window.localStorage.setItem(getThemeStorageKey(account), themeMode)
  } catch {
    // Theme persistence is best-effort; the visible theme still updates for this session.
  }
}

interface PassAuthSidebarProps {
  account: CurrentAccount
  collapsed: boolean
  view: PassAuthView
  onLogout: () => void
  onToggle: () => void
  onViewChange: (view: PassAuthView) => void
}

function PassAuthSidebar({ account, collapsed, view, onLogout, onToggle, onViewChange }: PassAuthSidebarProps) {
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
              <span className="passauth-nav-label">权限管理</span>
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

      <AppSwitchMenu options={PLATFORM_SWITCH_OPTIONS} collapsed={collapsed} />

      <div className="passauth-sidebar-footer">
        <div>
          <strong>{accountDisplayName(account)}</strong>
          <span>
            {account.username} · {accountRoleLabel(account)}
          </span>
        </div>
        <IconButton icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" light={false} onClick={onLogout} />
      </div>
    </aside>
  )
}

function ModuleAccessCard({ account }: { account: CurrentAccount }) {
  const fapiaoAccess = getFapiaoAccessState(account)

  return (
    <Panel title="平台开通状态">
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
        <div className="account-module-row">
          <span>{FAPIAO_SHARED_TOOL.label}</span>
          <span
            aria-label={fapiaoAccess.accessibleLabel}
            className={`module-check ${fapiaoAccess.available ? 'module-check-on' : 'module-check-off'}`}
            title={FAPIAO_SHARED_TOOL.accessDescription}
          >
            {fapiaoAccess.available ? '✓' : ''}
          </span>
        </div>
      </div>
    </Panel>
  )
}

interface ThemePanelProps {
  themeMode: ThemeMode
  onThemeModeChange: (themeMode: ThemeMode) => void
}

function ThemePanel({ themeMode, onThemeModeChange }: ThemePanelProps) {
  return (
    <Panel title="主题" hint="主题会按当前账号保存。">
      <ThemeChoiceGroup theme={themeMode} onThemeChange={onThemeModeChange} />
    </Panel>
  )
}

interface MyAccountDashboardProps {
  account: CurrentAccount
  themeMode: ThemeMode
  onOpenPermissions: () => void
  onPasswordChanged: () => void
  onThemeModeChange: (themeMode: ThemeMode) => void
}

function MyAccountDashboard({
  account,
  themeMode,
  onOpenPermissions,
  onPasswordChanged,
  onThemeModeChange,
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
          </dl>
        </Panel>

        <ModuleAccessCard account={account} />

        <ChangeOwnPasswordPanel username={account.username} onPasswordChanged={onPasswordChanged} />
        <ThemePanel themeMode={themeMode} onThemeModeChange={onThemeModeChange} />
      </div>
    </Page>
  )
}

interface ForcedPasswordChangeGateProps {
  account: CurrentAccount
  logoutError: string
  onLogout: () => void
  onPasswordChanged: () => void
  sessionExpired: boolean
}

function ForcedPasswordChangeGate({
  account,
  logoutError,
  onLogout,
  onPasswordChanged,
  sessionExpired,
}: ForcedPasswordChangeGateProps) {
  return (
    <>
      <main className="admin-shell forced-password-shell">
        <Page className="forced-password-page" title="请先修改临时密码" eyebrow="PassAuth" showTitle>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button onClick={onLogout}>重试退出</Button>}
            />
          ) : null}
          <Panel title="当前账号">
            <dl className="field-list compact-field-list">
              <div>
                <dt>显示名</dt>
                <dd>{accountDisplayName(account)}</dd>
              </div>
              <div>
                <dt>用户名</dt>
                <dd>{account.username}</dd>
              </div>
            </dl>
            <Button icon={<LogOut aria-hidden="true" size={16} />} onClick={onLogout}>
              <span>退出登录</span>
            </Button>
          </Panel>
          <ChangeOwnPasswordPanel
            title="修改临时密码"
            description="当前密码请填写管理员提供的临时密码。修改成功后需要重新登录。"
            username={account.username}
            onPasswordChanged={onPasswordChanged}
          />
        </Page>
      </main>
      <SessionExpiredDialog
        open={sessionExpired}
        loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`}
      />
    </>
  )
}

interface PassAuthWorkspaceProps {
  account: CurrentAccount
  logoutError: string
  onAccountChange: (account: CurrentAccount) => void
  onLogout: () => void
  onPasswordChanged: () => void
  sessionExpired: boolean
}

function PassAuthWorkspace({
  account,
  logoutError,
  onAccountChange,
  onLogout,
  onPasswordChanged,
  sessionExpired,
}: PassAuthWorkspaceProps) {
  const [view, setView] = useState<PassAuthView>('account')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readStoredThemeMode(account))
  const { toasts, pushToast } = useToast()
  const { headerRef: mobileHeaderRef, menuRef: mobileMenuRef } = useMobileNavigationDisclosure({
    open: mobileMenuOpen,
    onClose: () => setMobileMenuOpen(false),
  })
  const activeViewLabel = view === 'permissions' ? '权限管理' : view === 'permission-debug' ? '权限调试' : '我的账号'

  useEffect(() => {
    if (!account.isPlatformAdmin && view !== 'account') {
      setView('account')
    }
  }, [account.isPlatformAdmin, view])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [view])

  useEffect(() => {
    setThemeMode(readStoredThemeMode(account))
  }, [account])

  useEffect(() => {
    document.documentElement.dataset.theme = themeMode
    writeStoredThemeMode(account, themeMode)
  }, [account, themeMode])

  useEffect(() => {
    function handleToast(event: Event) {
      const detail = (event as CustomEvent<ToastEventDetail>).detail
      if (!detail?.message) return
      pushToast(detail.message, detail.tone)
    }

    window.addEventListener(PASSAUTH_TOAST_EVENT, handleToast)
    return () => window.removeEventListener(PASSAUTH_TOAST_EVENT, handleToast)
  }, [pushToast])

  function changeView(nextView: PassAuthView) {
    setView(nextView)
  }

  return (
    <div className={sidebarCollapsed ? 'passauth-layout passauth-layout--sidebar-collapsed' : 'passauth-layout'}>
      <header className="mobile-header passauth-mobile-header" ref={mobileHeaderRef}>
        <div className="mobile-header__brand">
          <strong>PassAuth</strong>
          <span>{activeViewLabel}</span>
        </div>
        <IconButton
          aria-expanded={mobileMenuOpen}
          className="mobile-menu-toggle"
          icon={mobileMenuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
          label={mobileMenuOpen ? '关闭手机菜单' : '打开手机菜单'}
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
                  <span>权限管理</span>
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
            <button
              className="mobile-menu__item mobile-menu__item--logout"
              onClick={onLogout}
              type="button"
            >
              <LogOut aria-hidden="true" size={16} />
              <span>退出</span>
            </button>
          </nav>
        ) : null}
      </header>
      <PassAuthSidebar
        account={account}
        collapsed={sidebarCollapsed}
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
              themeMode={themeMode}
              onOpenPermissions={() => setView('permissions')}
              onPasswordChanged={onPasswordChanged}
              onThemeModeChange={setThemeMode}
            />
          )}
        </ContentRefreshTransition>
      </main>
      <ToastContainer toasts={toasts} />
      {logoutError && !sessionExpired ? (
        <ErrorState
          className="logout-error-banner"
          message={logoutError}
          action={<Button onClick={onLogout}>重试退出</Button>}
        />
      ) : null}
      <SessionExpiredDialog
        open={sessionExpired}
        loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`}
      />
    </div>
  )
}

export function App() {
  const [account, setAccount] = useState<CurrentAccount | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRedirecting, setIsRedirecting] = useState(false)
  const [error, setError] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
  const sessionExpired = useIdleSessionGuard({
    enabled: Boolean(account),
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

        if (response.account && !response.account.mustChangePassword && nextPath && !isTradaRootNextPath(nextPath)) {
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
  }, [nextPath])

  async function handleLogout() {
    setLogoutError('')
    try {
      await logout()
      setAccount(null)
    } catch (requestError) {
      const detail = requestError instanceof Error ? requestError.message : ''
      setLogoutError(detail ? `退出失败：${detail}。请重试。` : '退出失败，请重试。')
    }
  }

  if (isLoading) {
    return (
      <main className="admin-shell">
        <LoadingState message="正在加载 PassAuth..." />
      </main>
    )
  }

  if (isRedirecting) {
    return (
      <main className="admin-shell">
        <LoadingState message="正在打开登录目标..." />
      </main>
    )
  }

  if (error) {
    return (
      <main className="admin-shell">
        <Page title="PassAuth 暂不可用" showTitle>
          <ErrorState message={error} />
        </Page>
      </main>
    )
  }

  if (!account) {
    return <Login onAuthenticated={setAccount} />
  }

  if (account.mustChangePassword) {
    return (
      <ForcedPasswordChangeGate
        account={account}
        logoutError={logoutError}
        onLogout={() => void handleLogout()}
        onPasswordChanged={() => setAccount(null)}
        sessionExpired={sessionExpired}
      />
    )
  }

  return (
    <PassAuthWorkspace
      account={account}
      logoutError={logoutError}
      onAccountChange={setAccount}
      onLogout={() => void handleLogout()}
      onPasswordChanged={() => setAccount(null)}
      sessionExpired={sessionExpired}
    />
  )
}
