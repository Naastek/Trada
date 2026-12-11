import { useEffect } from 'react'
import { getTradaApp, type AppKey } from '@trada/shared/appManifest'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { ButtonLink } from './controls'
import { useOnlinePresence, type OnlinePresenceOptions } from './onlinePresence'
import { Modal, ModalActions } from './surfaces'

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

  // Frontend Vite origins are an operational adapter; app-manifest localPort values belong to backend runtimes.
  // Keep this list complete: each App's dev server must be listed or the login redirect
  // resolves against the App's own origin instead of PassAuth. The design-system shell
  // test derives the expected ports from every App's dev command and vite config.
  if (env.DEV && typeof window !== 'undefined' &&
    ['5173', '5174', '5175', '5177', '5179', '5180', '5182', '5184', '5185'].includes(window.location.port)) {
    return 'http://127.0.0.1:5173'
  }

  return null
}

function passAuthLoginUrl(module: AppKey): string {
  const loginPath = `${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS[module]}`
  const origin = devPassAuthOrigin()

  return origin ? `${origin}${loginPath}` : loginPath
}

export const SESSION_EXPIRED_MESSAGE = '登录状态已过期，请重新登录后继续使用。'

/** PassAuth 统一登录跳转屏，各应用共用（未传 eyebrow 时自动取应用清单中文名）。 */
export function PassAuthRedirectScreen({
  eyebrow,
  module,
}: {
  eyebrow?: string
  module: AppKey
}) {
  const loginUrl = passAuthLoginUrl(module)
  const resolvedEyebrow = eyebrow ?? getTradaApp(module).chineseName

  useEffect(() => {
    window.location.replace(loginUrl)
  }, [loginUrl])

  return (
    <main className="login-shell trada-fullscreen-state trada-fullscreen-state--loading">
      <section className="login-panel" aria-labelledby="passauth-login-title">
        <div>
          <p className="eyebrow">{resolvedEyebrow}</p>
          <h1 id="passauth-login-title">PassAuth 登录</h1>
        </div>
        <p className="summary-copy">正在打开 PassAuth 账号。</p>
        <ButtonLink href={loginUrl} variant="primary">
          使用 PassAuth 登录
        </ButtonLink>
      </section>
    </main>
  )
}

/** 模块访问被拒屏，各应用共用；已登录态落入此页仍保持在线心跳。 */
export function AccessDeniedScreen({
  eyebrow,
  heading,
  message,
  onlinePresence,
}: {
  eyebrow: string
  heading: string
  message: string
  onlinePresence?: OnlinePresenceOptions
}) {
  const isAutomatedTestRuntime = typeof process !== 'undefined' && Boolean(
    process.env?.VITEST ||
    process.env?.NODE_ENV === 'test' ||
    process.env?.NODE_TEST_CONTEXT ||
    process.execArgv?.some((arg) => arg === '--test' || arg.startsWith('--test-')),
  )
  useOnlinePresence({
    ...onlinePresence,
    enabled: onlinePresence?.enabled ?? !isAutomatedTestRuntime,
  })
  return (
    <main className="login-shell trada-fullscreen-state">
      <section className="login-panel" aria-labelledby="access-denied-title">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 id="access-denied-title">{heading}</h1>
        </div>
        <p className="inline-error">{message}</p>
        <ButtonLink href={TRADA_DEPLOY_BASE_PATHS.passauth}>打开 PassAuth</ButtonLink>
      </section>
    </main>
  )
}

export function SessionExpiredDialog({
  open,
  loginHref,
  message = SESSION_EXPIRED_MESSAGE,
}: {
  open: boolean
  loginHref: string
  message?: string
}) {
  if (!open) {
    return null
  }

  return (
    <Modal
      backdropClassName="session-expired-backdrop trada-motion-backdrop"
      backdropProps={{ 'data-session-expired-allow': 'true' }}
      className="session-expired-modal"
      closeOnEscape={false}
      hideCloseButton
      open
      title="登录已过期"
      onClose={() => undefined}
    >
      <p className="summary-copy">{message}</p>
      <ModalActions align="center">
        <ButtonLink variant="primary" href={loginHref}>
          重新登录
        </ButtonLink>
      </ModalActions>
    </Modal>
  )
}
