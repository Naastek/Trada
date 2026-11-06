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

  it('waits for the event handshake and re-reads a source change received during bootstrap', async () => {
    const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
    let release!: (response: Response) => void
    let first = true
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (first && String(input).endsWith('/inventories')) {
        first = false
        return new Promise<Response>((resolve) => { release = resolve })
      }
      return rowsResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const view = renderHook(({ ready }) => useAppData({ user, ready }), { initialProps: { ready: false } })
    expect(fetchMock).not.toHaveBeenCalled()
    view.rerender({ ready: true })
    await waitFor(() => expect(release).toBeDefined())
    await act(async () => {
      window.dispatchEvent(new CustomEvent('stoka:data-changed', { detail: { reason: 'feishu-sync' } }))
      release(rowsResponse())
    })
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/inventories'))).toHaveLength(2))
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('customer-plan-split-templates'))).toBe(false)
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

  it('refreshes only shared plans on amplification changes and preserves unchanged data identities for open forms and selection', async () => {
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
    act(() => window.dispatchEvent(new CustomEvent('stoka:data-changed', { detail: { reason: 'plan-amplification' } })))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/plan-amplifications$/)
    expect(result.current.data).toBe(original)
    plan.amplificationPct = '110.00'
    plan.amplificationRevision = 1
    act(() => window.dispatchEvent(new CustomEvent('stoka:data-changed', { detail: { reason: 'plan-amplification' } })))
    await waitFor(() => expect(result.current.data.customerPlans[0].amplificationPct).toBe('110.00'))
    expect(result.current.data.parameters).toBe(original.parameters)
    expect(result.current.data.products).toBe(original.products)
    expect(result.current.data.actualPickups).toBe(original.actualPickups)
  })
  it('preserves unchanged arrays on a full reload so background synchronization cannot reset unrelated forms', async () => {
    const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
    vi.stubGlobal('fetch', vi.fn(async () => rowsResponse()))
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const previous = result.current.data
    await act(async () => { await result.current.reload() })
    expect(result.current.data).toBe(previous)
    expect(result.current.data.parameters).toBe(previous.parameters)
    expect(result.current.data.products).toBe(previous.products)
  })

  it.each([400, 403, 409, 503, null])('handles shared-plan refresh failure %s without retaining rejected data', async (status) => {
    const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
    let fail = false
    let responseStatus = status
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (fail && String(input).endsWith('/plan-amplifications')) {
        if (responseStatus === null) throw new TypeError('network unavailable')
        return new Response(JSON.stringify({ message: '无法读取计划' }), { status: responseStatus })
      }
      return new Response(JSON.stringify({ rows: [{ id: 'PLAN-READ-REGRESSION' }] }), { status: 200 })
    }))
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const previous = result.current.data
    fail = true
    await act(async () => { expect(await result.current.refreshSharedPlans()).toBe(false) })
    expect(result.current.planLoadError).not.toBe('')
    expect(Boolean(result.current.loadError)).toBe(status !== null && status < 500)
    expect(result.current.data.customerPlans).toEqual(status === null || status >= 500 ? previous.customerPlans : [])
    expect(result.current.data.products).toBe(previous.products)
    if (status !== null && status < 500) {
      responseStatus = 503
      await act(async () => { expect(await result.current.refreshSharedPlans()).toBe(false) })
      expect(result.current.loadError).not.toBe('')
      expect(result.current.data.customerPlans).toEqual([])
    }
    fail = false
    await act(async () => { expect(await result.current.refreshSharedPlans()).toBe(true) })
    expect(result.current.loadError).toBe('')
    expect(result.current.data.customerPlans).toEqual(previous.customerPlans)
  })

  it.each([403, 503])('handles full reload failure %s with the same rejection boundary', async (status) => {
    const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
    let fail = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (fail && String(input).endsWith('/plan-amplifications')) return new Response(JSON.stringify({ message: '无法读取计划' }), { status })
      return new Response(JSON.stringify({ rows: [{ id: 'PLAN-READ-REGRESSION' }] }), { status: 200 })
    }))
    const { result } = renderHook(() => useAppData({ user }))
    await waitFor(() => expect(result.current.loading).toBe(false))
    const previous = result.current.data
    fail = true
    await act(async () => { await expect(result.current.reload()).rejects.toThrow() })
    expect(result.current.loadError).not.toBe('')
    expect(result.current.data.customerPlans).toEqual(status >= 500 ? previous.customerPlans : [])
    expect(result.current.data.products).toEqual(status >= 500 ? previous.products : [])
  })
})

it('updates common data on focus without replacing operational collections or clearing drafts on a read failure', async () => {
  const user: User = { id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }
  let fresh = false, fail = false
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/products')) {
      if (fail) return new Response(JSON.stringify({ message: '共同资料读取失败' }), { status: 503 })
      return new Response(JSON.stringify({ rows: fresh ? [{ id: 'new-product' }] : [] }), { status: 200 })
    }
    return rowsResponse()
  })
  const { result } = renderHook(() => useAppData({ user }))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const plans = result.current.data.customerPlans
  fresh = true
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(result.current.data.products).toEqual([{ id: 'new-product' }])
  expect(result.current.data.customerPlans).toBe(plans)
  fail = true
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(result.current.commonDataError).toBe('共同资料读取失败')
  expect(result.current.data.products).toEqual([{ id: 'new-product' }])
  expect(result.current.loadError).toBe('')
})
