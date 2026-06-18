import type { ModuleKey } from './moduleAccess'

export type RuntimeAppKey = ModuleKey | 'passauth'

export const TRADA_LOCAL_PORTS = {
  formdesk: 8791,
  stoka: 3000,
  seal: 8792,
  passauth: 5176,
} as const satisfies Record<RuntimeAppKey, number>

export const TRADA_DEPLOY_BASE_PATHS = {
  formdesk: '/formdesk/',
  stoka: '/stoka/',
  seal: '/seal/',
  passauth: '/passauth/',
} as const satisfies Record<RuntimeAppKey, string>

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
