import { TRADA_APP_SWITCH_OPTIONS } from '@trada/ui/appSwitch'

const ALLOWED_NEXT_PATHS = ['/', '/formdesk', '/stoka', '/seal', '/passauth', '/account-center'] as const
const NEXT_PATH_BASE_URL = 'https://trada.local'

export type LoginDestinationOption = {
  description: string
  id: string
  label: string
  path: string
}

export const DEFAULT_LOGIN_DESTINATION_PATH = '/formdesk/'

export const LOGIN_APP_DESTINATIONS: readonly LoginDestinationOption[] = TRADA_APP_SWITCH_OPTIONS
  .filter((option) => option.key !== 'passauth')
  .map((option) => ({
    id: option.key,
    label: option.label,
    description: option.description,
    path: option.href,
  }))

export function loginDestinationMatchesPath(destinationPath: string, nextPath: string): boolean {
  if (destinationPath === '/') {
    return nextPath === '/'
  }

  if (destinationPath.startsWith('/passauth')) {
    return nextPath.startsWith('/passauth') || nextPath.startsWith('/account-center')
  }

  const normalizedDestinationPath = destinationPath.replace(/\/$/, '')

  return nextPath === normalizedDestinationPath || nextPath.startsWith(`${normalizedDestinationPath}/`)
}

export function loginDestinationsForNextPath(nextPath: string | null): readonly LoginDestinationOption[] {
  if (!nextPath) {
    return LOGIN_APP_DESTINATIONS
  }

  return LOGIN_APP_DESTINATIONS.map((destination) => {
    if (!loginDestinationMatchesPath(destination.path, nextPath)) {
      return destination
    }

    return {
      ...destination,
      path: nextPath,
    }
  })
}

export function loginDefaultDestinationPath(nextPath: string | null): string {
  if (nextPath && nextPath !== '/') {
    return nextPath
  }

  return DEFAULT_LOGIN_DESTINATION_PATH
}

export function safeNextPath(rawNextPath: string | null): string | null {
  const raw = rawNextPath?.trim()

  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return null
  }

  let nextUrl: URL

  try {
    nextUrl = new URL(raw, NEXT_PATH_BASE_URL)
  } catch {
    return null
  }

  if (nextUrl.origin !== NEXT_PATH_BASE_URL) {
    return null
  }

  const allowed = ALLOWED_NEXT_PATHS.some((path) => {
    if (path === '/') {
      return nextUrl.pathname === '/'
    }

    return nextUrl.pathname === path || nextUrl.pathname.startsWith(`${path}/`)
  })

  return allowed ? `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}` : null
}

export function nextPathLabel(nextPath: string): string {
  if (nextPath === '/') return 'Trada 平台'
  if (nextPath.startsWith('/formdesk')) return 'FormDesk'
  if (nextPath.startsWith('/stoka')) return 'Stoka'
  if (nextPath.startsWith('/seal')) return 'Seal'
  if (nextPath.startsWith('/passauth') || nextPath.startsWith('/account-center')) return 'PassAuth'

  return '登录前页面'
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

export function loginDestinationLaunchUrl(nextPath: string): string {
  const origin = devModuleOrigin(nextPath)

  if (!origin) {
    return nextPath
  }

  const targetUrl = new URL(nextPath, NEXT_PATH_BASE_URL)
  const modulePath = nextPath.startsWith('/formdesk')
    ? targetUrl.pathname.replace(/^\/formdesk\/?/, '/')
    : nextPath.startsWith('/stoka')
      ? targetUrl.pathname.replace(/^\/stoka\/?/, '/')
      : targetUrl.pathname.replace(/^\/seal\/?/, '/')

  return `${origin}${modulePath}${targetUrl.search}${targetUrl.hash}`
}
