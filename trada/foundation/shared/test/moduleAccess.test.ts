// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createPlatformModuleAccessVerifier,
  createPlatformSessionVerifier,
  isProductionLikeEnvironment,
  PLATFORM_INTERNAL_AUTH_REJECTED_HEADER,
} from '../src/moduleAccess.ts'

describe('shared platform session verifier', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('preserves an unmarked 401 session denial as unauthenticated', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })))
    const verify = createPlatformSessionVerifier({ endpointBaseUrl: 'http://passauth.test', internalToken: 'internal-token' })

    await expect(verify({ sessionToken: 'deadbeef' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 401,
      message: '请先登录 PassAuth',
    })
  })

  it('treats a rejected internal token as verifier infrastructure failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
      status: 401,
      headers: { [PLATFORM_INTERNAL_AUTH_REJECTED_HEADER]: '1' },
    })))
    const verify = createPlatformSessionVerifier({ endpointBaseUrl: 'http://passauth.test', internalToken: 'wrong-token' })

    await expect(verify({ sessionToken: 'session-token' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 502,
      message: 'PassAuth 模块访问校验失败',
    })
  })

  it('maps a temporary-password session denial to an unauthenticated shared-tool session', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先修改临时密码' }), { status: 403 })))
    const verify = createPlatformSessionVerifier({ endpointBaseUrl: 'http://passauth.test', internalToken: 'internal-token' })

    await expect(verify({ sessionToken: 'temporary-password-session' })).rejects.toMatchObject({
      name: 'PlatformModuleAccessError',
      status: 401,
      message: '请先登录 PassAuth',
    })
  })
})

describe('isProductionLikeEnvironment', () => {
  it.each([undefined, null, '', ' ', 'production', 'staging', 'qa', 'unknown'])('fails closed for %j', (value) => {
    expect(isProductionLikeEnvironment(value)).toBe(true)
  })

  it.each(['development', 'DEVELOPMENT', 'test', ' TEST '])('allows explicit local/test environment %j', (value) => {
    expect(isProductionLikeEnvironment(value)).toBe(false)
  })
})

