// @vitest-environment node
import { describe, expect, expectTypeOf, it } from 'vitest'

import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '../src/appManifest.ts'
import {
  APP_RELEASE_VERSIONS,
  getAppReleaseVersion,
  isReleaseVersion,
  TRADA_RELEASE_VERSION,
} from '../src/releaseVersions.ts'

describe('release versions', () => {
  it('uses calendar dates for Trada and every runtime-enabled App', () => {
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

  it('rejects non-calendar version strings', () => {
    expect(isReleaseVersion('1.0.0')).toBe(false)
    expect(isReleaseVersion('2026-09-02')).toBe(false)
    expect(isReleaseVersion('2026.09.31')).toBe(false)
    expect(isReleaseVersion('2026.13.01')).toBe(false)
  })

  it('falls back to the Trada version for Apps that are not yet runtime-enabled', () => {
    expect(getAppReleaseVersion('scaffold-preview')).toBe(TRADA_RELEASE_VERSION)
  })
})
