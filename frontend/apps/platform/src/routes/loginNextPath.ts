import { TRADA_APP_SWITCH_OPTIONS } from '@trada/ui/appSwitch'
import { MODULE_KEYS, type ModuleGrant } from '@trada/shared/moduleAccess'
import {
  TRADA_ACCOUNT_CENTER_PATH,
  TRADA_DEPLOY_BASE_PATHS,
  TRADA_LOGIN_PATH,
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

export type LoginDestinationAccount = {
  grants: readonly ModuleGrant[]
  isPlatformAdmin: boolean
  status: 'active' | 'disabled'
}

export const LOGIN_APP_DESTINATIONS: readonly LoginDestinationOption[] = TRADA_APP_SWITCH_OPTIONS
  .map((option) => ({
    id: option.key,
    label: option.label,
    description: option.description,
    path: option.href,
  }))

export const DEFAULT_LOGIN_DESTINATION_PATH = LOGIN_APP_DESTINATIONS[0]?.path ?? TRADA_PUBLIC_ROOT_WITH_SLASH

function nextPathname(nextPath: string): string {
  try {
    return new URL(nextPath, NEXT_PATH_BASE_URL).pathname
  } catch {
    return nextPath.split(/[?#]/, 1)[0] ?? nextPath
  }
}

export function loginDestinationMatchesPath(destinationPath: string, nextPath: string): boolean {
  if (isPassAuthNextPath(destinationPath)) {
    return isPassAuthNextPath(nextPath)
  }

  const normalizedDestinationPath = withoutTrailingSlash(destinationPath)
  const nextPathnameValue = nextPathname(nextPath)

  return nextPathnameValue === normalizedDestinationPath || nextPathnameValue.startsWith(`${normalizedDestinationPath}/`)
}

export function loginDestinationForPath(nextPath: string): LoginDestinationOption | null {
  return LOGIN_APP_DESTINATIONS.find((destination) => loginDestinationMatchesPath(destination.path, nextPath)) ?? null
}

function isModuleDestination(destination: LoginDestinationOption): destination is LoginDestinationOption & { id: typeof MODULE_KEYS[number] } {
  return MODULE_KEYS.some((moduleKey) => moduleKey === destination.id)
}

export function loginDestinationIsAvailable(account: LoginDestinationAccount, destinationPath: string): boolean {
  const destination = loginDestinationForPath(destinationPath)

  if (!destination || account.status !== 'active') return false
  if (!isModuleDestination(destination)) return true

  return account.isPlatformAdmin || account.grants.some((grant) => grant.moduleKey === destination.id && grant.enabled)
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

export function loginDefaultAvailableDestinationPath(account: LoginDestinationAccount, nextPath: string | null): string {
  if (nextPath && loginDestinationIsAvailable(account, nextPath)) return nextPath

  return LOGIN_APP_DESTINATIONS.find((destination) => loginDestinationIsAvailable(account, destination.path))?.path ??
    DEFAULT_LOGIN_DESTINATION_PATH
}

function pathMatchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function isTradaRootNextPath(nextPath: string): boolean {
  const pathname = nextPathname(nextPath)
  return pathname === TRADA_PUBLIC_ROOT_PATH || pathname === TRADA_PUBLIC_ROOT_WITH_SLASH
}

export function isPassAuthNextPath(nextPath: string): boolean {
  const pathname = nextPathname(nextPath)
  return pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.passauth)) ||
    pathMatchesPrefix(pathname, TRADA_ACCOUNT_CENTER_PATH)
}

export function isLegacyOverviewNextPath(nextPath: string): boolean {
  if (!isPassAuthNextPath(nextPath)) return false
  try {
    return new URL(nextPath, NEXT_PATH_BASE_URL).searchParams.get('view') === 'overview'
  } catch {
    return false
  }
}

const ALLOWED_SANDBOX_FROM_SOURCES = new Set(['overview', 'pacta', 'richer', 'folio', 'stoka'])

export function canonicalOverviewPath(sourcePath?: string | null): string {
  if (!sourcePath) return TRADA_PUBLIC_ROOT_WITH_SLASH
  try {
    const sourceUrl = new URL(sourcePath, NEXT_PATH_BASE_URL)
    const flow = sourceUrl.searchParams.get('flow')
    const mode = sourceUrl.searchParams.get('mode')
    const topic = sourceUrl.searchParams.get('topic')
    const from = sourceUrl.searchParams.get('from')
    const nextParams = new URLSearchParams()
    if (flow) nextParams.set('flow', flow)
    if (mode === 'sandbox') {
      nextParams.set('mode', 'sandbox')
      if (topic) nextParams.set('topic', topic)
      if (from && ALLOWED_SANDBOX_FROM_SOURCES.has(from) && from !== 'overview') {
        nextParams.set('from', from)
      }
    }
    const search = nextParams.toString()
    return `${TRADA_PUBLIC_ROOT_WITH_SLASH}${search ? `?${search}` : ''}${sourceUrl.hash}`
  } catch {
    return TRADA_PUBLIC_ROOT_WITH_SLASH
  }
}

export type PostLoginResolution =
  | { kind: 'overview'; url: string }
  | { kind: 'passauth'; url: string }
  | { kind: 'external'; url: string }

export function resolvePostLoginDestination(
  account: LoginDestinationAccount,
  nextPath: string | null,
  currentLocation?: Pick<Location, 'hash' | 'pathname' | 'search'>,
): PostLoginResolution {
  if (nextPath) {
    if (isTradaRootNextPath(nextPath) || isLegacyOverviewNextPath(nextPath)) {
      return { kind: 'overview', url: canonicalOverviewPath(nextPath) }
    }
    if (isPassAuthNextPath(nextPath)) {
      if (account.status === 'active') {
        return { kind: 'passauth', url: nextPath }
      }
      return { kind: 'overview', url: TRADA_PUBLIC_ROOT_WITH_SLASH }
    }
    if (loginDestinationIsAvailable(account, nextPath)) {
      return { kind: 'external', url: loginDestinationLaunchUrl(nextPath) }
    }
    return { kind: 'overview', url: TRADA_PUBLIC_ROOT_WITH_SLASH }
  }

  if (currentLocation) {
    const currentPath = `${currentLocation.pathname}${currentLocation.search}${currentLocation.hash}`
    if (isPassAuthNextPath(currentLocation.pathname)) {
      if (isLegacyOverviewNextPath(currentPath)) {
        return { kind: 'overview', url: canonicalOverviewPath(currentPath) }
      }
      return { kind: 'passauth', url: currentPath }
    }
    if (currentLocation.pathname === '/') {
      return { kind: 'passauth', url: currentPath }
    }
  }

  return { kind: 'overview', url: TRADA_PUBLIC_ROOT_WITH_SLASH }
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

/**
 * Records the selection stage in the URL after a successful credential check.
 *
 * A direct visit to PassAuth (or another Trada app) has no `next` parameter.
 * Once its credentials are verified, carrying that location into `next` makes
 * the picker reloadable without losing the requested destination.
 */
export function loginPickerUrlForLocation(location: Pick<Location, 'hash' | 'pathname' | 'search'>): string {
  if (location.pathname === TRADA_LOGIN_PATH) {
    return `${location.pathname}${location.search}${location.hash}`
  }

  const searchParams = new URLSearchParams(location.search)
  if (!safeNextPath(searchParams.get('next'))) {
    const currentPath = safeNextPath(`${location.pathname}${location.search}${location.hash}`)
    if (currentPath) {
      searchParams.set('next', currentPath)
    } else {
      searchParams.delete('next')
    }
  }

  const search = searchParams.toString()
  return `${TRADA_LOGIN_PATH}${search ? `?${search}` : ''}${location.hash}`
}

export function nextPathLabel(nextPath: string): string {
  if (isTradaRootNextPath(nextPath)) return 'Trada 平台'
  const pathname = nextPathname(nextPath)
  const appDestination = TRADA_APP_SWITCH_OPTIONS.find((option) => (
    pathMatchesPrefix(pathname, withoutTrailingSlash(option.href))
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
  const pathname = nextPathname(nextPath)

  if (pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.formdesk))) {
    const configuredOrigin = import.meta.env.VITE_FORMDESK_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5174' : null)
  }

  if (pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.stoka))) {
    const configuredOrigin = import.meta.env.VITE_STOKA_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5175' : null)
  }

  if (pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.seal))) {
    const configuredOrigin = import.meta.env.VITE_SEAL_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5177' : null)
  }

  if (pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.expenses))) {
    const configuredOrigin = import.meta.env.VITE_EXPENSES_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || (window.location.port === '5173' ? 'http://127.0.0.1:5179' : null)
  }

  if (pathMatchesPrefix(pathname, withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.richer))) {
    const configuredOrigin = import.meta.env.VITE_RICHER_WEB_ORIGIN?.trim().replace(/\/$/, '')

    return configuredOrigin || null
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
