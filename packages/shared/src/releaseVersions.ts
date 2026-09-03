import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from './appManifest.js'

/** Semver shown as `vX.Y.Z`. Bump the changed App, then raise Trada in the same change.
 *  Also update packages/shared/test/releaseVersionSnapshot.json and the launcher HTML. */
export const RELEASE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export type ReleaseVersionTuple = readonly [major: number, minor: number, patch: number]

export const TRADA_RELEASE_VERSION = '1.0.0'

export const APP_RELEASE_VERSIONS = {
  passauth: '1.0.0',
  formdesk: '1.0.0',
  stoka: '1.0.0',
  seal: '1.0.0',
  expenses: '1.0.0',
  richer: '1.0.0',
  calculator: '1.0.0',
} as const satisfies Record<RuntimeEnabledAppKey, string>

export type ReleaseVersionState = {
  trada: string
  apps: Record<RuntimeEnabledAppKey, string>
}

export function parseReleaseVersion(value: string): ReleaseVersionTuple | null {
  const match = RELEASE_VERSION_PATTERN.exec(value)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function isReleaseVersion(value: string): boolean {
  return parseReleaseVersion(value) !== null
}

export function compareReleaseVersions(left: string, right: string): number {
  const leftParts = parseReleaseVersion(left)
  const rightParts = parseReleaseVersion(right)
  if (!leftParts || !rightParts) {
    throw new Error(`Invalid release version comparison: ${left} vs ${right}`)
  }

  if (leftParts[0] !== rightParts[0]) return leftParts[0] < rightParts[0] ? -1 : 1
  if (leftParts[1] !== rightParts[1]) return leftParts[1] < rightParts[1] ? -1 : 1
  if (leftParts[2] !== rightParts[2]) return leftParts[2] < rightParts[2] ? -1 : 1
  return 0
}

export function formatAppReleaseVersionLabel(version: string): string {
  return `v${version}`
}

export function formatTradaReleaseVersionLabel(version: string = TRADA_RELEASE_VERSION): string {
  return `Trada ${formatAppReleaseVersionLabel(version)}`
}

export function getAppReleaseVersion(key: string): string {
  const runtimeApp = RUNTIME_ENABLED_APPS.find((app) => app.key === key)
  if (!runtimeApp) return TRADA_RELEASE_VERSION
  return APP_RELEASE_VERSIONS[runtimeApp.key]
}

export function getReleaseVersionState(): ReleaseVersionState {
  return {
    trada: TRADA_RELEASE_VERSION,
    apps: { ...APP_RELEASE_VERSIONS },
  }
}
