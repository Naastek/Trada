// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createPlatformModuleAccessVerifier,
  normalizePlatformModuleAccessError,
  PlatformModuleAccessError,
} from '@trada/shared/moduleAccess'

describe('shared platform module access verifier', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([401, 403])('preserves explicit upstream authorization status %s in a typed error', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })))
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'http://passauth.test' })

    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status,
    })
  })

  it('maps upstream network and response parsing failures to 502 while retaining the cause', async () => {
    const networkCause = new Error('upstream unavailable')
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(networkCause)
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'http://passauth.test' })

    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 502,
      cause: networkCause,
    })
    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 502,
      cause: expect.any(Error),
    })
  })

  it('uses a finite injected timeout and maps timeout failures to 504', async () => {
    const fetchMock = vi.fn((_url: string | URL | Request, options?: RequestInit) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      const signal = options?.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const verify = createPlatformModuleAccessVerifier({
      endpointBaseUrl: 'http://passauth.test',
      requestTimeoutMs: 25,
    })

    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 504,
      cause: expect.objectContaining({ name: 'TimeoutError' }),
    })
  })

  it('preserves a timeout while reading a successful response body as 504', async () => {
    const timeoutCause = Object.assign(new Error('credential=secret leaked while reading body'), {
      name: 'TimeoutError',
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: vi.fn(async () => {
        throw timeoutCause
      }),
    } as unknown as Response)))
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'http://passauth.test' })

    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 504,
      message: 'PassAuth 模块访问校验超时',
      cause: timeoutCause,
    })
  })

  it.each([200, Number.NaN, 399, 600, Number.POSITIVE_INFINITY])(
    'clamps invalid exported error status %s to a safe 502 invariant',
    (status) => {
      const invalidError = new PlatformModuleAccessError(status, 'credential=secret leaked by verifier')
      const normalized = normalizePlatformModuleAccessError(invalidError)

      expect(invalidError.status).toBe(502)
      expect(normalized).toMatchObject({
        name: 'PlatformModuleAccessError',
        status: 502,
        message: 'PassAuth 模块访问校验失败',
      })
      expect(normalized.message).not.toContain('credential=secret')
    },
  )

  it('applies a finite timeout signal by default', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      return new Response(JSON.stringify({
        access: {
          accountId: 'auth-user-1',
          username: 'operator',
          moduleKey: 'formdesk',
        },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const verify = createPlatformModuleAccessVerifier({ endpointBaseUrl: 'http://passauth.test' })

    await expect(verify({ moduleKey: 'formdesk', sessionToken: 'session-token' })).resolves.toMatchObject({
      accountId: 'auth-user-1',
      moduleKey: 'formdesk',
    })
  })
})
