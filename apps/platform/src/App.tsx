import { useEffect, useState } from 'react'
import { ArrowLeftRight, Home, LogOut, ShieldCheck, UserRound, Users } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'

import { getCurrentAccount, logout, type CurrentAccount } from './api'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'
import { safeNextPath } from './routes/loginNextPath'

type PassAuthView = 'account' | 'permissions'

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = [
  { key: 'formdesk', label: 'FormDesk', href: '/formdesk/' },
  { key: 'stoka', label: 'Stoka', href: '/stoka/' },
]

function nextModuleLabel(nextPath: string): string {
  if (nextPath.startsWith('/formdesk')) return 'FormDesk'
  if (nextPath.startsWith('/stoka')) return 'Stoka'
  return 'PassAuth'
}

function NextRedirect({ nextPath }: { nextPath: string }) {
  const moduleLabel = nextModuleLabel(nextPath)

  useEffect(() => {
    window.location.assign(nextPath)
  }, [nextPath])

  return (
    <main className="admin-shell module-launcher-shell">
      <section className="message-panel module-launcher-panel" aria-labelledby="next-redirect-title">
        <p className="eyebrow">PassAuth</p>
        <h1 id="next-redirect-title">正在打开 {moduleLabel}</h1>
        <p>PassAuth 会话已准备好。</p>
        <a className="primary-button" href={nextPath}>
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
  return account.isPlatformAdmin ? '平台管理员' : '普通用户'
}

function viewLabel(view: PassAuthView) {
  return view === 'permissions' ? '权限管理' : '我的账号'
}

function moduleGrantEnabled(account: CurrentAccount, moduleKey: ModuleKey) {
  return account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
}

interface PassAuthSidebarProps {
  account: CurrentAccount
  view: PassAuthView
  onLogout: () => void
  onViewChange: (view: PassAuthView) => void
}

function PassAuthSidebar({ account, view, onLogout, onViewChange }: PassAuthSidebarProps) {
  return (
    <aside className="passauth-sidebar" aria-label="PassAuth 侧边栏">
      <div className="passauth-sidebar-brand">
        <p className="eyebrow">PassAuth</p>
        <strong>{viewLabel(view)}</strong>
      </div>

      <div className="passauth-sidebar-account">
        <UserRound aria-hidden="true" size={18} />
        <div>
          <strong>{account.username}</strong>
          <span>{accountRoleLabel(account)}</span>
        </div>
      </div>

      <nav className="passauth-sidebar-nav" aria-label="PassAuth 导航">
        <button
          className={`passauth-nav-item ${view === 'account' ? 'is-active' : ''}`}
          type="button"
          onClick={() => onViewChange('account')}
        >
          <Home aria-hidden="true" size={16} />
          <span>我的账号</span>
        </button>
        {account.isPlatformAdmin ? (
          <button
            className={`passauth-nav-item ${view === 'permissions' ? 'is-active' : ''}`}
            type="button"
            onClick={() => onViewChange('permissions')}
          >
            <Users aria-hidden="true" size={16} />
            <span>权限管理</span>
          </button>
        ) : null}
      </nav>

      <div className="passauth-platform-switch" aria-label="切换平台">
        <p>切换平台</p>
        {MODULES.map((module) => (
          <a className="passauth-platform-link" href={module.href} key={module.key}>
            <ArrowLeftRight aria-hidden="true" size={15} />
            <span>打开 {module.label}</span>
          </a>
        ))}
      </div>

      <button className="passauth-nav-item passauth-logout" type="button" onClick={onLogout}>
        <LogOut aria-hidden="true" size={16} />
        <span>退出登录</span>
      </button>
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

interface MyAccountDashboardProps {
  account: CurrentAccount
  onOpenPermissions: () => void
  onPasswordChanged: () => void
}

function MyAccountDashboard({ account, onOpenPermissions, onPasswordChanged }: MyAccountDashboardProps) {
  return (
    <section className="account-dashboard" aria-labelledby="my-account-title">
      <header className="admin-header account-dashboard-header">
        <div>
          <p className="eyebrow">PassAuth</p>
          <h1 id="my-account-title">我的账号</h1>
          <p className="header-copy">当前登录：{account.username}。这里显示你的账号状态、平台开通情况和密码修改入口。</p>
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

      <section className="message-panel platform-switch-panel" aria-labelledby="platform-switch-title">
        <div className="section-title-row">
          <ArrowLeftRight aria-hidden="true" size={16} />
          <h2 id="platform-switch-title">切换平台</h2>
        </div>
        <div className="module-launcher-grid">
          {MODULES.map((module) => (
            <a className="module-launcher-link" href={module.href} key={module.key}>
              <span>{module.label}</span>
              <strong>打开 {module.label}</strong>
            </a>
          ))}
        </div>
      </section>

      <ChangeOwnPasswordPanel onPasswordChanged={onPasswordChanged} />
    </section>
  )
}

interface PassAuthWorkspaceProps {
  account: CurrentAccount
  onLogout: () => void
  onPasswordChanged: () => void
}

function PassAuthWorkspace({ account, onLogout, onPasswordChanged }: PassAuthWorkspaceProps) {
  const [view, setView] = useState<PassAuthView>('account')

  useEffect(() => {
    if (!account.isPlatformAdmin && view === 'permissions') {
      setView('account')
    }
  }, [account.isPlatformAdmin, view])

  return (
    <div className="passauth-layout">
      <PassAuthSidebar account={account} view={view} onLogout={onLogout} onViewChange={setView} />
      <main className="passauth-main">
        {view === 'permissions' && account.isPlatformAdmin ? (
          <IdManager currentAccount={account} />
        ) : (
          <MyAccountDashboard
            account={account}
            onOpenPermissions={() => setView('permissions')}
            onPasswordChanged={onPasswordChanged}
          />
        )}
      </main>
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

  if (nextPath) {
    return <NextRedirect nextPath={nextPath} />
  }

  return (
    <PassAuthWorkspace
      account={account}
      onLogout={() => void handleLogout()}
      onPasswordChanged={() => setAccount(null)}
    />
  )
}
