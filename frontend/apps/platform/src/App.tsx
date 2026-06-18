import { useEffect, useState } from 'react'
import {
  ArrowLeftRight,
  ChevronDown,
  Home,
  LogOut,
  Menu,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { ThemeChoiceGroup } from '@trada/ui/shell'
import {
  DEFAULT_THEME_MODE,
  isTradaThemeMode,
  type ThemeMode,
} from '@trada/ui/theme'

import { getCurrentAccount, logout, type CurrentAccount } from './api'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { ToastContainer } from './components/Toast'
import { PASSAUTH_TOAST_EVENT, type ToastEventDetail } from './components/toastEvents'
import { useToast } from './hooks/useToast'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'
import { PermissionDebug } from './routes/PermissionDebug'
import { safeNextPath } from './routes/loginNextPath'

type PassAuthView = 'account' | 'permissions' | 'permission-debug'

const PASSAUTH_THEME_STORAGE_PREFIX = 'passauth-theme'

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = [
  { key: 'formdesk', label: 'FormDesk', href: '/formdesk/' },
  { key: 'stoka', label: 'Stoka', href: '/stoka/' },
  { key: 'seal', label: 'Seal', href: '/seal/' },
]

const PLATFORM_SWITCH_OPTIONS = appSwitchOptionsFor('passauth')

function nextModuleLabel(nextPath: string): string {
  if (nextPath === '/') return 'Trada'
  if (nextPath.startsWith('/formdesk')) return 'FormDesk'
  if (nextPath.startsWith('/stoka')) return 'Stoka'
  if (nextPath.startsWith('/seal')) return 'Seal'
  return 'PassAuth'
}

function devModuleOrigin(nextPath: string): string | null {
  if (!import.meta.env.DEV) {
    return null
  }

  if (nextPath.startsWith('/formdesk')) {
    const configuredOrigin = import.meta.env.VITE_FORMDESK_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5174' : null)
  }

  if (nextPath.startsWith('/stoka')) {
    const configuredOrigin = import.meta.env.VITE_STOKA_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5175' : null)
  }

  if (nextPath.startsWith('/seal')) {
    const configuredOrigin = import.meta.env.VITE_SEAL_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5177' : null)
  }

  return null
}

function moduleLaunchUrl(nextPath: string): string {
  const origin = devModuleOrigin(nextPath)

  if (!origin) {
    return nextPath
  }

  const targetUrl = new URL(nextPath, 'https://trada.local')
  const modulePath = nextPath.startsWith('/formdesk')
    ? targetUrl.pathname.replace(/^\/formdesk\/?/, '/')
    : nextPath.startsWith('/stoka')
      ? targetUrl.pathname.replace(/^\/stoka\/?/, '/')
      : targetUrl.pathname.replace(/^\/seal\/?/, '/')

  return `${origin}${modulePath}${targetUrl.search}${targetUrl.hash}`
}

function NextRedirect({ nextPath }: { nextPath: string }) {
  const moduleLabel = nextModuleLabel(nextPath)
  const launchUrl = moduleLaunchUrl(nextPath)

  useEffect(() => {
    window.location.assign(launchUrl)
  }, [launchUrl])

  return (
    <main className="admin-shell module-launcher-shell">
      <section className="message-panel module-launcher-panel" aria-labelledby="next-redirect-title">
        <p className="eyebrow">PassAuth</p>
        <h1 id="next-redirect-title">正在打开 {moduleLabel}</h1>
        <p>PassAuth 会话已准备好。</p>
        <a className="primary-button" href={launchUrl}>
          打开 {moduleLabel}
        </a>
      </section>
    </main>
  )
}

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
        <button
          aria-label={collapsed ? '展开菜单' : '折叠菜单'}
          className="icon-button passauth-sidebar-toggle"
          onClick={onToggle}
          type="button"
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" size={16} />
          ) : (
            <PanelLeftClose aria-hidden="true" size={16} />
          )}
        </button>
      </div>

      <nav className="passauth-sidebar-nav" aria-label="PassAuth 导航">
        <button
          className={`passauth-nav-item ${view === 'account' ? 'is-active' : ''}`}
          type="button"
          onClick={() => onViewChange('account')}
        >
          <Home aria-hidden="true" size={16} />
          <span className="passauth-nav-label">我的账号</span>
        </button>
        {account.isPlatformAdmin ? (
          <>
            <button
              className={`passauth-nav-item ${view === 'permissions' ? 'is-active' : ''}`}
              type="button"
              onClick={() => onViewChange('permissions')}
            >
              <Users aria-hidden="true" size={16} />
              <span className="passauth-nav-label">权限管理</span>
            </button>
            <button
              className={`passauth-nav-item ${view === 'permission-debug' ? 'is-active' : ''}`}
              type="button"
              onClick={() => onViewChange('permission-debug')}
            >
              <Search aria-hidden="true" size={16} />
              <span className="passauth-nav-label">权限调试</span>
            </button>
          </>
        ) : null}
      </nav>

      <details aria-hidden={collapsed ? 'true' : undefined} className="sidebar-app-switch passauth-app-switch">
        <summary className="sidebar-app-switch__summary">
          <span aria-hidden="true" className="sidebar-app-switch__icon">
            <ArrowLeftRight size={15} />
          </span>
          <span className="sidebar-app-switch__label">切换软件</span>
          <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
        </summary>
        <div className="sidebar-app-switch__menu">
          {PLATFORM_SWITCH_OPTIONS.map((option) => (
            <a
              aria-current={option.current ? 'page' : undefined}
              aria-label={`${option.label} ${option.description}`}
              className="sidebar-app-switch__option"
              href={option.href}
              key={option.label}
              onClick={option.current ? (event) => event.preventDefault() : undefined}
            >
              <span className="sidebar-app-switch__option-name">{option.label}</span>
              <span className="sidebar-app-switch__action">{option.description}</span>
            </a>
          ))}
        </div>
      </details>

      <div className="passauth-sidebar-footer">
        <div>
          <strong>{accountDisplayName(account)}</strong>
          <span>
            {account.username} · {accountRoleLabel(account)}
          </span>
        </div>
        <button className="icon-button" type="button" aria-label="退出登录" onClick={onLogout}>
          <LogOut aria-hidden="true" size={16} />
        </button>
      </div>
    </aside>
  )
}

