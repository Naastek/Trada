import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from './appManifest.js'

export const RELEASE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
export type ReleaseVersionTuple = readonly [major: number, minor: number, patch: number]
export type ReleaseSourceMetadata = {
  kind: 'git' | 'development' | 'fallback'
  commit: string
  shortCommit: string
  committedAt: string
  dirty: boolean
  workingTreeHash: string | null
}
export type AppReleaseMetadata = { version: string; lastChangedCommit: string; lastChangedAt: string }
export type ReleaseMetadata = {
  schemaVersion: 1
  generatedAt: string
  source: ReleaseSourceMetadata
  trada: { version: string }
  apps: Record<RuntimeEnabledAppKey, AppReleaseMetadata>
  integrity: string
}
export type ReleaseVersionState = { trada: string; apps: Record<RuntimeEnabledAppKey, string> }
export type AppReleaseIdentity = {
  schemaVersion: 1
  source: ReleaseSourceMetadata
  trada: { version: string }
  app: AppReleaseMetadata & { key: RuntimeEnabledAppKey }
}
export type ReleaseUpdateKind = 'feature' | 'patch'
export interface AppReleaseUpdate {
  appKey: RuntimeEnabledAppKey
  currentVersion: string
  nextVersion: string
  updateKind: ReleaseUpdateKind
  nextCommit: string
  sourceCommit: string
}

declare const __TRADA_RELEASE_METADATA__: unknown

const BASELINE_COMMIT = '886600e7243894437a6b2cbc080b1eba7722c09a'
const BASELINE_COMMITTED_AT = '2026-09-06T11:29:56+08:00'
const BASELINE_VERSION = '1.0.0'
const FALLBACK_RELEASE_METADATA: ReleaseMetadata = {
  schemaVersion: 1,
  generatedAt: BASELINE_COMMITTED_AT,
  source: { kind: 'fallback', commit: BASELINE_COMMIT, shortCommit: BASELINE_COMMIT.slice(0, 8),
    committedAt: BASELINE_COMMITTED_AT, dirty: false, workingTreeHash: null },
  trada: { version: BASELINE_VERSION },
  apps: Object.fromEntries(RUNTIME_ENABLED_APPS.map((app) => [app.key, {
    version: BASELINE_VERSION, lastChangedCommit: BASELINE_COMMIT, lastChangedAt: BASELINE_COMMITTED_AT,
  }])) as Record<RuntimeEnabledAppKey, AppReleaseMetadata>,
  integrity: 'fallback-only',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function parseReleaseVersion(value: string): ReleaseVersionTuple | null {
  const match = RELEASE_VERSION_PATTERN.exec(value)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}
export function isReleaseVersion(value: string): boolean { return parseReleaseVersion(value) !== null }

export function parseReleaseMetadata(value: unknown): ReleaseMetadata {
  if (!isRecord(value) || value.schemaVersion !== 1 || !isRecord(value.source)) {
    throw new Error('Release metadata must use schema version 1')
  }
  if (typeof value.source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(value.source.commit) ||
    typeof value.source.shortCommit !== 'string' || typeof value.source.committedAt !== 'string' ||
    typeof value.source.dirty !== 'boolean' || !['git', 'development', 'fallback'].includes(String(value.source.kind))) {
    throw new Error('Release metadata source is invalid')
  }
  if (!isRecord(value.trada) || typeof value.trada.version !== 'string' || !isReleaseVersion(value.trada.version)) {
    throw new Error('Release metadata Trada version is invalid')
  }
  if (!isRecord(value.apps)) throw new Error('Release metadata Apps are missing')
  const expectedAppKeys = RUNTIME_ENABLED_APPS.map((app) => app.key).sort()
  if (Object.keys(value.apps).sort().join('\0') !== expectedAppKeys.join('\0')) {
    throw new Error('Release metadata App keys do not match runtime-enabled Apps')
  }
  for (const appKey of expectedAppKeys) {
    const app = value.apps[appKey]
    if (!isRecord(app) || typeof app.version !== 'string' || !isReleaseVersion(app.version) ||
      typeof app.lastChangedCommit !== 'string' || typeof app.lastChangedAt !== 'string') {
      throw new Error(`Release metadata for ${appKey} is invalid`)
    }
  }
  if (typeof value.generatedAt !== 'string' || typeof value.integrity !== 'string') {
    throw new Error('Release metadata generatedAt or integrity is invalid')
  }
  return value as ReleaseMetadata
}

const injected = typeof __TRADA_RELEASE_METADATA__ === 'undefined' ? undefined : __TRADA_RELEASE_METADATA__
export const RELEASE_METADATA = injected === undefined ? FALLBACK_RELEASE_METADATA : parseReleaseMetadata(injected)
export const RELEASE_METADATA_SOURCE_IS_FALLBACK = RELEASE_METADATA.source.kind === 'fallback'
export const TRADA_RELEASE_VERSION = RELEASE_METADATA.trada.version
export const APP_RELEASE_VERSIONS = Object.fromEntries(
  RUNTIME_ENABLED_APPS.map((app) => [app.key, RELEASE_METADATA.apps[app.key].version]),
) as Readonly<Record<RuntimeEnabledAppKey, string>>

export function compareReleaseVersions(left: string, right: string): number {
  const leftParts = parseReleaseVersion(left)
  const rightParts = parseReleaseVersion(right)
  if (!leftParts || !rightParts) throw new Error(`Invalid release version comparison: ${left} vs ${right}`)
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] < rightParts[index] ? -1 : 1
  }
  return 0
}
export function formatAppReleaseVersionLabel(version: string): string { return `v${version}` }
export function formatTradaReleaseVersionLabel(version: string = TRADA_RELEASE_VERSION): string {
  return `Trada ${formatAppReleaseVersionLabel(version)}`
}
export function getAppReleaseVersion(key: string): string {
  const app = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === key)
  return app ? APP_RELEASE_VERSIONS[app.key] : TRADA_RELEASE_VERSION
}
export function getAppReleaseMetadata(key: string): AppReleaseMetadata {
  const app = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === key)
  return app ? RELEASE_METADATA.apps[app.key] : { version: TRADA_RELEASE_VERSION,
    lastChangedCommit: RELEASE_METADATA.source.commit, lastChangedAt: RELEASE_METADATA.source.committedAt }
}
export function getReleaseVersionState(): ReleaseVersionState {
  return { trada: TRADA_RELEASE_VERSION, apps: { ...APP_RELEASE_VERSIONS } }
}

