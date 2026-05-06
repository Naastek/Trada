import { useEffect } from 'react'
export function PassAuthRedirectPage() {
  const loginUrl = '/login?next=/stoka/'

  useEffect(() => {
    window.location.replace(loginUrl)
  }, [loginUrl])

  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="passauth-login-title">
        <p className="eyebrow">STOKA</p>
        <h1 id="passauth-login-title">PassAuth 登录</h1>
        <p className="summary-copy">正在打开统一账号入口。</p>
        <a className="primary-button" href={loginUrl}>
          使用 PassAuth 登录
        </a>
        <div className="login-system-switcher" aria-label="选择登录系统">
          <a className="login-system-option" href="/login?next=/formdesk/">
            FormDesk
          </a>
          <a className="login-system-option login-system-option--active" href="/login?next=/stoka/">
            Stoka
          </a>
        </div>
      </section>
    </main>
  )
}

export function AccessDeniedPage({ message }: { message: string }) {
  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="access-denied-title">
        <p className="eyebrow">STOKA</p>
        <h1 id="access-denied-title">Stoka access denied</h1>
        <p className="inline-error">{message}</p>
        <a className="secondary-button" href="/passauth/">
          打开 PassAuth
        </a>
      </section>
    </main>
  )
}
