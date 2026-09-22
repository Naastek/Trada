import { afterEach, expect, it, vi } from 'vitest'
import { observeFolioCatalog } from './observeFolioCatalog'

let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const payload = (code: string) => new Response(JSON.stringify({ records: [{ id: 'same-id', code }], bindings: [], boundRecordIds: [] }))

it('refreshes another-page edits and newly assigned codes without remounting, pauses while hidden and disposes', async () => {
  vi.useFakeTimers()
  const fetcher = vi.fn().mockResolvedValueOnce(payload('')).mockResolvedValueOnce(payload('FL-123')).mockImplementation(async () => payload('FL-124'))
  vi.stubGlobal('fetch', fetcher)
  const value = vi.fn()
  stop = observeFolioCatalog('warehouses', value, vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(5000)
  expect(value.mock.calls[1][0].records[0].code).toBe('FL-123')
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await vi.advanceTimersByTimeAsync(10000)
  expect(fetcher).toHaveBeenCalledTimes(2)
  visibility.mockReturnValue('visible')
  window.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(0)
  expect(value.mock.calls[2][0].records[0].code).toBe('FL-124')
  stop()
  await vi.advanceTimersByTimeAsync(10000)
  window.dispatchEvent(new Event('focus'))
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('reports failed refreshes once per failure period, recovers and ignores a late response after disposal', async () => {
  vi.useFakeTimers()
  const fetcher = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', fetcher)
  const value = vi.fn(), error = vi.fn()
  stop = observeFolioCatalog('warehouses', value, error)
  await vi.advanceTimersByTimeAsync(10000)
  expect(error).toHaveBeenCalledTimes(1)
  fetcher.mockResolvedValueOnce(payload('FL-123'))
  await vi.advanceTimersByTimeAsync(5000)
  expect(value).toHaveBeenCalledTimes(1)
  let resolve!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
  await vi.advanceTimersByTimeAsync(5000)
  await vi.advanceTimersByTimeAsync(5000)
  stop()
  resolve(payload('stale'))
  await vi.advanceTimersByTimeAsync(0)
  expect(value).toHaveBeenCalledTimes(1)
})
