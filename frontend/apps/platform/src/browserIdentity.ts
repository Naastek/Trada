import { TRADA_LOGIN_PATH, TRADA_PUBLIC_ROOT_PATH } from '@trada/shared/runtimeTopology'

export type BrowserIdentityMode = 'overview' | 'workflow' | 'login' | 'passauth'

function isTradaPublicPrefix(pathname: string): boolean {
  return pathname === TRADA_PUBLIC_ROOT_PATH || pathname.startsWith(`${TRADA_PUBLIC_ROOT_PATH}/`)
}

export function initialBrowserIdentityMode(location: Pick<Location, 'pathname' | 'search'>): BrowserIdentityMode {
  const { pathname, search } = location
  const params = new URLSearchParams(search)
  if (pathname === TRADA_LOGIN_PATH) return 'login'
  if (pathname === TRADA_PUBLIC_ROOT_PATH || pathname === `${TRADA_PUBLIC_ROOT_PATH}/`) {
    return params.get('view') === 'workflow' || params.get('mode') === 'sandbox' ? 'workflow' : 'overview'
  }
  if (params.get('view') === 'overview') return 'overview'
  return 'passauth'
}

export function syncBrowserIdentity(mode: BrowserIdentityMode) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return

  const underTrada = isTradaPublicPrefix(window.location.pathname)
  const isPortal = mode === 'overview' || mode === 'workflow' || mode === 'login'

  document.title = mode === 'workflow'
    ? 'Flow｜工作流'
    : mode === 'overview'
      ? 'Trada｜所有应用'
      : mode === 'login'
        ? 'Trada｜登录'
        : 'PassAuth｜账号'

  const icon = document.querySelector('link[rel~="icon"]')
  if (icon) {
    icon.setAttribute(
      'href',
      isPortal
        ? (underTrada ? '/trada/assets/trada-favicon.svg' : './assets/trada-favicon.svg')
        : (underTrada ? '/trada/passauth/assets/favicon.svg' : './assets/favicon.svg'),
    )
  }

  const manifest = document.querySelector('link[rel="manifest"]')
  if (manifest) {
    manifest.setAttribute(
      'href',
      isPortal
        ? '/trada/manifest.webmanifest'
        : (underTrada ? '/trada/passauth/assets/manifest.json' : './assets/manifest.json'),
    )
  }

  const appleIcon = document.querySelector('link[rel="apple-touch-icon"]')
  if (appleIcon) {
    appleIcon.setAttribute(
      'href',
      isPortal
        ? '/trada/install-192.png'
        : (underTrada ? '/trada/passauth/assets/install-192.png' : './assets/install-192.png'),
    )
  }

  const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]')
  if (appleTitle) {
    appleTitle.setAttribute('content', mode === 'workflow' ? 'Flow' : isPortal ? 'Trada' : 'PassAuth')
  }
}
