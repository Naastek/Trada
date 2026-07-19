import type { ModuleKey } from './moduleAccess'

export const SHARED_TOOL_KEYS = ['fapiaorule'] as const
export type SharedToolKey = (typeof SHARED_TOOL_KEYS)[number]
export type RuntimeAppKey = ModuleKey | SharedToolKey | 'passauth'

export const TRADA_LOCAL_PORTS = {
  formdesk: 8791,
  stoka: 3000,
  seal: 8792,
  fapiaorule: 8793,
  expenses: 8794,
  passauth: 5176,
} as const satisfies Record<RuntimeAppKey, number>

export const TRADA_PUBLIC_ROOT_PATH = '/trada'
export const TRADA_PUBLIC_ROOT_WITH_SLASH = `${TRADA_PUBLIC_ROOT_PATH}/`

export const TRADA_LOGIN_PATH = `${TRADA_PUBLIC_ROOT_PATH}/login`
export const TRADA_ACCOUNT_CENTER_PATH = `${TRADA_PUBLIC_ROOT_PATH}/account-center`

export const TRADA_DEPLOY_BASE_PATHS = {
  formdesk: `${TRADA_PUBLIC_ROOT_PATH}/formdesk/`,
  stoka: `${TRADA_PUBLIC_ROOT_PATH}/stoka/`,
  seal: `${TRADA_PUBLIC_ROOT_PATH}/seal/`,
  fapiaorule: `${TRADA_PUBLIC_ROOT_PATH}/fapiao/`,
  expenses: `${TRADA_PUBLIC_ROOT_PATH}/expenses/`,
  passauth: `${TRADA_PUBLIC_ROOT_PATH}/passauth/`,
} as const satisfies Record<RuntimeAppKey, string>

export const TRADA_API_BASE_PATHS = {
  formdesk: `${TRADA_PUBLIC_ROOT_PATH}/formdesk/api`,
  stoka: `${TRADA_PUBLIC_ROOT_PATH}/stoka/api`,
  seal: `${TRADA_PUBLIC_ROOT_PATH}/seal/api`,
  fapiaorule: `${TRADA_PUBLIC_ROOT_PATH}/fapiao/api`,
  expenses: `${TRADA_PUBLIC_ROOT_PATH}/expenses/api`,
  passauth: `${TRADA_PUBLIC_ROOT_PATH}/passauth/api`,
} as const satisfies Record<RuntimeAppKey, string>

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

export function defaultModuleInternalBaseUrl(moduleKey: ModuleKey) {
  return `${defaultViteApiProxyTarget(moduleKey)}${TRADA_INTERNAL_PLATFORM_PATH}`
}
