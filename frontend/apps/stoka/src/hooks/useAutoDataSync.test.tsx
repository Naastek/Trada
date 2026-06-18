import { act, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOKA_DATA_CHANGED_EVENT } from '../api/client'
import { useAutoDataSync } from './useAutoDataSync'

function Host({ reload, intervalMs = 60000 }: { reload: () => Promise<unknown>; intervalMs?: number }) {
  useAutoDataSync(reload, { intervalMs })
  return null
}

describe('useAutoDataSync', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reloads when Stoka data changes in the current browser', async () => {
    const reload = vi.fn(async () => undefined)

    render(<Host reload={reload} />)
    window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { calculationRunId: 'RUN-1' } }))

    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
  })

  it('polls while the page is visible', async () => {
    vi.useFakeTimers()
    const reload = vi.fn(async () => undefined)

    render(<Host reload={reload} intervalMs={1000} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(reload).toHaveBeenCalledTimes(1)
  })
})
