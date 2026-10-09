import { afterEach, expect, it, vi } from 'vitest'
import { parseBackgroundMode, startBackgroundWork } from './backgroundWork.js'

afterEach(() => vi.useRealTimers())
function workers() {
  const stopSync = vi.fn(async () => {})
  return {
    stopSync,
    intervalMs: 30_000,
    sync: { start: vi.fn(() => stopSync) },
    subscription: { check: vi.fn(async () => {}) },
    inboxes: [{ process: vi.fn(async () => {}), close: vi.fn(async () => {}) }],
    projection: { run: vi.fn(async () => {}) },
  }
}
it('rejects an unknown operational mode instead of silently resuming writers', () => {
  expect(parseBackgroundMode(undefined)).toBe('active')
  expect(parseBackgroundMode(' paused ')).toBe('paused')
  expect(() => parseBackgroundMode('pause')).toThrow('FOLIO_BACKGROUND_MODE')
})
it('paused startup, timer advancement and shutdown never invoke background work', async () => {
  vi.useFakeTimers()
  const work = workers()
  const lifecycle = startBackgroundWork({ ...work, mode: 'paused' })
  await vi.advanceTimersByTimeAsync(600_000)
  await Promise.all([lifecycle.stop(), lifecycle.stop()])
  expect(work.sync.start).not.toHaveBeenCalled()
  expect(work.stopSync).not.toHaveBeenCalled()
  expect(work.subscription.check).not.toHaveBeenCalled()
  expect(work.inboxes[0].process).not.toHaveBeenCalled()
  expect(work.projection.run).not.toHaveBeenCalled()
  expect(work.inboxes[0].close).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
it('active mode preserves polling and drains work exactly once before final projection', async () => {
  vi.useFakeTimers()
  const work = workers()
  let finishInbox!: () => void
  work.inboxes[0].close.mockImplementation(() => new Promise<void>(resolve => { finishInbox = resolve }))
  const lifecycle = startBackgroundWork({ ...work, mode: 'active' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(work.sync.start).toHaveBeenCalledWith(30_000)
  expect(work.subscription.check).toHaveBeenCalledTimes(1)
  expect(work.inboxes[0].process).toHaveBeenCalledTimes(5)
  expect(work.projection.run).toHaveBeenCalledTimes(1)
  const stopping = lifecycle.stop()
  expect(lifecycle.stop()).toBe(stopping)
  expect(work.stopSync).toHaveBeenCalledTimes(1)
  finishInbox(); await stopping
  expect(work.stopSync).toHaveBeenCalledTimes(1)
  expect(work.projection.run).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(work.inboxes[0].process).toHaveBeenCalledTimes(5)
  expect(vi.getTimerCount()).toBe(0)
})

it('quiesces immediately while HTTP drains, then waits for the outstanding subscription', async () => {
  vi.useFakeTimers()
  const work = workers()
  let finishSubscription!: () => void
  work.subscription.check.mockImplementation(() => new Promise<void>(resolve => { finishSubscription = resolve }))
  const lifecycle = startBackgroundWork({ ...work, mode: 'active' })
  lifecycle.pauseScheduling()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(work.subscription.check).toHaveBeenCalledTimes(1)
  expect(work.inboxes[0].process).toHaveBeenCalledTimes(1)
  expect(work.inboxes[0].close).not.toHaveBeenCalled()
  expect(work.stopSync).toHaveBeenCalledTimes(1)
  expect(work.projection.run).not.toHaveBeenCalled()
  let stopped = false
  const stopping = lifecycle.stop().then(() => { stopped = true })
  await Promise.resolve(); expect(stopped).toBe(false)
  finishSubscription(); await stopping
  expect(work.projection.run).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
