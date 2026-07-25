// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  MODULE_KEYS,
  RUNTIME_ENABLED_APPS,
  TRADA_APP_MANIFEST,
  parseTradaAppManifest,
  type ModuleKey,
  type RuntimeEnabledAppKey,
  type TradaAppEntry,
} from '../src/appManifest.ts'
import {
  TRADA_MODULE_KEY_DTOS,
  type TradaModuleKeyDto,
} from '../../contracts/src/appManifest.generated.ts'
import {
  SHARED_TOOL_KEYS,
  type SharedToolKey,
} from '../src/runtimeTopology.ts'

describe('Trada app manifest', () => {
  it('derives app and grant keys from the JSON source of truth', async () => {
    const manifest = JSON.parse(await readFile(
      fileURLToPath(new URL('../src/app-manifest.json', import.meta.url)),
      'utf8',
    )) as { apps: Array<{ key: string; grantable: boolean }> }

    expect(TRADA_APP_MANIFEST.map((app) => app.key)).toEqual(manifest.apps.map((app) => app.key))
    expect(MODULE_KEYS).toEqual(manifest.apps.filter((app) => app.grantable).map((app) => app.key))
    expect(TRADA_MODULE_KEY_DTOS).toEqual(MODULE_KEYS)
    expect(RUNTIME_ENABLED_APPS.map((app) => app.key)).toEqual(
      manifest.apps.filter((app) => app.runtimeEnabled).map((app) => app.key),
    )
    expectTypeOf<TradaModuleKeyDto>().toEqualTypeOf<ModuleKey>()
    expectTypeOf<RuntimeEnabledAppKey>().toEqualTypeOf<
      Extract<TradaAppEntry, { readonly runtimeEnabled: true }>['key']
    >()
  })

  it('derives shared-tool runtime keys and types from manifest entry kind', async () => {
    expect(SHARED_TOOL_KEYS).toEqual(
      TRADA_APP_MANIFEST.filter((app) => app.kind === 'shared-tool').map((app) => app.key),
    )
    expectTypeOf<SharedToolKey>().toEqualTypeOf<
      Extract<TradaAppEntry, { readonly kind: 'shared-tool' }>['key']
    >()

    const topologySource = await readFile(
      fileURLToPath(new URL('../src/runtimeTopology.ts', import.meta.url)),
      'utf8',
    )
    expect(topologySource).not.toContain('fapiaorule')
  })

  it('keeps the retired Fapiao app out of runtime and grant metadata', () => {
    expect(TRADA_APP_MANIFEST.some((app) => app.key === 'fapiaorule')).toBe(false)
    expect((MODULE_KEYS as readonly string[]).includes('fapiaorule')).toBe(false)
  })

  it('requires a retiring app to name an active successor while preserving runtime metadata', () => {
    expect(() => parseTradaAppManifest({
      schemaVersion: 1,
      apps: [
        {
          key: 'passauth',
          technicalKey: 'passauth',
          label: 'PassAuth',
          kind: 'platform-host',
          lifecycle: 'active',
          runtimeEnabled: true,
          grantable: false,
          localPort: 5176,
          publicBasePath: '/trada/passauth/',
          apiBasePath: '/trada/passauth/api',
          frontend: { workspace: 'frontend/apps/platform', packageName: '@trada/platform-web', sourceRoots: ['src'] },
          backend: { workspace: 'backend/apps/platform', packageName: '@trada/platform-api', sourceRoots: ['server'] },
        },
        {
          key: 'legacy-tool',
          technicalKey: 'legacy-tool',
          label: 'Legacy Tool',
          kind: 'shared-tool',
          lifecycle: 'retiring',
          runtimeEnabled: false,
          grantable: true,
          localPort: 8793,
          publicBasePath: '/trada/legacy-tool/',
          apiBasePath: '/trada/legacy-tool/api',
          frontend: { workspace: 'frontend/apps/legacy-tool', packageName: '@trada/legacy-tool-web', sourceRoots: ['src'] },
          backend: { workspace: 'backend/apps/legacy-tool', packageName: '@trada/legacy-tool-api', sourceRoots: ['server'] },
        },
      ],
    })).toThrow(/successorKey/)
  })

  it.each([
    ['packageName', (manifest: Record<string, any>) => { manifest.apps[1].frontend.packageName = manifest.apps[0].frontend.packageName }],
    ['publicBasePath', (manifest: Record<string, any>) => { manifest.apps[1].publicBasePath = manifest.apps[0].publicBasePath }],
    ['apiBasePath', (manifest: Record<string, any>) => { manifest.apps[1].apiBasePath = manifest.apps[0].apiBasePath }],
  ])('rejects duplicate %s ownership', (_field, mutate) => {
    const manifest = JSON.parse(JSON.stringify({ schemaVersion: 1, apps: TRADA_APP_MANIFEST }))
    mutate(manifest)
    expect(() => parseTradaAppManifest(manifest)).toThrow(/duplicate/)
  })
})
