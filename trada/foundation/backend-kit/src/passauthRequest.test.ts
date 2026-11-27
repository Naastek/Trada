import { afterEach, describe, expect, it, vi } from 'vitest'

import { authenticatePassAuthModuleRequest, clearPassAuthModuleVerifierCache } from './passauthRequest'

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

describe('PassAuth module-access request seam', () => {
  it('forwards the session and module-specific debug cookie to the verifier', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({
      accountId: 'auth-user-1',
      username: 'operator',
      displayName: 'Operator',
      isPlatformAdmin: false,
      moduleKey: 'seal' as const,
    }))

    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session%20token; passauth_debug_seal=debug%20token',
      moduleKey: 'seal',
      platformAuthMode: 'required',
      verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message),
      appLabel: 'Seal',
    })

    expect(access).toMatchObject({ accountId: 'auth-user-1', username: 'operator', moduleKey: 'seal' })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({
      moduleKey: 'seal',
      sessionToken: 'session token',
      debugToken: 'debug token',
    })
  })

  it('forwards ButterCheck through the same authenticated module boundary', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({ accountId: 'auth-butter', username: 'checker', displayName: '核对员', isPlatformAdmin: false, moduleKey: 'buttercheck' as const }))
    await authenticatePassAuthModuleRequest({ cookieHeader: 'passauth_session=butter-session', moduleKey: 'buttercheck', appLabel: '为了黄油！', platformAuthMode: 'required', verifyPlatformAccess, createHttpError: (status, message) => new HttpError(status, message) })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({ moduleKey: 'buttercheck', sessionToken: 'butter-session', debugToken: undefined })
  })

  it('forwards Label through the same authenticated module boundary', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({ accountId: 'auth-label', username: 'operator', displayName: '标签操作员', isPlatformAdmin: false, moduleKey: 'label' as const }))
    await authenticatePassAuthModuleRequest({ cookieHeader: 'passauth_session=label-session', moduleKey: 'label', appLabel: 'Label 标签', platformAuthMode: 'required', verifyPlatformAccess, createHttpError: (status, message) => new HttpError(status, message) })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({ moduleKey: 'label', sessionToken: 'label-session', debugToken: undefined })
  })

  it('fails closed before calling the verifier when PassAuth required mode or session is absent', async () => {
    const verifyPlatformAccess = vi.fn()
    const createHttpError = (status: number, message: string) => new HttpError(status, message)

    await expect(authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session-token',
      moduleKey: 'expenses',
      platformAuthMode: 'bridge',
      verifyPlatformAccess,
      createHttpError,
      appLabel: 'Expenses',
    })).rejects.toMatchObject({ status: 503, message: 'Expenses 仅支持 PassAuth required 模式' })

    await expect(authenticatePassAuthModuleRequest({
      cookieHeader: '',
      moduleKey: 'expenses',
      platformAuthMode: 'required',
      verifyPlatformAccess,
      createHttpError,
      appLabel: 'Expenses',
    })).rejects.toMatchObject({ status: 401, message: '请先登录 PassAuth' })
    expect(verifyPlatformAccess).not.toHaveBeenCalled()
  })

  it('maps upstream failures to the existing public PassAuth error contract', async () => {
    await expect(authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session-token',
      moduleKey: 'expenses',
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => { throw Object.assign(new Error('offline'), { name: 'TimeoutError' }) },
      createHttpError: (status, message) => new HttpError(status, message),
      appLabel: 'Expenses',
    })).rejects.toMatchObject({ status: 504, message: 'PassAuth 模块访问校验超时' })
  })

  it('forwards Richer through the same PassAuth verification seam', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({
      accountId: 'auth-user-3',
      username: 'finance',
      displayName: '财务',
      isPlatformAdmin: false,
      moduleKey: 'richer' as const,
    }))

    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session-richer',
      moduleKey: 'richer',
      platformAuthMode: 'required',
      verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message),
      appLabel: 'Richer',
    })

    expect(access).toMatchObject({ accountId: 'auth-user-3', moduleKey: 'richer' })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({
      moduleKey: 'richer',
      sessionToken: 'session-richer',
      debugToken: undefined,
    })
  })

  it('verifies Calculator through the activated manifest grant', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({ accountId: 'auth-user-4', moduleKey: 'calculator' as const }))
    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session-calculator', moduleKey: 'calculator', platformAuthMode: 'required', verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message), appLabel: 'Calculator 计算',
    })
    expect(access).toMatchObject({ accountId: 'auth-user-4', moduleKey: 'calculator' })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({ moduleKey: 'calculator', sessionToken: 'session-calculator', debugToken: undefined })
  })

  it('verifies Folio through its explicit manifest grant', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({ accountId: 'auth-user-5', moduleKey: 'folio' as const }))
    const access = await authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=session-folio', moduleKey: 'folio', platformAuthMode: 'required', verifyPlatformAccess,
      createHttpError: (status, message) => new HttpError(status, message), appLabel: '资料中心',
    })
    expect(access).toMatchObject({ accountId: 'auth-user-5', moduleKey: 'folio' })
    expect(verifyPlatformAccess).toHaveBeenCalledWith({ moduleKey: 'folio', sessionToken: 'session-folio', debugToken: undefined })
  })
})