function isValidReleaseSource(value: unknown): value is ReleaseSourceMetadata {
  return isRecord(value) &&
    typeof value.commit === 'string' && /^[0-9a-f]{40}$/.test(value.commit) &&
    typeof value.shortCommit === 'string' &&
    typeof value.committedAt === 'string' &&
    typeof value.dirty === 'boolean' &&
    ['git', 'development', 'fallback'].includes(String(value.kind))
}

/** Parse a single app's public `release-metadata.json` payload safely without throwing. */
export function parseAppReleaseIdentity(
  value: unknown,
  expectedAppKey?: RuntimeEnabledAppKey,
): AppReleaseIdentity | null {
  if (!isRecord(value) || value.schemaVersion !== 1 || !isValidReleaseSource(value.source)) {
    return null
  }
  if (!isRecord(value.trada) || typeof value.trada.version !== 'string' || !isReleaseVersion(value.trada.version)) {
    return null
  }
  if (!isRecord(value.app) || typeof value.app.key !== 'string') {
    return null
  }
  const app = value.app
  const appEntry = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === app.key)
  if (!appEntry || (expectedAppKey && appEntry.key !== expectedAppKey)) {
    return null
  }
  if (
    typeof app.version !== 'string' ||
    !isReleaseVersion(app.version) ||
    typeof app.lastChangedCommit !== 'string' ||
    typeof app.lastChangedAt !== 'string'
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    source: value.source,
    trada: { version: value.trada.version },
    app: {
      key: appEntry.key,
      version: app.version,
      lastChangedCommit: app.lastChangedCommit,
      lastChangedAt: app.lastChangedAt,
    },
  }
}

/** Compare the running app identity against a fetched `release-metadata.json` for the same sub-app. */
export function classifyAppReleaseUpdate(
  local: {
    appKey: RuntimeEnabledAppKey
    version: string
    lastChangedCommit?: string
    sourceDirty?: boolean
    sourceKind?: ReleaseSourceMetadata['kind']
  },
  remote: AppReleaseIdentity,
): AppReleaseUpdate | null {
  if (remote.app.key !== local.appKey) return null
  const localTuple = parseReleaseVersion(local.version)
  const remoteTuple = parseReleaseVersion(remote.app.version)
  if (!localTuple || !remoteTuple) return null

  const comparison = compareReleaseVersions(remote.app.version, local.version)
  if (comparison > 0) {
    const updateKind: ReleaseUpdateKind =
      remoteTuple[0] > localTuple[0] || remoteTuple[1] > localTuple[1] ? 'feature' : 'patch'
    return {
      appKey: local.appKey,
      currentVersion: local.version,
      nextVersion: remote.app.version,
      updateKind,
      nextCommit: remote.app.lastChangedCommit,
      sourceCommit: remote.source.commit,
    }
  }

  if (
    comparison === 0 &&
    local.sourceKind === 'git' &&
    !local.sourceDirty &&
    !remote.source.dirty &&
    local.lastChangedCommit &&
    remote.app.lastChangedCommit !== local.lastChangedCommit
  ) {
    return {
      appKey: local.appKey,
      currentVersion: local.version,
      nextVersion: remote.app.version,
      updateKind: 'patch',
      nextCommit: remote.app.lastChangedCommit,
      sourceCommit: remote.source.commit,
    }
  }

  return null
}

/** Resolve the uncached `release-metadata.json` URL for the active sub-app across Nginx and standalone deployments. */
export function resolveAppReleaseMetadataUrl(appKey: RuntimeEnabledAppKey, pathname?: string): string {
  const currentPath = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '')
  const app = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === appKey)
  if (app && (currentPath.startsWith('/trada/') || currentPath === '/trada')) {
    return `${app.publicBasePath}release-metadata.json`
  }
  return '/release-metadata.json'
}

export async function probeAppReleaseUpdate({
  appKey,
  currentVersion,
  lastChangedCommit = getAppReleaseMetadata(appKey).lastChangedCommit,
  sourceDirty = RELEASE_METADATA.source.dirty,
  sourceKind = RELEASE_METADATA.source.kind,
  signal,
  fetchImpl,
  pathname,
}: {
  appKey: RuntimeEnabledAppKey
  currentVersion: string
  lastChangedCommit?: string
  sourceDirty?: boolean
  sourceKind?: ReleaseSourceMetadata['kind']
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  pathname?: string
}): Promise<AppReleaseUpdate | null> {
  const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
  if (!fetcher) return null
  const url = resolveAppReleaseMetadataUrl(appKey, pathname)
  try {
    const response = await fetcher(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) return null
    const payload = await response.json()
    const identity = parseAppReleaseIdentity(payload, appKey)
    if (!identity) return null
    return classifyAppReleaseUpdate(
      { appKey, version: currentVersion, lastChangedCommit, sourceDirty, sourceKind },
      identity,
    )
  } catch {
    return null
  }
}
