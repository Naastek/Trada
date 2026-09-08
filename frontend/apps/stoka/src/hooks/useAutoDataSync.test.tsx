import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOKA_DATA_CHANGED_EVENT } from '../api/client'
import { useAutoDataSync } from './useAutoDataSync'

function Host({ reload }: { reload: () => Promise<unknown> }) { useAutoDataSync(reload); return null }
const changed = () => window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'feishu-sync' } }))

describe('useAutoDataSync', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  it('does not read on mount, elapsed time, focus, or visibility changes', async () => {
    vi.useFakeTimers()
    const reload = vi.fn(async () => undefined)
    render(<Host reload={reload} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3600000)
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(reload).not.toHaveBeenCalled()
  })
  it('refreshes for committed events even in a hidden tab', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const reload = vi.fn(async () => undefined)
    render(<Host reload={reload} />)
    await act(async () => { changed() })
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('queues a change received during a read and detaches on unmount', async () => {
    let complete!: () => void
    const reload = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve }))
      .mockResolvedValue(undefined)
    const view = render(<Host reload={reload} />)
    await act(async () => { changed(); changed(); changed() })
    expect(reload).toHaveBeenCalledTimes(1)
    await act(async () => { complete() })
    expect(reload).toHaveBeenCalledTimes(2)
    view.unmount()
    await act(async () => { changed() })
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
