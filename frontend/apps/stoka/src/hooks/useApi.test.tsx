import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useApi } from './useApi'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const initialRows: { rows: Array<{ id: string }> } = { rows: [] }

describe('useApi', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('records the last successful sync time', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [{ id: 'ROW-1' }] }))

    const { result } = renderHook(() => useApi<{ rows: Array<{ id: string }> }>('/api/example', initialRows))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.data.rows).toHaveLength(1)
    })
    expect(result.current.lastSyncedAt).toBeInstanceOf(Date)
  })
})
