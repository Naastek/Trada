import { describe, expect, it, vi } from 'vitest'
import { authenticatePassAuthModuleRequest } from './passauthRequest'

const readonlyPreview = {
  id: 'preview', readOnly: true as const, expiresAt: '2099-01-01T00:00:00Z',
  actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true as const },
  target: { accountId: 'target', username: 'target', displayName: '目标用户' },
}
const read = { sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false }
const options = {
  cookieHeader: 'passauth_session=login; passauth_readonly_preview=preview',
  moduleKey: 'seal' as const, appLabel: 'Seal',
  requestPreviewId: 'preview',
  createHttpError: (status: number, message: string) => Object.assign(new Error(message), { status }),
  verifyPlatformAccess: async () => ({ accountId: 'target', username: 'target', moduleKey: 'seal' as const, readonlyPreview }),
}
describe('preview guard before application handler', () => {
  it('forwards and permits an explicitly classified intersection read', async () => {
    const verifyPlatformAccess = vi.fn(options.verifyPlatformAccess)
    expect(await authenticatePassAuthModuleRequest({ ...options, verifyPlatformAccess, requestMethod: 'GET', authorizePreviewRead: () => read })).toMatchObject({ readonlyPreview })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({ moduleKey: 'seal', sessionToken: 'login', debugToken: undefined, previewToken: 'preview' })
  })
  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', undefined])('rejects %s before invoking the app read authorizer', async (requestMethod) => {
    const authorizePreviewRead = vi.fn(() => read)
    await expect(authenticatePassAuthModuleRequest({ ...options, requestMethod, authorizePreviewRead })).rejects.toMatchObject({ status: 403 })
    expect(authorizePreviewRead).not.toHaveBeenCalled()
  })
  it.each(['seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'] as const)('denies unclassified reads in %s', async (moduleKey) => {
    await expect(authenticatePassAuthModuleRequest({ ...options, moduleKey, requestMethod: 'GET',
      verifyPlatformAccess: async () => ({ accountId: 'target', username: 'target', moduleKey, readonlyPreview }),
    })).rejects.toMatchObject({ status: 403 })
  })
  it('does not accept a legacy/injected verifier that drops preview context', async () => {
    await expect(authenticatePassAuthModuleRequest({ ...options, requestMethod: 'GET', authorizePreviewRead: () => read,
      verifyPlatformAccess: async () => ({ accountId: 'admin', username: 'admin', moduleKey: 'seal' }),
    })).rejects.toMatchObject({ status: 403 })
  })
  it.each([{ actorCanRead: false }, { targetCanRead: false }, { sideEffectFree: false }, { containsCredentials: true }])('requires every app-owned boundary: %j', async (denial) => {
    await expect(authenticatePassAuthModuleRequest({ ...options, requestMethod: 'GET', authorizePreviewRead: () => ({ ...read, ...denial }) })).rejects.toMatchObject({ status: 403 })
  })
})
