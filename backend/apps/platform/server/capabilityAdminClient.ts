import { DEFAULT_MODULE_HTTP_TIMEOUT_MS } from '@trada/shared/moduleAccess'
import { defaultModuleInternalBaseUrl } from '@trada/shared/runtimeTopology'
import { ModuleAdminHttpError, requestJsonWithTimeout } from './moduleAdminClient.js'

export const CAPABILITY_APPS = ['folio', 'expenses', 'calculator', 'buttercheck', 'label'] as const
export type CapabilityApp = typeof CAPABILITY_APPS[number]
export interface CapabilityState {
  catalog: Array<{ key: string; label: string; group: string; requires?: string[]; adminOnly?: boolean }>
  defaultPermissionKeys: string[]
  effectivePermissionKeys: string[]
  deniedKeys: string[]
  version: number
  locked: boolean
}
export interface CapabilityAdminClient {
  get(app: CapabilityApp, authUserId: string, isPlatformAdmin: boolean): Promise<CapabilityState>
  set(app: CapabilityApp, authUserId: string, input: { deniedKeys: string[]; version: number; actorAuthUserId: string; targetIsPlatformAdmin: boolean }): Promise<CapabilityState>
}
export function isCapabilityApp(value: unknown): value is CapabilityApp {
  return typeof value === 'string' && (CAPABILITY_APPS as readonly string[]).includes(value)
}
function validateState(value: unknown): CapabilityState {
  if (!value || typeof value !== 'object') throw new ModuleAdminHttpError(502, '模块权限响应无效')
  const state = value as CapabilityState
  const strings = (input: unknown): input is string[] => Array.isArray(input) && input.every(key => typeof key === 'string') && new Set(input).size === input.length
  if (!Array.isArray(state.catalog) || state.catalog.some(item => !item || typeof item.key !== 'string' || typeof item.label !== 'string' || typeof item.group !== 'string' || item.requires !== undefined && !strings(item.requires) || item.adminOnly !== undefined && typeof item.adminOnly !== 'boolean') || !Number.isSafeInteger(state.version) || state.version < 0 || typeof state.locked !== 'boolean' || !strings(state.defaultPermissionKeys) || !strings(state.effectivePermissionKeys) || !strings(state.deniedKeys)) throw new ModuleAdminHttpError(502, '模块权限响应无效')
  const keys = state.catalog.map(item => item.key)
  if (new Set(keys).size !== keys.length || [...state.defaultPermissionKeys, ...state.effectivePermissionKeys, ...state.deniedKeys, ...state.catalog.flatMap(item => item.requires ?? [])].some(key => !keys.includes(key))) throw new ModuleAdminHttpError(502, '模块权限目录不一致')
  return state
}
export function createCapabilityAdminClient(options: { internalToken: string; baseUrls?: Partial<Record<CapabilityApp, string>> }): CapabilityAdminClient {
  const call = async (app: CapabilityApp, path: string, init?: RequestInit) => {
    const base = options.baseUrls?.[app] ?? defaultModuleInternalBaseUrl(app)
    return validateState(await requestJsonWithTimeout(base, options.internalToken, path, DEFAULT_MODULE_HTTP_TIMEOUT_MS, init))
  }
  return {
    get: (app, id, admin) => call(app, `/users/${encodeURIComponent(id)}/capabilities?targetIsPlatformAdmin=${admin}`),
    set: (app, id, input) => call(app, `/users/${encodeURIComponent(id)}/capabilities`, { method: 'PUT', body: JSON.stringify(input) }),
  }
}
