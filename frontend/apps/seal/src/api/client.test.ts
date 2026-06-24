import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('Seal API client URLs', () => {
  it('uses the Trada public API prefix by default for file URLs', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    vi.resetModules()

    const { casePdfUrl, assetImageUrl } = await import('./client')

    expect(casePdfUrl('case-1', '2026-06-18T00:00:00.000Z')).toBe(
      '/trada/seal/api/cases/case-1/pdf?v=2026-06-18T00%3A00%3A00.000Z',
    )
    expect(assetImageUrl('asset-1')).toBe('/trada/seal/api/assets/asset-1/image')
  })

  it('maps legacy module-prefixed Seal API paths to the configured Trada prefix', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/trada/seal/api')
    vi.resetModules()

    const { requestJson } = await import('./client')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestJson('/seal/api/bootstrap')).resolves.toEqual({ ok: true })

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/bootstrap',
      expect.objectContaining({ headers: expect.objectContaining({ 'content-type': 'application/json' }) }),
    )
  })
})
