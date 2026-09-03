// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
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
    expect(result.current.loadError).toBe('')
  })
})