function ModuleAccessCard({ account }: { account: CurrentAccount }) {
  return (
    <section className="message-panel account-card" aria-labelledby="module-access-title">
      <div className="section-title-row">
        <ShieldCheck aria-hidden="true" size={16} />
        <h2 id="module-access-title">平台开通状态</h2>
      </div>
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
    </section>
  )
}

interface ThemePanelProps {
  themeMode: ThemeMode
  onThemeModeChange: (themeMode: ThemeMode) => void
}

function ThemePanel({ themeMode, onThemeModeChange }: ThemePanelProps) {
  return (
    <section className="message-panel account-card" aria-labelledby="theme-panel-title">
      <div className="section-title-row">
        <Palette aria-hidden="true" size={16} />
        <div>
          <h2 id="theme-panel-title">主题</h2>
          <p className="muted theme-panel-copy">主题会按当前账号保存。</p>
        </div>
      </div>
      <ThemeChoiceGroup theme={themeMode} onThemeChange={onThemeModeChange} />
    </section>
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
    <section className="account-dashboard" aria-labelledby="my-account-title">
      <header className="admin-header account-dashboard-header">
        <div>
          <p className="eyebrow">PassAuth</p>
          <h1 id="my-account-title">我的账号</h1>
          <p className="header-copy">查看账号状态、平台开通情况和密码修改入口。</p>
        </div>
        {account.isPlatformAdmin ? (
          <button className="primary-button" type="button" onClick={onOpenPermissions}>
            <Users aria-hidden="true" size={16} />
            <span>管理所有账号</span>
          </button>
        ) : null}
      </header>

      <div className="account-summary-grid">
        <section className="message-panel account-card" aria-labelledby="account-status-title">
          <div className="section-title-row">
            <UserRound aria-hidden="true" size={16} />
            <h2 id="account-status-title">账号状态</h2>
          </div>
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
        </section>

        <ModuleAccessCard account={account} />
      </div>

      <ChangeOwnPasswordPanel onPasswordChanged={onPasswordChanged} />
      <ThemePanel themeMode={themeMode} onThemeModeChange={onThemeModeChange} />
    </section>
  )
}

