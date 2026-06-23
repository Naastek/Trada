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
      passauth: 5176,
    })
    expect(TRADA_PUBLIC_ROOT_PATH).toBe('/Trada')
    expect(TRADA_LOGIN_PATH).toBe('/Trada/login')
    expect(TRADA_ACCOUNT_CENTER_PATH).toBe('/Trada/account-center')
    expect(TRADA_DEPLOY_BASE_PATHS).toEqual({
      formdesk: '/Trada/formdesk/',
      stoka: '/Trada/stoka/',
      seal: '/Trada/seal/',
      passauth: '/Trada/passauth/',
    })
    expect(TRADA_API_BASE_PATHS).toEqual({
      formdesk: '/Trada/formdesk/api',
      stoka: '/Trada/stoka/api',
      seal: '/Trada/seal/api',
      passauth: '/Trada/passauth/api',
    })
    expect(defaultViteApiProxyTarget('formdesk')).toBe('http://127.0.0.1:8791')
    expect(defaultViteApiProxyTarget('stoka')).toBe('http://127.0.0.1:3000')
    expect(defaultViteApiProxyTarget('seal')).toBe('http://127.0.0.1:8792')
    expect(defaultViteApiProxyTarget('passauth')).toBe('http://127.0.0.1:5176')
    expect(defaultModuleInternalBaseUrl('formdesk')).toBe('http://127.0.0.1:8791/internal/platform')
    expect(defaultModuleInternalBaseUrl('stoka')).toBe('http://127.0.0.1:3000/internal/platform')
    expect(defaultModuleInternalBaseUrl('seal')).toBe('http://127.0.0.1:8792/internal/platform')
  })

  it('uses shared topology defaults for PassAuth module internal URLs', () => {
    const config = loadPlatformConfig({}, '/tmp/trada')

    expect(config.sessionCookiePath).toBe('/')
    expect(config.formdeskInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('formdesk'))
    expect(config.stokaInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('stoka'))
    expect(config.sealInternalBaseUrl).toBe(defaultModuleInternalBaseUrl('seal'))
  })
})
