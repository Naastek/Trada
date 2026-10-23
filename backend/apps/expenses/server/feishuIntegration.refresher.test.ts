import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFeishuStateRefresher } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses Feishu state refresher', () => {
  it('coalesces overlapping refresh rounds and allows the next scheduled round', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolvePending) => { release = resolvePending })
    const source = {
      resumeQueuedEvents: vi.fn(() => pending),
      refreshSubmittedStatuses: vi.fn(() => pending),
    }
    const onError = vi.fn()
    const refresh = createFeishuStateRefresher(source, onError)

    const first = refresh()
    const overlapping = refresh()

    expect(overlapping).toBe(first)
    await vi.waitFor(() => {
      expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(1)
      expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(1)
    })
    release()
    await first
    await refresh()

    expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(2)
    expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })
})
