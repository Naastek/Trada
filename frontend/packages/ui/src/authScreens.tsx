import { useEffect } from 'react'
import { ButtonLink } from './controls'

export type TradaModule = 'formdesk' | 'stoka' | 'seal'

interface ViteEnv {
  DEV?: boolean
  VITE_PASSAUTH_WEB_ORIGIN?: string
}

function viteEnv(): ViteEnv {
  return ((import.meta as ImportMeta & { env?: ViteEnv }).env ?? {})
}

function devPassAuthOrigin(): string | null {
  const env = viteEnv()
  const configuredOrigin = env.VITE_PASSAUTH_WEB_ORIGIN?.trim()

  if (configuredOrigin) {
    return configuredOrigin.replace(/\/$/, '')
  }

  if (env.DEV && typeof window !== 'undefined' && ['5174', '5175', '5177'].includes(window.location.port)) {
    return 'http://127.0.0.1:5173'
  }

  return null
}

function passAuthLoginUrl(module: TradaModule): string {
  const loginPath = `/login?next=/${module}/`
  const origin = devPassAuthOrigin()

  return origin ? `${origin}${loginPath}` : loginPath
}

/** PassAuth 统一登录跳转屏，两个 app 共用（仅 eyebrow 文案和当前模块不同）。 */
export function PassAuthRedirectScreen({
  eyebrow,
  module,
}: {
  eyebrow: string
  module: TradaModule
}) {
  const loginUrl = passAuthLoginUrl(module)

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
            href={passAuthLoginUrl('formdesk')}
          >
            FormDesk
          </a>
          <a
            className={module === 'stoka' ? 'login-system-option login-system-option--active' : 'login-system-option'}
            href={passAuthLoginUrl('stoka')}
          >
            Stoka
          </a>
          <a
            className={module === 'seal' ? 'login-system-option login-system-option--active' : 'login-system-option'}
            href={passAuthLoginUrl('seal')}
          >
            Seal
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
