import { RAW_TRADA_APP_MANIFEST } from './appManifest.generated.js'

export type TradaAppKind = 'platform-host' | 'business-app' | 'shared-tool'
export type AppLifecycle = 'active' | 'retiring'

export interface AppWorkspace {
  workspace: string
  packageName: string
  sourceRoots: readonly string[]
}

export interface TradaAppManifestEntry<Key extends string = string> {
  key: Key
  technicalKey: string
  label: string
  chineseName: string
  kind: TradaAppKind
  lifecycle: AppLifecycle
  successorKey?: Key
  /** Lifecycle metadata never changes this value implicitly. */
  runtimeEnabled: boolean
  /** Whether PassAuth may currently issue the module grant. */
  grantable: boolean
  localPort: number
  publicBasePath: string
  apiBasePath: string
  frontend: AppWorkspace
  backend: AppWorkspace
}

export interface TradaAppManifest<Key extends string = string> {
  schemaVersion: 1
  apps: readonly TradaAppManifestEntry<Key>[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`App manifest ${field} must be a non-empty string`)
  }
  return value.trim()
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`App manifest ${field} must be a boolean`)
  }
  return value
}

function requiredPort(value: unknown, field: string): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 65_535) {
    throw new Error(`App manifest ${field} must be a valid TCP port`)
  }
  return value as number
}

function parseWorkspace(value: unknown, field: string): AppWorkspace {
  if (!isRecord(value) || !Array.isArray(value.sourceRoots) || value.sourceRoots.length === 0) {
    throw new Error(`App manifest ${field} must declare workspace, packageName, and sourceRoots`)
  }

  const sourceRoots = value.sourceRoots.map((sourceRoot, index) => {
    const normalized = requiredString(sourceRoot, `${field}.sourceRoots[${index}]`)
    if (normalized.includes('..') || normalized.startsWith('/')) {
      throw new Error(`App manifest ${field}.sourceRoots[${index}] must stay inside its workspace`)
    }
    return normalized
  })

  return {
    workspace: requiredString(value.workspace, `${field}.workspace`),
    packageName: requiredString(value.packageName, `${field}.packageName`),
    sourceRoots,
  }
}

function parseApp(value: unknown, index: number): TradaAppManifestEntry<string> {
  if (!isRecord(value)) {
    throw new Error(`App manifest apps[${index}] must be an object`)
  }

  const lifecycle = requiredString(value.lifecycle, `apps[${index}].lifecycle`)
  if (lifecycle !== 'active' && lifecycle !== 'retiring') {
    throw new Error(`App manifest apps[${index}].lifecycle must be active or retiring`)
  }

  const kind = requiredString(value.kind, `apps[${index}].kind`)
  if (kind !== 'platform-host' && kind !== 'business-app' && kind !== 'shared-tool') {
    throw new Error(`App manifest apps[${index}].kind is unsupported`)
  }

  const publicBasePath = requiredString(value.publicBasePath, `apps[${index}].publicBasePath`)
  const apiBasePath = requiredString(value.apiBasePath, `apps[${index}].apiBasePath`)
  if (!publicBasePath.startsWith('/') || !publicBasePath.endsWith('/')) {
    throw new Error(`App manifest apps[${index}].publicBasePath must be an absolute trailing-slash path`)
  }
  if (!apiBasePath.startsWith('/') || apiBasePath.endsWith('/')) {
    throw new Error(`App manifest apps[${index}].apiBasePath must be an absolute path without a trailing slash`)
  }

  const successorKey = value.successorKey === undefined
    ? undefined
    : requiredString(value.successorKey, `apps[${index}].successorKey`)
  if (lifecycle === 'retiring' && !successorKey) {
    throw new Error(`App manifest apps[${index}].successorKey is required while retiring`)
  }

  return {
    key: requiredString(value.key, `apps[${index}].key`),
    technicalKey: requiredString(value.technicalKey, `apps[${index}].technicalKey`),
    label: requiredString(value.label, `apps[${index}].label`),
    chineseName: requiredString(value.chineseName, `apps[${index}].chineseName`),
    kind,
    lifecycle,
    successorKey,
    runtimeEnabled: requiredBoolean(value.runtimeEnabled, `apps[${index}].runtimeEnabled`),
    grantable: requiredBoolean(value.grantable, `apps[${index}].grantable`),
    localPort: requiredPort(value.localPort, `apps[${index}].localPort`),
    publicBasePath,
    apiBasePath,
    frontend: parseWorkspace(value.frontend, `apps[${index}].frontend`),
    backend: parseWorkspace(value.backend, `apps[${index}].backend`),
  }
}

