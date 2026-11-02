import { afterEach, expect, it, vi } from 'vitest'
import { folioApi } from './api'

afterEach(() => vi.unstubAllGlobals())
it('recovers an unknown create before applying an edited draft, using the same key and original payload', async () => {
  const calls: RequestInit[] = []
  const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
    calls.push(init)
    if (calls.length === 1) throw new TypeError('response lost')
    return new Response(JSON.stringify({ record: { id: 'saved-record', version: 1, fields: { 产品名称: '最初填写' } } }))
  })
  vi.stubGlobal('fetch', fetcher)
  await expect(folioApi.create('products', { 产品名称: '最初填写' })).rejects.toThrow('response lost')
  const recovered = await folioApi.create('products', { 产品名称: '修改后的填写' })
  expect(recovered).toMatchObject({ recovered: true, record: { id: 'saved-record' } })
  expect(calls[0].body).toBe(calls[1].body)
  expect(new Headers(calls[0].headers).get('x-folio-request-id')).toBe(new Headers(calls[1].headers).get('x-folio-request-id'))
})
