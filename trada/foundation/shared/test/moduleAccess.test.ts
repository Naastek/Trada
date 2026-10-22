// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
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
