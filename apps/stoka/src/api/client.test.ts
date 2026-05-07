import { afterEach, describe, expect, it, vi } from 'vitest'

describe('apiUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('uses /api by default', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    vi.resetModules()

    const { apiUrl } = await import('./client')

    expect(apiUrl('/api/inventories/template')).toBe('/api/inventories/template')
  })

  it('maps Stoka API routes to the configured production prefix', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/stoka/api')
    vi.resetModules()

    const { apiUrl } = await import('./client')

    expect(apiUrl('/api/inventories/template')).toBe('/stoka/api/inventories/template')
  })
})
