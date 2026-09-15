import { describe, expect, it, vi } from 'vitest'

import { createHttpFolioClient } from './folioClient'
import { HttpError } from './httpError'

describe('createHttpFolioClient', () => {
  it('loads a Folio catalog and creates a party through the real Richer API shape', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/parties') && init?.method === 'POST') {
        return new Response(JSON.stringify({
          party: {
            id: 'p1',
            name: '新客户',
            taxId: null,
            customerGroupId: null,
            customerGroupName: null,
            roles: ['customer'],
            contactName: null,
            contactPhone: null,
            status: 'active',
          },
        }), { status: 201 })
      }
      const field = url.split('/').at(-1)
      const body =
        field === 'parties' ? { parties: [] }
          : field === 'own-entities' ? { ownEntities: [] }
            : field === 'products' ? { products: [] }
              : field === 'categories' ? { categories: [] }
                : { customerGroups: [] }
      return new Response(JSON.stringify(body), { status: 200 })
    })

    const client = createHttpFolioClient({
      baseUrl: 'http://127.0.0.1:8795/api',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await expect(client.listCatalog('passauth_session=abc')).resolves.toEqual({
      parties: [],
      ownEntities: [],
      products: [],
      categories: [],
      customerGroups: [],
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:8795/api/parties',
      expect.objectContaining({
        headers: expect.any(Headers),
      }),
    )

    const party = await client.createParty('passauth_session=abc', {
      name: '新客户',
      roles: ['customer'],
    })
    expect(party.id).toBe('p1')
    const createCall = fetchImpl.mock.calls.find((call) => {
      const init = call[1] as RequestInit | undefined
      return init?.method === 'POST'
    })
    expect(createCall?.[1]).toEqual(expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ name: '新客户', roles: ['customer'] }),
    }))
  })

  it('surfaces Folio outages as 503 without claiming a write succeeded', async () => {
    const client = createHttpFolioClient({
      baseUrl: 'http://127.0.0.1:8795/api',
      fetchImpl: async () => {
        throw new TypeError('fetch failed')
      },
    })

    await expect(client.listCatalog(undefined)).rejects.toMatchObject({
      status: 503,
      message: 'Folio 资料服务暂时不可用。',
    } satisfies Partial<HttpError>)
  })
})
