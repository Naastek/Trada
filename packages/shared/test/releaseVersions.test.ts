// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '../src/appManifest.ts'
import {
  APP_RELEASE_VERSIONS,
  compareReleaseVersions,
  formatAppReleaseVersionLabel,
  formatTradaReleaseVersionLabel,
  getAppReleaseVersion,
  getReleaseVersionState,
  isReleaseVersion,
  TRADA_RELEASE_VERSION,
  type ReleaseVersionState,
} from '../src/releaseVersions.ts'

const snapshotPath = join(dirname(fileURLToPath(import.meta.url)), 'releaseVersionSnapshot.json')

function canonicalReleaseVersionState(state: ReleaseVersionState) {
  return {
    trada: state.trada,
    apps: Object.fromEntries(
      Object.entries(state.apps).sort(([left], [right]) => left.localeCompare(right)),
    ),
  }
}

describe('release versions', () => {
  it('uses semver for Trada and every runtime-enabled App', () => {
    expect(isReleaseVersion(TRADA_RELEASE_VERSION)).toBe(true)
    expect(Object.keys(APP_RELEASE_VERSIONS).sort()).toEqual(
      RUNTIME_ENABLED_APPS.map((app) => app.key).sort(),
    )
    for (const app of RUNTIME_ENABLED_APPS) {
      expect(isReleaseVersion(APP_RELEASE_VERSIONS[app.key])).toBe(true)
      expect(getAppReleaseVersion(app.key)).toBe(APP_RELEASE_VERSIONS[app.key])
    }
    expectTypeOf<keyof typeof APP_RELEASE_VERSIONS>().toEqualTypeOf<RuntimeEnabledAppKey>()
  })

  it('rejects non-semver version strings', () => {
    expect(isReleaseVersion('2026.09.02')).toBe(false)
    expect(isReleaseVersion('v1.0.0')).toBe(false)
    expect(isReleaseVersion('1.0')).toBe(false)
    expect(isReleaseVersion('01.0.0')).toBe(false)
    expect(isReleaseVersion('1.0.0-beta')).toBe(false)
  })

  it('formats app sub-versions and the Trada platform version for display', () => {
    expect(formatAppReleaseVersionLabel('1.2.3')).toBe('v1.2.3')
    expect(formatTradaReleaseVersionLabel('1.2.3')).toBe('Trada v1.2.3')
    expect(formatTradaReleaseVersionLabel()).toBe(`Trada v${TRADA_RELEASE_VERSION}`)
  })

  it('compares semver tuples numerically', () => {
    expect(compareReleaseVersions('1.0.1', '1.0.0')).toBe(1)
    expect(compareReleaseVersions('1.1.0', '1.0.9')).toBe(1)
    expect(compareReleaseVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareReleaseVersions('1.0.0', '2.0.0')).toBe(-1)
  })

  it('falls back to the Trada version for Apps that are not yet runtime-enabled', () => {
    expect(getAppReleaseVersion('scaffold-preview')).toBe(TRADA_RELEASE_VERSION)
  })

  it('raises the Trada platform version whenever any app sub-version changes', () => {
    const current = canonicalReleaseVersionState(getReleaseVersionState())
    const snapshot = canonicalReleaseVersionState(
      JSON.parse(readFileSync(snapshotPath, 'utf8')) as ReleaseVersionState,
    )
    const appsChanged = JSON.stringify(current.apps) !== JSON.stringify(snapshot.apps)

    if (appsChanged) {
      expect(
        compareReleaseVersions(current.trada, snapshot.trada),
        'Bump TRADA_RELEASE_VERSION whenever any APP_RELEASE_VERSIONS entry changes, then update packages/shared/test/releaseVersionSnapshot.json',
      ).toBeGreaterThan(0)
    }

    expect(current).toEqual(snapshot)
  })
})
