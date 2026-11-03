import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDraftCustomerCatalog } from './useDraftCustomerCatalog'
import { localFolioCustomerOptions } from '../../components/folioSelectionOptions'

afterEach(() => vi.unstubAllGlobals())
it('fails closed during loading and refresh failures, then recovers without retaining another user identity', async () => {
  let finish!: (response: Response) => void
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
  vi.stubGlobal('fetch', fetcher)
  const customers = [{ id: 'old', name: '旧集团', shortName: '' }, { id: 'company', name: '公司', shortName: '' }]
  const { result, rerender } = renderHook(({ userId }) => useDraftCustomerCatalog(userId), { initialProps: { userId: 'ordinary' } })
  expect(localFolioCustomerOptions(customers, result.current.catalog)).toEqual([])
  await act(async () => finish(Response.json({ records: [{ id: 'group', kind: 'groups', version: 1, availability: 'available', fields: {} }], bindings: [{ sourceRecordId: 'old', folioRecordId: 'group' }], boundRecordIds: ['group'] })))
  await waitFor(() => expect(result.current.catalog).not.toBeNull())
  expect(localFolioCustomerOptions(customers, result.current.catalog).map(row => row.value)).toEqual(['company'])
  act(() => window.dispatchEvent(new Event('focus')))
  await act(async () => finish(new Response('{}', { status: 503 })))
  await waitFor(() => expect(result.current.error).toContain('加载失败'))
  expect(localFolioCustomerOptions(customers, result.current.catalog)).toEqual([])
  act(() => window.dispatchEvent(new Event('focus')))
  await act(async () => finish(Response.json({ records: [], bindings: [], boundRecordIds: [] })))
  await waitFor(() => expect(result.current.error).toBe(''))
  rerender({ userId: 'other' })
  expect(result.current.catalog).toBeNull()
  expect(fetcher.mock.calls.length).toBeGreaterThan(2)
})