export function parseTradaAppManifest(value: unknown): TradaAppManifest<string> {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.apps)) {
    throw new Error('App manifest must contain schemaVersion 1 and an apps array')
  }

  const apps = value.apps.map(parseApp)
  const byKey = new Map<string, TradaAppManifestEntry<string>>()
  const technicalKeys = new Set<string>()
  const chineseNames = new Set<string>()
  const ports = new Set<number>()
  const packageNames = new Set<string>()
  const publicBasePaths = new Set<string>()
  const apiBasePaths = new Set<string>()
  const frontendWorkspaces = new Set<string>()
  const backendWorkspaces = new Set<string>()

  for (const app of apps) {
    if (
      byKey.has(app.key) ||
      technicalKeys.has(app.technicalKey) ||
      chineseNames.has(app.chineseName) ||
      ports.has(app.localPort) ||
      app.frontend.packageName === app.backend.packageName ||
      packageNames.has(app.frontend.packageName) ||
      packageNames.has(app.backend.packageName) ||
      publicBasePaths.has(app.publicBasePath) ||
      apiBasePaths.has(app.apiBasePath)
    ) {
      throw new Error(`App manifest has duplicate identity, packageName, path, or localPort for ${app.key}`)
    }
    if (frontendWorkspaces.has(app.frontend.workspace) || backendWorkspaces.has(app.backend.workspace)) {
      throw new Error(`App manifest has duplicate workspace ownership for ${app.key}`)
    }
    byKey.set(app.key, app)
    technicalKeys.add(app.technicalKey)
    chineseNames.add(app.chineseName)
    ports.add(app.localPort)
    packageNames.add(app.frontend.packageName)
    packageNames.add(app.backend.packageName)
    publicBasePaths.add(app.publicBasePath)
    apiBasePaths.add(app.apiBasePath)
    frontendWorkspaces.add(app.frontend.workspace)
    backendWorkspaces.add(app.backend.workspace)
  }

  for (const app of apps) {
    if (!app.successorKey) continue
    const successor = byKey.get(app.successorKey)
    if (!successor || successor.key === app.key || successor.lifecycle !== 'active') {
      throw new Error(`App manifest apps[${app.key}].successorKey must reference an active app`)
    }
  }

  return { schemaVersion: 1, apps }
}

parseTradaAppManifest(RAW_TRADA_APP_MANIFEST)

export const TRADA_APP_MANIFEST = RAW_TRADA_APP_MANIFEST.apps
export type TradaAppEntry = (typeof TRADA_APP_MANIFEST)[number]
export type AppKey = TradaAppEntry['key']
export type RuntimeEnabledAppEntry = Extract<TradaAppEntry, { readonly runtimeEnabled: true }>
export type RuntimeEnabledAppKey = RuntimeEnabledAppEntry['key']
export type GrantableAppEntry = Extract<TradaAppEntry, { readonly grantable: true }>
export type ModuleKey = GrantableAppEntry['key']

export const APP_KEYS = TRADA_APP_MANIFEST.map((app) => app.key) as readonly AppKey[]
export const RUNTIME_ENABLED_APPS = TRADA_APP_MANIFEST
  .filter((app): app is RuntimeEnabledAppEntry => app.runtimeEnabled)
export const MODULE_KEYS = TRADA_APP_MANIFEST
  .filter((app): app is GrantableAppEntry => app.grantable)
  .map((app) => app.key) as readonly ModuleKey[]

export function getTradaApp<Key extends AppKey>(key: Key): Extract<TradaAppEntry, { readonly key: Key }> {
  const app = TRADA_APP_MANIFEST.find((candidate) => candidate.key === key)
  if (!app) {
    throw new Error(`Unknown Trada app: ${key}`)
  }
  return app as Extract<TradaAppEntry, { readonly key: Key }>
}

export function parseModuleKey(value: string): ModuleKey | null {
  return (MODULE_KEYS as readonly string[]).includes(value) ? (value as ModuleKey) : null
}