describe('short-TTL PassAuth verifier cache and singleflight', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('deduplicates concurrent requests, reuses within TTL, and re-verifies after TTL expires', async () => {
    let now = 1_000_000
    let releaseFetch!: () => void
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseFetch = resolve
        })
      }
      return new Response(JSON.stringify({
        access: {
          accountId: 'auth-user-1',
          username: 'operator',
          displayName: calls === 1 ? 'First' : 'Refreshed',
          moduleKey: 'folio',
        },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const verify = createPlatformModuleAccessVerifier({
      endpointBaseUrl: 'http://passauth.test',
      cacheTtlMs: 3_000,
      now: () => now,
    })

    // 5 concurrent startup calls collapse into 1 upstream fetch
    const pending = Promise.all(
      Array.from({ length: 5 }, () => verify({ moduleKey: 'folio', sessionToken: 'session-1' })),
    )
    await Promise.resolve()
    releaseFetch()
    const burst = await pending
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(burst.every((item) => item.displayName === 'First')).toBe(true)

    // Mutating returned object must not corrupt cache
    burst[0]!.displayName = 'Mutated'
    now += 1_500
    const cached = await verify({ moduleKey: 'folio', sessionToken: 'session-1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cached.displayName).toBe('First')

    // After TTL expires, re-fetches from PassAuth (revocation/logout takes effect)
    now += 2_000
    const refreshed = await verify({ moduleKey: 'folio', sessionToken: 'session-1' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(refreshed.displayName).toBe('Refreshed')
  })

  it('isolates cache keys strictly by sessionToken, moduleKey, debugToken, and previewToken', async () => {
    const now = Date.now()
    const previewExpiresAt = new Date(now + 300_000).toISOString()
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const moduleKey = String(url).split('/').pop()!
      const cookie = (init?.headers as Record<string, string>)?.Cookie ?? ''
      const hasPreview = cookie.includes('passauth_readonly_preview=')
      return new Response(JSON.stringify({
        access: {
          accountId: hasPreview ? 'target-1' : 'actor-1',
          username: hasPreview ? 'target' : 'actor',
          moduleKey,
          ...(hasPreview
            ? {
                readonlyPreview: {
                  id: cookie.includes('preview-b') ? 'preview-b' : 'preview-a',
                  readOnly: true,
                  expiresAt: previewExpiresAt,
                  actor: { accountId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
                  target: { accountId: 'target-1', username: 'target', displayName: '目标用户' },
                },
              }
            : {}),
        },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const verify = createPlatformModuleAccessVerifier({
      endpointBaseUrl: 'http://passauth.test',
      cacheTtlMs: 3_000,
      now: () => now,
    })

    await verify({ moduleKey: 'folio', sessionToken: 's1' })
    await verify({ moduleKey: 'folio', sessionToken: 's2' })
    await verify({ moduleKey: 'pacta', sessionToken: 's1' })
    await verify({ moduleKey: 'folio', sessionToken: 's1', debugToken: 'dbg-1' })
    await verify({ moduleKey: 'folio', sessionToken: 's1', previewToken: 'preview-a' })
    await verify({ moduleKey: 'folio', sessionToken: 's1', previewToken: 'preview-b' })
    expect(fetchMock).toHaveBeenCalledTimes(6)

    // Repeat each distinct key: all hit cache (still 6 total fetches)
    await verify({ moduleKey: 'folio', sessionToken: 's1' })
    await verify({ moduleKey: 'folio', sessionToken: 's1', debugToken: 'dbg-1' })
    const previewB = await verify({ moduleKey: 'folio', sessionToken: 's1', previewToken: 'preview-b' })
    expect(previewB.readonlyPreview?.id).toBe('preview-b')
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('clamps cache expiry to readonlyPreview.expiresAt, evicts beyond maxEntries, and never caches errors', async () => {
    let now = Date.now()
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const cookie = (init?.headers as Record<string, string>)?.Cookie ?? ''
      if (cookie.includes('revoked')) {
        return new Response(null, { status: 401 })
      }
      if (cookie.includes('preview-short')) {
        return new Response(JSON.stringify({
          access: {
            accountId: 'target-1',
            username: 'target',
            moduleKey: 'seal',
            readonlyPreview: {
              id: 'preview-short',
              readOnly: true,
              expiresAt: new Date(now + 500).toISOString(),
              actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
              target: { accountId: 'target-1', username: 'target', displayName: '目标' },
            },
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        access: { accountId: 'u1', username: 'u1', moduleKey: 'seal' },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const verify = createPlatformModuleAccessVerifier({
      endpointBaseUrl: 'http://passauth.test',
      cacheTtlMs: 3_000,
      cacheMaxEntries: 2,
      now: () => now,
    })

    // Preview expiring in 500ms must not stay cached for 3000ms
    await verify({ moduleKey: 'seal', sessionToken: 's-prev', previewToken: 'preview-short' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    now += 600
    await verify({ moduleKey: 'seal', sessionToken: 's-prev', previewToken: 'preview-short' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Errors are never cached
    await expect(verify({ moduleKey: 'seal', sessionToken: 'revoked' })).rejects.toMatchObject({ status: 401 })
    await expect(verify({ moduleKey: 'seal', sessionToken: 'revoked' })).rejects.toMatchObject({ status: 401 })
    expect(fetchMock).toHaveBeenCalledTimes(4)

    // Capacity cap (maxEntries=2) evicts oldest entry
    await verify({ moduleKey: 'seal', sessionToken: 'k1' })
    await verify({ moduleKey: 'seal', sessionToken: 'k2' })
    await verify({ moduleKey: 'seal', sessionToken: 'k3' })
    expect(fetchMock).toHaveBeenCalledTimes(7)
    // k2 and k3 still cached; k1 was evicted
    await verify({ moduleKey: 'seal', sessionToken: 'k2' })
    await verify({ moduleKey: 'seal', sessionToken: 'k3' })
    expect(fetchMock).toHaveBeenCalledTimes(7)
    await verify({ moduleKey: 'seal', sessionToken: 'k1' })
    expect(fetchMock).toHaveBeenCalledTimes(8)
  })

  it('caches and deduplicates session-identity verifier calls while never caching denials', async () => {
    let now = 5_000_000
    let seq = 0
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seq += 1
      const cookie = (init?.headers as Record<string, string>)?.Cookie ?? ''
      if (cookie.includes('bad-session')) {
        return new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })
      }
      return new Response(JSON.stringify({
        identity: { authUserId: 'u-1', username: 'pacta-user', displayName: `User ${seq}`, status: 'active' },
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const verify = createPlatformSessionVerifier({
      endpointBaseUrl: 'http://passauth.test',
      internalToken: 'internal-token',
      cacheTtlMs: 2_000,
      now: () => now,
    })

    const results = await Promise.all([
      verify({ sessionToken: 'good-session' }),
      verify({ sessionToken: 'good-session' }),
      verify({ sessionToken: 'good-session' }),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(results.every((item) => item.displayName === 'User 1')).toBe(true)

    now += 2_500
    const refreshed = await verify({ sessionToken: 'good-session' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(refreshed.displayName).toBe('User 2')

    await expect(verify({ sessionToken: 'bad-session' })).rejects.toMatchObject({ status: 401 })
    await expect(verify({ sessionToken: 'bad-session' })).rejects.toMatchObject({ status: 401 })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })
})