interface ForcedPasswordChangeGateProps {
  account: CurrentAccount
  onLogout: () => void
  onPasswordChanged: () => void
}

function ForcedPasswordChangeGate({ account, onLogout, onPasswordChanged }: ForcedPasswordChangeGateProps) {
  return (
    <main className="admin-shell forced-password-shell">
      <section className="message-panel account-card" aria-labelledby="forced-password-account-title">
        <p className="eyebrow">PassAuth</p>
        <h1 id="forced-password-account-title">请先修改临时密码</h1>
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
        <button className="secondary-button" type="button" onClick={onLogout}>
          <LogOut aria-hidden="true" size={16} />
          <span>退出登录</span>
        </button>
      </section>
      <ChangeOwnPasswordPanel
        title="修改临时密码"
        description="当前密码请填写管理员提供的临时密码。修改成功后需要重新登录。"
        onPasswordChanged={onPasswordChanged}
      />
    </main>
  )
}

interface PassAuthWorkspaceProps {
  account: CurrentAccount
  onAccountChange: (account: CurrentAccount) => void
  onLogout: () => void
  onPasswordChanged: () => void
}

function PassAuthWorkspace({ account, onAccountChange, onLogout, onPasswordChanged }: PassAuthWorkspaceProps) {
  const [view, setView] = useState<PassAuthView>('account')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readStoredThemeMode(account))
  const { toasts, pushToast } = useToast()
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
      <header className="mobile-header passauth-mobile-header">
        <div className="mobile-header__brand">
          <strong>PassAuth</strong>
          <span>{activeViewLabel}</span>
        </div>
        <button
          aria-expanded={mobileMenuOpen}
          aria-label={mobileMenuOpen ? '关闭手机菜单' : '打开手机菜单'}
          className="icon-button mobile-menu-toggle"
          onClick={() => setMobileMenuOpen((value) => !value)}
          type="button"
        >
          {mobileMenuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
        </button>
        {mobileMenuOpen ? (
          <nav aria-label="手机导航" className="mobile-menu" role="menu">
            <button
              className={view === 'account' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
              onClick={() => changeView('account')}
              role="menuitem"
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
                  role="menuitem"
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
                  role="menuitem"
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
                role="menuitem"
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            <button
              className="mobile-menu__item mobile-menu__item--logout"
              onClick={onLogout}
              role="menuitem"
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
    </div>
  )
}

export function App() {
  const [account, setAccount] = useState<CurrentAccount | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))

  useEffect(() => {
    async function loadSession() {
      setIsLoading(true)
      setError('')

      try {
        const response = await getCurrentAccount()
        setAccount(response.account)
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : '无法加载 PassAuth 会话')
      } finally {
        setIsLoading(false)
      }
    }

    void loadSession()
  }, [])

  async function handleLogout() {
    try {
      await logout()
    } finally {
      setAccount(null)
    }
  }

  if (isLoading) {
    return (
      <main className="admin-shell">
        <p className="loading-state">正在加载 PassAuth...</p>
      </main>
    )
  }

  if (error) {
    return (
      <main className="admin-shell">
        <section className="message-panel">
          <h1>PassAuth 暂不可用</h1>
          <p>{error}</p>
        </section>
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
        onLogout={() => void handleLogout()}
        onPasswordChanged={() => setAccount(null)}
      />
    )
  }

  if (nextPath) {
    return <NextRedirect nextPath={nextPath} />
  }

  return (
    <PassAuthWorkspace
      account={account}
      onAccountChange={setAccount}
      onLogout={() => void handleLogout()}
      onPasswordChanged={() => setAccount(null)}
    />
  )
}
