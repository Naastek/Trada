import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_ENABLED_APPS, TRADA_APP_MANIFEST } from '@trada/shared/appManifest'
import {
  TRADA_APP_SWITCH_OPTIONS,
  buildTradaAppSwitchOptions,
} from '@trada/ui/appSwitch'
import {
  LOGIN_APP_DESTINATIONS,
  canonicalOverviewPath,
  isLegacyOverviewNextPath,
  loginDestinationLaunchUrl,
  nextPathLabel,
  resolvePostLoginDestination,
  safeNextPath,
} from './loginNextPath'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('login destination paths', () => {
  it('keeps the App switch and safe-next allowlist equal to runtime-enabled manifest Apps', () => {
    expect(TRADA_APP_SWITCH_OPTIONS.map((option) => option.key)).toEqual([
      'formdesk',
      'calculator',
      'label',
      'expenses',
      'seal',
      'stoka',
      'pacta',
      'richer',
      'folio',
      'passauth',
    ])
    expect([...TRADA_APP_SWITCH_OPTIONS.map((option) => option.key)].sort()).toEqual(
      [...RUNTIME_ENABLED_APPS.map((app) => app.key)].sort(),
    )

    for (const app of RUNTIME_ENABLED_APPS) {
      const option = TRADA_APP_SWITCH_OPTIONS.find((candidate) => candidate.key === app.key)
      expect(option).toMatchObject({ label: app.label, href: app.publicBasePath })
      expect(safeNextPath(app.publicBasePath)).toBe(app.publicBasePath)
    }

    const disabledScaffold = {
      ...TRADA_APP_MANIFEST.find((app) => app.key === 'expenses')!,
      key: 'disabled-scaffold',
      technicalKey: 'disabled-scaffold',
      label: 'Disabled Scaffold',
      runtimeEnabled: false,
      grantable: false,
      publicBasePath: '/trada/disabled-scaffold/',
      apiBasePath: '/trada/disabled-scaffold/api',
    }
    const optionsWithDisabledScaffold = buildTradaAppSwitchOptions([
      ...TRADA_APP_MANIFEST,
      disabledScaffold,
    ])
    expect(optionsWithDisabledScaffold.map((option) => String(option.key))).not.toContain(disabledScaffold.key)
    expect(safeNextPath(disabledScaffold.publicBasePath)).toBeNull()
  })

  it('accepts every app shown in the login destination selector', () => {
    for (const destination of LOGIN_APP_DESTINATIONS) {
      expect(safeNextPath(destination.path), destination.label).toBe(destination.path)
    }

    expect(nextPathLabel('/trada/expenses/')).toBe('Expenses')
  })

  it('launches a selected Expenses destination through its configured dev origin', () => {
    vi.stubEnv('VITE_EXPENSES_WEB_ORIGIN', 'http://127.0.0.1:5179/')

    const selectedDestination = safeNextPath('/trada/expenses/?view=rules')

    expect(selectedDestination).toBe('/trada/expenses/?view=rules')
    expect(loginDestinationLaunchUrl(selectedDestination!)).toBe('http://127.0.0.1:5179/?view=rules')
  })

  it('launches a selected Richer destination through its configured dev origin', () => {
    vi.stubEnv('VITE_RICHER_WEB_ORIGIN', 'http://127.0.0.1:5180/')

    const selectedDestination = safeNextPath('/trada/richer/?view=deals')

    expect(selectedDestination).toBe('/trada/richer/?view=deals')
    expect(loginDestinationLaunchUrl(selectedDestination!)).toBe('http://127.0.0.1:5180/?view=deals')
  })

  it('resolves post-login destinations by origin with /trada/ overview fallback for unauthorized apps', () => {
    const operator = {
      status: 'active' as const,
      isPlatformAdmin: false,
      grants: [{ accountId: 'u1', moduleKey: 'formdesk' as const, enabled: true }],
    }

    expect(isLegacyOverviewNextPath('/trada/passauth/?view=overview&flow=plan-order-seal')).toBe(true)
    expect(canonicalOverviewPath('/trada/passauth/?view=overview#top')).toBe('/trada/#top')
    expect(canonicalOverviewPath('/trada/?view=workflow&flow=global&lens=sales&node=G7&from=pacta')).toBe(
      '/trada/?view=workflow&lens=sales&node=G7&from=pacta',
    )
    expect(canonicalOverviewPath('/trada/?view=workflow&flow=cost_alloc&lens=finance&node=E3&from=pacta')).toBe(
      '/trada/?view=workflow&flow=cost_alloc&lens=finance&node=E3&from=pacta',
    )
    expect(canonicalOverviewPath('/trada/?view=workflow&flow=plan_supply&node=P5')).toBe(
      '/trada/?view=workflow&flow=plan_supply&node=P5',
    )
    expect(canonicalOverviewPath('/trada/?view=workflow&flow=invalid&node=E3')).toBe('/trada/?view=workflow')
    // Legacy stream smooth maps to flow, and legacy N8 maps to G7 on global flow
    expect(canonicalOverviewPath('/trada/?view=workflow&lens=sales&stream=cost_alloc&from=pacta')).toBe(
      '/trada/?view=workflow&flow=cost_alloc&lens=sales&from=pacta',
    )
    expect(canonicalOverviewPath('/trada/?view=workflow&node=N8&from=pacta')).toBe(
      '/trada/?view=workflow&node=G7&from=pacta',
    )
    expect(canonicalOverviewPath('/trada/?view=workflow&from=https://evil.example')).toBe('/trada/?view=workflow')
    expect(canonicalOverviewPath('/trada/?mode=sandbox&topic=3&from=pacta')).toBe('/trada/?view=workflow&node=G7&from=pacta')
    expect(canonicalOverviewPath('/trada/?mode=sandbox&topic=3&from=https://evil.example')).toBe('/trada/?view=workflow&node=G7')
    expect(resolvePostLoginDestination(operator, '/trada/?mode=sandbox&topic=5&from=richer')).toEqual({
      kind: 'overview',
      url: '/trada/?view=workflow&node=G10&from=richer',
    })
    expect(resolvePostLoginDestination(operator, '/trada/?view=workflow&flow=dispatch_receipt&node=D2')).toEqual({
      kind: 'overview',
      url: '/trada/?view=workflow&flow=dispatch_receipt&node=D2',
    })

    expect(resolvePostLoginDestination(operator, null, { pathname: '/trada/login', search: '', hash: '' })).toEqual({
      kind: 'overview',
      url: '/trada/',
    })
    expect(resolvePostLoginDestination(operator, '/trada/', { pathname: '/trada/login', search: '?next=/trada/', hash: '' })).toEqual({
      kind: 'overview',
      url: '/trada/',
    })
    expect(resolvePostLoginDestination(operator, '/trada/passauth/?view=overview')).toEqual({
      kind: 'overview',
      url: '/trada/',
    })
    expect(resolvePostLoginDestination(operator, '/trada/formdesk/?view=orders')).toEqual({
      kind: 'external',
      url: '/trada/formdesk/?view=orders',
    })
    expect(resolvePostLoginDestination(operator, '/trada/stoka/?view=inventory')).toEqual({
      kind: 'overview',
      url: '/trada/',
    })
    expect(resolvePostLoginDestination(operator, '/trada/passauth/?view=users')).toEqual({
      kind: 'passauth',
      url: '/trada/passauth/?view=users',
    })
    expect(resolvePostLoginDestination(operator, null, { pathname: '/trada/passauth/', search: '?view=account', hash: '#sec' })).toEqual({
      kind: 'passauth',
      url: '/trada/passauth/?view=account#sec',
    })
  })
})
