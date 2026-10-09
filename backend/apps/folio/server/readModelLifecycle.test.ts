import { afterEach, expect, it, vi } from 'vitest'
import { createReadModelLifecycle } from './readModelLifecycle.js'

afterEach(() => vi.useRealTimers())
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
it('paused runtime creates no tasks, including during shutdown', async () => {
  vi.useFakeTimers()
  const refresh = vi.fn(async () => {}); const project = vi.fn(async () => {}); const close = vi.fn(); const drain = vi.fn(async () => {})
  const life = createReadModelLifecycle({ paused: true, intervalMs: 15_000, refresh, project, close, drain })
  life.startBackground(); await vi.advanceTimersByTimeAsync(120_000); await life.stop()
  expect(refresh).not.toHaveBeenCalled(); expect(project).not.toHaveBeenCalled()
  expect(drain).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0)
})
it('stops scheduling before HTTP drain and keeps storage open for in-flight refresh and HTTP operations', async () => {
  vi.useFakeTimers()
  const collection = deferred(); const http = deferred(); const close = vi.fn()
  const refresh = vi.fn(() => collection.promise); const project = vi.fn(async () => {})
  const drain = vi.fn(() => http.promise)
  const life = createReadModelLifecycle({ paused: false, intervalMs: 15_000, refresh, project, close, drain })
  life.startBackground(); life.startBackground(); await Promise.resolve()
  expect(refresh).toHaveBeenCalledOnce()
  life.pauseScheduling(); await vi.advanceTimersByTimeAsync(120_000)
  expect(refresh).toHaveBeenCalledOnce(); expect(project).not.toHaveBeenCalled(); expect(drain).not.toHaveBeenCalled()
  const stopped = life.stop(); expect(life.stop()).toBe(stopped)
  expect(close).not.toHaveBeenCalled()
  collection.resolve(); await vi.advanceTimersByTimeAsync(0)
  expect(drain).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled()
  http.resolve(); await stopped; expect(close).toHaveBeenCalledOnce()
  life.startBackground(); await vi.advanceTimersByTimeAsync(120_000)
  expect(refresh).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0)
})
it('rejects unsafe polling intervals', () => {
  expect(() => createReadModelLifecycle({ paused: false, intervalMs: 1, refresh: async () => {}, project: async () => {}, drain: async () => {}, close: () => {} })).toThrow('interval')
})
