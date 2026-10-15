// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformModuleAccessVerifier, READ_ONLY_PREVIEW_COOKIE } from '../src/moduleAccess.ts'

const context = {
  id: 'fixture-preview', readOnly: true, expiresAt: '2099-01-01T00:00:00Z',
  actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
  target: { accountId: 'target', username: 'target', displayName: '目标用户' },
}
const access = { accountId: 'target', username: 'target', moduleKey: 'seal' }
afterEach(() => vi.unstubAllGlobals())
describe('preview verification cannot downgrade to ordinary authentication', () => {
  it('forwards only the cookie token and preserves the independently verified actor', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ access: { ...access, readonlyPreview: { ...context, credential: 'must-not-survive' } } })))
    vi.stubGlobal('fetch', fetch)
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'https://fixture.invalid' })
    const result = await verify({ moduleKey: 'seal', sessionToken: 'login', previewToken: 'preview token' })
    expect(fetch.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ headers: { Cookie: `passauth_session=login; ${READ_ONLY_PREVIEW_COOKIE}=preview%20token` } })]))
    expect(result.readonlyPreview).toEqual(context)
    expect(result.isPlatformAdmin).toBe(false)
    expect(JSON.stringify(result)).not.toContain('must-not-survive')
  })
  it.each([
    undefined, null, {}, { ...context, readOnly: false }, { ...context, actor: { ...context.actor, isPlatformAdmin: false } },
    { ...context, target: { ...context.target, accountId: 'different' } }, { ...context, expiresAt: '2000-01-01T00:00:00Z' },
    { ...context, id: 12 }, { ...context, target: { ...context.target, username: '' } },
  ])('fails closed for absent or malformed verification context: %j', async (readonlyPreview) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access: { ...access, readonlyPreview } }))))
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'https://fixture.invalid' })
    await expect(verify({ moduleKey: 'seal', sessionToken: 'login', previewToken: 'preview' })).rejects.toMatchObject({ status: 403 })
  })
})
