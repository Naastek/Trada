import { describe, expect, it, vi } from 'vitest'
import { createLiveFeishuBitableClient } from './feishuBitableClient.js'

describe('live Feishu bitable client', () => {
  it('resolves a wiki node token to the bitable app token', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      }
      if (url.includes('/wiki/v2/spaces/get_node')) {
        return new Response(JSON.stringify({
          code: 0,
          data: { node: { obj_type: 'bitable', obj_token: 'bascnFromWiki' } },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 1, msg: url }), { status: 404 })
    }) as unknown as typeof fetch

    const client = createLiveFeishuBitableClient({
      appId: 'cli_test',
      appSecret: 'secret-test',
      openApiBaseUrl: 'https://open.feishu.cn',
      fetchImpl,
    })

    await expect(client.resolveWikiBitableAppToken('NsbRwiSVRiMzAtkaJ89cO6USnCd')).resolves.toBe('bascnFromWiki')
  })

  it('explains missing wiki permission instead of treating a wiki token as a base token', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 99991672, msg: 'permission denied' }), { status: 200 })
    }) as unknown as typeof fetch

    const client = createLiveFeishuBitableClient({
      appId: 'cli_test',
      appSecret: 'secret-test',
      openApiBaseUrl: 'https://open.feishu.cn',
      fetchImpl,
    })

    await expect(client.resolveWikiBitableAppToken('NsbRwiSVRiMzAtkaJ89cO6USnCd')).rejects.toThrow(/查看知识空间节点信息/)
  })
})
