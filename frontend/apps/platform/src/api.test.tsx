// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listAccounts, setAccountProfile } from './api'

afterEach(() => vi.unstubAllGlobals())

describe('PassAuth mutation outcome errors', () => {
  it('preserves a committed outcome and tells the user not to repeat the write', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      message: '账号资料同步需要人工核对，请稍后重试',
      committed: true,
      retryable: false,
    }), { status: 503 }))
    vi.stubGlobal('fetch', fetch)

    await expect(setAccountProfile('account-1', '新显示名', 'standard')).rejects.toMatchObject({
      status: 503,
      committed: true,
      retryable: false,
      message: '账号操作已提交，但同步或收尾未完成。请勿重复保存，请刷新页面核对；仍有差异时联系管理员。',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('preserves an unknown commit outcome instead of reporting an ordinary retryable failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    }), { status: 500 })))

    await expect(setAccountProfile('account-1', '新显示名', 'standard')).rejects.toMatchObject({
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
    })
  })

  it.each([{ body: null }, { body: [] }, { body: { message: 42 } }])('handles malformed error bodies without losing the request failure: $body', async ({ body }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 503 })))
    await expect(setAccountProfile('account-1', '新显示名', 'standard')).rejects.toMatchObject({
      status: 503,
      message: 'PassAuth 请求失败',
    })
  })

  it('keeps actionable validation messages and explicit retryable status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      message: '操作繁忙，请稍后重试', retryable: true,
    }), { status: 503 })))
    await expect(setAccountProfile('account-1', '新显示名', 'standard')).rejects.toMatchObject({
      retryable: true,
      message: '操作繁忙，请稍后重试',
    })
  })

  it('does not describe a completed read as a saved account mutation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      message: '操作已完成但锁释放失败，请刷新核对', committed: true, retryable: false,
    }), { status: 503 })))
    await expect(listAccounts()).rejects.toMatchObject({
      committed: true,
      retryable: false,
      message: '操作已完成但锁释放失败，请刷新核对',
    })
  })

  it('handles an HTML gateway failure without exposing HTML or a JSON parse error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502 })))
    await expect(setAccountProfile('account-1', '新显示名', 'standard')).rejects.toMatchObject({
      status: 502,
      message: 'PassAuth 请求失败',
    })
  })
})
