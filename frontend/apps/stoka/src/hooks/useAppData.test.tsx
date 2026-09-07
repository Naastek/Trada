// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../types'
import { useAppData } from './useAppData'

function rowsResponse() {
  return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

describe('useAppData', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not request raw inventory or transit data for a workbench-only explicit grant', async () => {
    const user: User = {
      id: 'USER-WORKBENCH', username: 'workbench', displayName: '工作台只读', role: 'dashboard_viewer',
      modulePermissions: { effectivePermissionKeys: ['workbench.full_matrix.read'] },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input
      return rowsResponse()
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))

    const requestedUrls = fetchMock.mock.calls.map(([input]) => String(input))
    expect(requestedUrls).not.toContain('/api/inventories')
    expect(requestedUrls).not.toContain('/api/shipments')
    expect(requestedUrls.some((url) => url.endsWith('/plan-amplifications'))).toBe(true)
    expect(result.current.loadError).toBe('')
  })

  it('does not treat a shortage-only composite-workspace grant as full workbench access', async () => {
    const user: User = {
      id: 'USER-SHORTAGE', username: 'shortage', displayName: '补货处理', role: 'upstream_singapore',
      modulePermissions: { effectivePermissionKeys: ['workbench.shortage_worklist.read'] },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input
      return rowsResponse()
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))

    const requestedUrls = fetchMock.mock.calls.map(([input]) => String(input))
    expect(requestedUrls).not.toContain('/api/customers')
    expect(requestedUrls).not.toContain('/api/plan-amplifications')
    expect(requestedUrls).not.toContain('/api/inventories')
    expect(requestedUrls).not.toContain('/api/shipments')
  })

  it('does not expose plan settings to an order-only account', async () => {
    const user: User = { id: 'orders', username: 'orders', displayName: '订单', role: 'key_account',
      modulePermissions: { effectivePermissionKeys: ['entry.outbound_registration.read'] } }
    const fetchMock = vi.fn(async () => rowsResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(fetchMock.mock.calls.flat().join()).not.toMatch(/plan-amplifications|customer-plans|customer-plan-split-templates/)
  })

  it('loads a plan-only account without requesting forbidden order data or turning a 403 into zero call-off', async () => {
    const user: User = { id: 'plans', username: 'plans', displayName: '计划只读', role: 'dashboard_viewer',
      modulePermissions: { effectivePermissionKeys: ['entry.demands.read'] } }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/customer-orders')) return new Response(JSON.stringify({ message: '无订单查看权限' }), { status: 403 })
      return rowsResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/customer-orders'))).toBe(false)
    expect(result.current.loadError).toBe('')
    expect(result.current.data.actualPickups).toEqual([])
  })

  it('refreshes only shared plans on focus and preserves unchanged data identities for open forms and selection', async () => {
    const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
    const plan = { id: 'plan-a', amplificationPct: '100.00', amplificationRevision: 0 }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify({
      rows: String(input).endsWith('/plan-amplifications') ? [plan] : [],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const original = result.current.data
    fetchMock.mockClear()
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/plan-amplifications$/)
    expect(result.current.data).toBe(original)
    plan.amplificationPct = '110.00'
    plan.amplificationRevision = 1
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(result.current.data.customerPlans[0].amplificationPct).toBe('110.00'))
    expect(result.current.data.parameters).toBe(original.parameters)
    expect(result.current.data.products).toBe(original.products)
    expect(result.current.data.actualPickups).toBe(original.actualPickups)
  })
})
