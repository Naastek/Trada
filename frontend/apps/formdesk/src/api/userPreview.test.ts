import { afterEach, describe, expect, it, vi } from 'vitest'
import { previewRequest, previewUserId, setPreviewUserId } from './userPreview'
import { fetchBootstrapWithCache, requestJson, downloadDocumentPdf } from './client'

describe('read-only user preview transport', () => {
  afterEach(() => { setPreviewUserId(''); vi.restoreAllMocks(); sessionStorage.clear() })
  it('preserves the active page and unrelated query while switching users', () => {
    history.replaceState(null, '', '/?theme=dark#customers')
    setPreviewUserId('user-a')
    expect(previewUserId()).toBe('user-a')
    expect(location.hash).toBe('#customers')
    setPreviewUserId('')
    expect(location.search).toBe('?theme=dark')
  })
  it('scopes reads to the target and rejects writes and cross-app reads before fetch', async () => {
    setPreviewUserId('user-a')
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    await requestJson('/api/master-data-preferences')
    expect(fetch).toHaveBeenCalledWith('/trada/formdesk/api/master-data-preferences', expect.objectContaining({
      headers: expect.objectContaining({ 'x-formdesk-preview-user': 'user-a' }),
    }))
    await expect(requestJson('/api/customer-settings/a', { method: 'PUT' })).rejects.toThrow('只读预览')
    await expect(requestJson('/trada/folio/api/bootstrap')).rejects.toThrow('其他应用')
    await expect(downloadDocumentPdf({ draft: {} as never, side: 'pickup', signatureLayers: { pickup: [], delivery: [] } })).rejects.toThrow('只读预览')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(previewRequest('/trada/passauth/api/auth/me')).toBeUndefined()
    expect(previewRequest('/api/auth/logout', { method: 'POST' })).toEqual({ method: 'POST' })
  })
  it('does not read or overwrite the administrator bootstrap cache during preview', async () => {
    sessionStorage.setItem('formdesk:bootstrap-cache', 'admin-cache')
    setPreviewUserId('user-a')
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"currentUser":{"id":"user-a"}}'))
    await fetchBootstrapWithCache()
    expect(fetch).toHaveBeenCalledWith('/trada/formdesk/api/bootstrap', expect.objectContaining({ headers: expect.not.objectContaining({ 'If-None-Match': expect.anything() }) }))
    expect(sessionStorage.getItem('formdesk:bootstrap-cache')).toBe('admin-cache')
  })
  it('discards an old response after changing the preview identity', async () => {
    let finish: (response: Response) => void = () => undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    setPreviewUserId('user-a')
    const pending = requestJson('/api/master-data-preferences')
    setPreviewUserId('user-b')
    finish(new Response('{}'))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
