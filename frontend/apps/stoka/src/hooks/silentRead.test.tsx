import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useApi } from './useApi'
import { useInspectionData } from '../pages/workbench/useInspectionData'

const empty = { rows: [] as string[] }
const payload = { rows: ['SKU-A'] }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
afterEach(() => vi.restoreAllMocks())

for (const [name, hook] of [['ordinary data', useApi], ['matrix data', useInspectionData]] as const) {
  describe(`${name} silent reads`, () => {
    it('keeps the data identity, last-success time and non-loading content during a deferred repeat read', async () => {
      let settle!: (response: Response) => void
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(payload)).mockImplementationOnce(() => new Promise((resolve) => { settle = resolve }))
      const { result } = renderHook(() => hook('/api/example', empty))
      await waitFor(() => expect(result.current.loading).toBe(false))
      const previousData = result.current.data
      const previousTime = result.current.lastSyncedAt
      let read!: Promise<unknown>
      act(() => { read = result.current.reload() })
      expect(result.current.loading).toBe(false)
      expect(result.current.refreshing).toBe(true)
      expect(result.current.data).toBe(previousData)
      expect(result.current.lastSyncedAt).toBe(previousTime)
      await act(async () => { settle(json(payload)); await read })
      expect(result.current.refreshing).toBe(false)
      expect(result.current.data).toBe(previousData)
    })

    it('keeps a transient failed snapshot with an error but clears it for a new query or revoked access', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(payload)).mockResolvedValueOnce(json({ message: '网络读取失败' }, 503)).mockResolvedValueOnce(json({ message: '权限不足' }, 403)).mockResolvedValueOnce(json({ message: '新查询失败' }, 500))
      const { result, rerender } = renderHook(({ url }) => hook(url, empty), { initialProps: { url: '/api/example?a' } })
      await waitFor(() => expect(result.current.data).toEqual(payload))
      const at = result.current.lastSyncedAt
      await act(async () => { await result.current.reload().catch(() => undefined) })
      expect(result.current.data).toEqual(payload)
      expect(result.current.error).toBe('网络读取失败')
      expect(result.current.lastSyncedAt).toBe(at)
      await act(async () => { await result.current.reload().catch(() => undefined) })
      expect(result.current.data).toEqual(empty)
      expect(result.current.lastSyncedAt).toBeNull()
      rerender({ url: '/api/example?b' })
      expect(result.current.error).toBe('')
      await waitFor(() => expect(result.current.error).toBe('新查询失败'))
      expect(result.current.data).toEqual(empty)
      expect(fetch).toHaveBeenCalledTimes(4)
    })
  })
}