describe('PassAuth cached HTTP verifier reuse', () => {
  afterEach(() => {
    clearPassAuthModuleVerifierCache()
    vi.unstubAllGlobals()
  })

  it('reuses a single upstream verification for concurrent startup requests while enforcing per-request preview checks', async () => {
    const readonlyPreview = {
      id: 'preview-1',
      readOnly: true as const,
      expiresAt: '2099-01-01T00:00:00Z',
      actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true as const },
      target: { accountId: 'target', username: 'target', displayName: '目标用户' },
    }
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const cookie = (init?.headers as Record<string, string>)?.Cookie ?? ''
      const hasPreview = cookie.includes('passauth_readonly_preview=preview-token')
      return new Response(JSON.stringify({
        access: {
          accountId: hasPreview ? 'target' : 'auth-user-1',
          username: hasPreview ? 'target' : 'operator',
          displayName: hasPreview ? '目标用户' : 'Operator',
          moduleKey: 'folio',
          ...(hasPreview ? { readonlyPreview } : {}),
        },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const createHttpError = (status: number, message: string) => new HttpError(status, message)

    // 4 concurrent normal startup requests -> 1 upstream fetch
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        authenticatePassAuthModuleRequest({
          cookieHeader: 'passauth_session=burst-session',
          moduleKey: 'folio',
          appLabel: 'Folio',
          platformAuthMode: 'required',
          platformAuthVerifyUrl: 'http://passauth.test',
          createHttpError,
        }),
      ),
    )
    expect(results).toHaveLength(4)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Preview cookie uses an isolated cache key (2nd fetch) and still enforces GET-only + matching x-trada-preview-id
    const allowedRead = { sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false }
    await authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=burst-session; passauth_readonly_preview=preview-token',
      moduleKey: 'folio',
      appLabel: 'Folio',
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      requestMethod: 'GET',
      requestPreviewId: 'preview-1',
      authorizePreviewRead: () => allowedRead,
      createHttpError,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Cached preview access MUST still reject mutating POST and mismatched x-trada-preview-id
    await expect(authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=burst-session; passauth_readonly_preview=preview-token',
      moduleKey: 'folio',
      appLabel: 'Folio',
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      requestMethod: 'POST',
      requestPreviewId: 'preview-1',
      authorizePreviewRead: () => allowedRead,
      createHttpError,
    })).rejects.toMatchObject({ status: 403 })

    await expect(authenticatePassAuthModuleRequest({
      cookieHeader: 'passauth_session=burst-session; passauth_readonly_preview=preview-token',
      moduleKey: 'folio',
      appLabel: 'Folio',
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      requestMethod: 'GET',
      requestPreviewId: 'stale-preview',
      authorizePreviewRead: () => allowedRead,
      createHttpError,
    })).rejects.toMatchObject({ status: 403 })

    // Still only 2 upstream fetches (reused cached preview DTO, enforced checks per request)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
