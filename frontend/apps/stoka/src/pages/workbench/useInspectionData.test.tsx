import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useInspectionData } from './useInspectionData'

const empty = { value: 'empty' }
afterEach(() => vi.unstubAllGlobals())

describe('inspection query ownership', () => {
  it('hides old scenarios while loading and ignores late responses', async () => {
    const pending: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))))
    const { result, rerender } = renderHook(({ url }) => useInspectionData(url, empty), { initialProps: { url: '/api/scenario-a' } })
    rerender({ url: '/api/scenario-b' })
    expect(result.current.data).toEqual(empty)
    await act(async () => { pending[1](new Response(JSON.stringify({ value: 'B' }), { status: 200 })) })
    await waitFor(() => expect(result.current.data.value).toBe('B'))
    await act(async () => { pending[0](new Response(JSON.stringify({ value: 'A' }), { status: 200 })) })
    expect(result.current.data.value).toBe('B')
  })

  it('clears earlier results on API failure rather than showing them as the new scenario', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ value: 'A' }))).mockResolvedValueOnce(new Response(JSON.stringify({ message: '试算失败' }), { status: 400 })))
    const { result, rerender } = renderHook(({ url }) => useInspectionData(url, empty), { initialProps: { url: '/api/scenario-a' } })
    await waitFor(() => expect(result.current.data.value).toBe('A'))
    rerender({ url: '/api/scenario-b' })
    await waitFor(() => expect(result.current.error).toBe('试算失败'))
    expect(result.current.data).toEqual(empty)
  })
})
