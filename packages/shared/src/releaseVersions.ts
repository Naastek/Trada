import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from './appManifest.js'

/** Date-style CalVer shown in the desktop sidebar. Bump the matching app (or Trada) on a user-visible release. */
export const RELEASE_VERSION_PATTERN = /^(\d{4})\.(\d{2})\.(\d{2})$/

export const TRADA_RELEASE_VERSION = '2026.09.02'

export const APP_RELEASE_VERSIONS = {
  passauth: '2026.09.02',
  formdesk: '2026.09.02',
  stoka: '2026.09.02',
  seal: '2026.09.02',
  expenses: '2026.09.02',
  richer: '2026.09.02',
  calculator: '2026.09.02',
} as const satisfies Record<RuntimeEnabledAppKey, string>

export function isReleaseVersion(value: string): boolean {
  const match = RELEASE_VERSION_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
}

export function getAppReleaseVersion(key: string): string {
  const runtimeApp = RUNTIME_ENABLED_APPS.find((app) => app.key === key)
  if (!runtimeApp) return TRADA_RELEASE_VERSION
  return APP_RELEASE_VERSIONS[runtimeApp.key]
}
