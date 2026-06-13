import { useEffect } from 'react'
import { ButtonLink } from './controls'

export type TradaModule = 'formdesk' | 'stoka'

/** PassAuth 统一登录跳转屏，两个 app 共用（仅 eyebrow 文案和当前模块不同）。 */
export function PassAuthRedirectScreen({
  eyebrow,
  module,
}: {
  eyebrow: string
  module: TradaModule
}) {
  const loginUrl = `/login?next=/${module}/`

  useEffect(() => {
    window.location.replace(loginUrl)
  }, [loginUrl])

  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="passauth-login-title">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 id="passauth-login-title">PassAuth 登录</h1>
        </div>
        <p className="summary-copy">正在打开统一账号入口。</p>
        <ButtonLink href={loginUrl} variant="primary">
          使用 PassAuth 登录
        </ButtonLink>
        <div className="login-system-switcher" aria-label="选择登录系统">
          <a
            className={module === 'formdesk' ? 'login-system-option login-system-option--active' : 'login-system-option'}
            href="/login?next=/formdesk/"
          >
            FormDesk
          </a>
          <a
            className={module === 'stoka' ? 'login-system-option login-system-option--active' : 'login-system-option'}
            href="/login?next=/stoka/"
          >
            Stoka
          </a>
        </div>
      </section>
    </main>
  )
}

/** 模块访问被拒屏，两个 app 共用。 */
export function AccessDeniedScreen({
  eyebrow,
  heading,
  message,
}: {
  eyebrow: string
  heading: string
  message: string
}) {
  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="access-denied-title">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 id="access-denied-title">{heading}</h1>
        </div>
        <p className="inline-error">{message}</p>
        <ButtonLink href="/passauth/">打开 PassAuth</ButtonLink>
      </section>
    </main>
  )
}
