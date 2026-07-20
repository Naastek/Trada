import { TRADA_APP_SWITCH_OPTIONS } from '@trada/ui/appSwitch'
import {
  TRADA_ACCOUNT_CENTER_PATH,
  TRADA_DEPLOY_BASE_PATHS,
  TRADA_PUBLIC_ROOT_PATH,
  withoutTrailingSlash,
} from '@trada/shared/runtimeTopology'

const NEXT_PATH_BASE_URL = 'https://trada.local'
const TRADA_PUBLIC_ROOT_WITH_SLASH = `${TRADA_PUBLIC_ROOT_PATH}/`
const ALLOWED_NEXT_ROOT_PATHS = [TRADA_PUBLIC_ROOT_PATH, TRADA_PUBLIC_ROOT_WITH_SLASH] as const
const ALLOWED_NEXT_PREFIXES = [
  ...TRADA_APP_SWITCH_OPTIONS.map((option) => withoutTrailingSlash(option.href)),
  TRADA_ACCOUNT_CENTER_PATH,
]

export type LoginDestinationOption = {
  description: string
  id: string
  label: string
  path: string
}

export const LOGIN_APP_DESTINATIONS: readonly LoginDestinationOption[] = TRADA_APP_SWITCH_OPTIONS
  .filter((option) => option.key !== 'passauth')
  .map((option) => ({
    id: option.key,
    label: option.label,
    description: option.description,
    path: option.href,
  }))

export const DEFAULT_LOGIN_DESTINATION_PATH = LOGIN_APP_DESTINATIONS[0]?.path ?? TRADA_PUBLIC_ROOT_WITH_SLASH

export function loginDestinationMatchesPath(destinationPath: string, nextPath: string): boolean {
  if (isPassAuthNextPath(destinationPath)) {
    return isPassAuthNextPath(nextPath)
  }

  const normalizedDestinationPath = withoutTrailingSlash(destinationPath)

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
  if (nextPath && !isTradaRootNextPath(nextPath)) {
    return nextPath
  }

  return DEFAULT_LOGIN_DESTINATION_PATH
}

function pathMatchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function isTradaRootNextPath(nextPath: string): boolean {
  return nextPath === TRADA_PUBLIC_ROOT_PATH || nextPath === TRADA_PUBLIC_ROOT_WITH_SLASH
}

export function isPassAuthNextPath(nextPath: string): boolean {
  return pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.passauth)) ||
    pathMatchesPrefix(nextPath, TRADA_ACCOUNT_CENTER_PATH)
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

  const allowed = ALLOWED_NEXT_ROOT_PATHS.includes(nextUrl.pathname as (typeof ALLOWED_NEXT_ROOT_PATHS)[number]) ||
    ALLOWED_NEXT_PREFIXES.some((path) => pathMatchesPrefix(nextUrl.pathname, path))

  return allowed ? `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}` : null
}

export function nextPathLabel(nextPath: string): string {
  if (isTradaRootNextPath(nextPath)) return 'Trada 平台'
  const appDestination = TRADA_APP_SWITCH_OPTIONS.find((option) => (
    pathMatchesPrefix(nextPath, withoutTrailingSlash(option.href))
  ))

  if (appDestination) return appDestination.label
  if (isPassAuthNextPath(nextPath)) return 'PassAuth'

  return '登录前页面'
}

function devModuleOrigin(nextPath: string): string | null {
  if (!import.meta.env.DEV) {
    return null
  }

  // These are frontend Vite adapters, intentionally separate from backend localPort manifest metadata.
  if (pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.formdesk))) {
    const configuredOrigin = import.meta.env.VITE_FORMDESK_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5174' : null)
  }

  if (pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.stoka))) {
    const configuredOrigin = import.meta.env.VITE_STOKA_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5175' : null)
  }

  if (pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.seal))) {
    const configuredOrigin = import.meta.env.VITE_SEAL_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5177' : null)
  }

  if (pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.fapiaorule))) {
    const configuredOrigin = import.meta.env.VITE_FAPIAORULE_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5178' : null)
  }

  if (pathMatchesPrefix(nextPath, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.expenses))) {
    const configuredOrigin = import.meta.env.VITE_EXPENSES_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5179' : null)
  }

  return null
}

export function loginDestinationLaunchUrl(nextPath: string): string {
  const origin = devModuleOrigin(nextPath)

  if (!origin) {
    return nextPath
  }

  const targetUrl = new URL(nextPath, NEXT_PATH_BASE_URL)
  const moduleBasePath = LOGIN_APP_DESTINATIONS
    .map((destination) => destination.path)
    .find((path) => pathMatchesPrefix(targetUrl.pathname, withoutTrailingSlash(path)))
  const normalizedModuleBasePath = withoutTrailingSlash(moduleBasePath ?? '')
  const modulePath = targetUrl.pathname === normalizedModuleBasePath
    ? '/'
    : targetUrl.pathname.slice(normalizedModuleBasePath.length) || '/'

  return `${origin}${modulePath}${targetUrl.search}${targetUrl.hash}`
}
