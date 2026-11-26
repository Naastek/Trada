import {
  TRADA_APP_MANIFEST,
  type AppKey,
  type ModuleKey,
} from './appManifest.js'

type SharedToolAppEntry = Extract<
  (typeof TRADA_APP_MANIFEST)[number],
  { readonly kind: 'shared-tool' }
>

export type SharedToolKey = SharedToolAppEntry['key']
export const SHARED_TOOL_KEYS: readonly SharedToolKey[] = []
export type RuntimeAppKey = AppKey

function appRecord<Value>(read: (app: typeof TRADA_APP_MANIFEST[number]) => Value): Readonly<Record<AppKey, Value>> {
  return Object.fromEntries(TRADA_APP_MANIFEST.map((app) => [app.key, read(app)])) as Record<AppKey, Value>
}

export const TRADA_LOCAL_PORTS = appRecord((app) => app.localPort)

export const TRADA_FRONTEND_DEV_PORTS: Readonly<Record<AppKey, number>> = {
  passauth: 5173,
  formdesk: 5174,
  stoka: 5175,
  seal: 5177,
  expenses: 5179,
  richer: 5180,
  calculator: 5181,
  folio: 5182,
  buttercheck: 5183,
  label: 5184,
  pacta: 5185,
}

export const TRADA_PUBLIC_ROOT_PATH = '/trada'
export const TRADA_PUBLIC_ROOT_WITH_SLASH = `${TRADA_PUBLIC_ROOT_PATH}/`

export const TRADA_LOGIN_PATH = `${TRADA_PUBLIC_ROOT_PATH}/login`
export const TRADA_ACCOUNT_CENTER_PATH = `${TRADA_PUBLIC_ROOT_PATH}/account-center`

export const TRADA_DEPLOY_BASE_PATHS = appRecord((app) => app.publicBasePath)
export const TRADA_API_BASE_PATHS = appRecord((app) => app.apiBasePath)

export function withoutTrailingSlash(path: string) {
  return path.replace(/\/$/, '')
}

export function tradaLoginRedirectPath(nextPath = TRADA_PUBLIC_ROOT_WITH_SLASH) {
  return `${TRADA_LOGIN_PATH}?next=${encodeURIComponent(nextPath)}`
}

export function tradaAuthRecoveryPath(appKey: RuntimeAppKey, status: number) {
  return status === 401 ? tradaLoginRedirectPath(TRADA_DEPLOY_BASE_PATHS[appKey]) : TRADA_DEPLOY_BASE_PATHS[appKey]
}

export const TRADA_INTERNAL_PLATFORM_PATH = '/internal/platform'

export function localHttpOrigin(port: number) {
  return `http://127.0.0.1:${port}`
}

export function defaultViteApiProxyTarget(appKey: RuntimeAppKey) {
  return localHttpOrigin(TRADA_LOCAL_PORTS[appKey])
}

export function defaultFrontendDevOrigin(appKey: RuntimeAppKey) {
  return localHttpOrigin(TRADA_FRONTEND_DEV_PORTS[appKey])
}

export function defaultModuleInternalBaseUrl(moduleKey: ModuleKey) {
  return `${defaultViteApiProxyTarget(moduleKey)}${TRADA_INTERNAL_PLATFORM_PATH}`
}
