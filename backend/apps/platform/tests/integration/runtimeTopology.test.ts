// @vitest-environment node
import { describe, expect, it } from 'vitest'

import {
  TRADA_ACCOUNT_CENTER_PATH,
  TRADA_API_BASE_PATHS,
  TRADA_DEPLOY_BASE_PATHS,
  TRADA_LOGIN_PATH,
  TRADA_LOCAL_PORTS,
  TRADA_PUBLIC_ROOT_PATH,
  defaultModuleInternalBaseUrl,
  defaultViteApiProxyTarget,
} from '@trada/shared/runtimeTopology'
import { loadPlatformConfig } from '../../server/env'

describe('runtime topology defaults', () => {
  it('centralizes local ports, deployed base paths, and internal module URLs', () => {
    expect(TRADA_LOCAL_PORTS).toEqual({
      formdesk: 8791,
      stoka: 3000,
      seal: 8792,
      expenses: 8794,
      richer: 8795,
      calculator: 8796,
      passauth: 5176,
      folio: 8797,
      buttercheck: 8798,
      label: 8799,
      pacta: 8800,
    })
    expect(TRADA_PUBLIC_ROOT_PATH).toBe('/trada')
    expect(TRADA_LOGIN_PATH).toBe('/trada/login')
    expect(TRADA_ACCOUNT_CENTER_PATH).toBe('/trada/account-center')
    expect(TRADA_DEPLOY_BASE_PATHS).toEqual({
      formdesk: '/trada/formdesk/',
      stoka: '/trada/stoka/',
      seal: '/trada/seal/',
      expenses: '/trada/expenses/',
      richer: '/trada/richer/',
      calculator: '/trada/calculator/',
      passauth: '/trada/passauth/',
      folio: '/trada/folio/',
      buttercheck: '/trada/buttercheck/',
      label: '/trada/label/',
      pacta: '/trada/pacta/',
    })
    expect(TRADA_API_BASE_PATHS).toEqual({
      formdesk: '/trada/formdesk/api',
      stoka: '/trada/stoka/api',
      seal: '/trada/seal/api',
      expenses: '/trada/expenses/api',
      richer: '/trada/richer/api',
      calculator: '/trada/calculator/api',
      passauth: '/trada/passauth/api',
      folio: '/trada/folio/api',
      buttercheck: '/trada/buttercheck/api',
      label: '/trada/label/api',
      pacta: '/trada/pacta/api',
    })
    expect(defaultViteApiProxyTarget('formdesk')).toBe('http://127.0.0.1:8791')
    expect(defaultViteApiProxyTarget('stoka')).toBe('http://127.0.0.1:3000')
    expect(defaultViteApiProxyTarget('seal')).toBe('http://127.0.0.1:8792')
    expect(defaultViteApiProxyTarget('expenses')).toBe('http://127.0.0.1:8794')
    expect(defaultViteApiProxyTarget('richer')).toBe('http://127.0.0.1:8795')
    expect(defaultViteApiProxyTarget('calculator')).toBe('http://127.0.0.1:8796')
    expect(defaultViteApiProxyTarget('passauth')).toBe('http://127.0.0.1:5176')
    expect(defaultViteApiProxyTarget('folio')).toBe('http://127.0.0.1:8797')
    expect(defaultViteApiProxyTarget('buttercheck')).toBe('http://127.0.0.1:8798')
    expect(defaultViteApiProxyTarget('label')).toBe('http://127.0.0.1:8799')
    expect(defaultViteApiProxyTarget('pacta')).toBe('http://127.0.0.1:8800')
    expect(defaultModuleInternalBaseUrl('formdesk')).toBe('http://127.0.0.1:8791/internal/platform')
    expect(defaultModuleInternalBaseUrl('stoka')).toBe('http://127.0.0.1:3000/internal/platform')
    expect(defaultModuleInternalBaseUrl('seal')).toBe('http://127.0.0.1:8792/internal/platform')
    expect(defaultModuleInternalBaseUrl('richer')).toBe('http://127.0.0.1:8795/internal/platform')
  })

  it('uses shared topology defaults for PassAuth module internal URLs', () => {
    const config = loadPlatformConfig({ NODE_ENV: 'development' }, '/tmp/trada')

    expect(config.sessionCookiePath).toBe('/')
    expect(config.formdeskInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('formdesk'))
    expect(config.stokaInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('stoka'))
    expect(config.sealInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('seal'))
    expect(config.richerInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('richer'))
  })
})
