import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isBackgroundPreloadAllowed, useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'

function TestHarness({
  enabled,
  activeKey,
  items,
  initialDelayMs = 50,
  stepDelayMs = 20,
}: {
  enabled: boolean
  activeKey?: string | null
  items: readonly ChunkPreloadItem[]
  initialDelayMs?: number
  stepDelayMs?: number
}) {
  const { getPreloadProps } = useIdleChunkPreload({
    enabled,
    activeKey,
    items,
    initialDelayMs,
    idleTimeoutMs: 100,
    stepDelayMs,
  })
  return (
    <nav>
      {items.map((item) => (
        <button key={item.key} type="button" {...getPreloadProps(item.key)}>
          {item.key}
        </button>
      ))}
    </nav>
  )
}

describe('useIdleChunkPreload', () => {
  const originalConnection = (navigator as { connection?: unknown }).connection
  const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')
  const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalOnLine) Object.defineProperty(navigator, 'onLine', originalOnLine)
    if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden)
    Object.defineProperty(navigator, 'connection', { configurable: true, value: originalConnection })
  })

  it('does not preload when enabled is false', async () => {
    const loadA = vi.fn().mockResolvedValue({})
    render(<TestHarness enabled={false} activeKey="home" items={[{ key: 'a', load: loadA }]} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(loadA).not.toHaveBeenCalled()
  })

  it('preloads remaining items in priority order after bootstrap, skipping activeKey and deduplicating', async () => {
    const order: string[] = []
    const loadHome = vi.fn().mockImplementation(async () => {
      order.push('home')
    })
    const loadLow = vi.fn().mockImplementation(async () => {
      order.push('low')
    })
    const loadHigh = vi.fn().mockImplementation(async () => {
      order.push('high')
    })

    render(
      <TestHarness
        enabled
        activeKey="home"
        items={[
          { key: 'home', load: loadHome, priority: 0 },
          { key: 'low', load: loadLow, priority: 2 },
          { key: 'high', load: loadHigh, priority: 0 },
        ]}
      />,
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(loadHome).not.toHaveBeenCalled()
    expect(loadHigh).toHaveBeenCalledTimes(1)
    expect(loadLow).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['high', 'low'])
  })

  it('immediately preloads on hover/focus and skips that key in idle queue', async () => {
    const loadA = vi.fn().mockResolvedValue({})
    const loadB = vi.fn().mockResolvedValue({})

    const { getByRole } = render(
      <TestHarness
        enabled
        activeKey="home"
        items={[
          { key: 'a', load: loadA, priority: 0 },
          { key: 'b', load: loadB, priority: 1 },
        ]}
      />,
    )

    // Hover 'b' before initialDelayMs expires
    await act(async () => {
      getByRole('button', { name: 'b' }).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(loadB).toHaveBeenCalledTimes(1)
    expect(loadA).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(loadA).toHaveBeenCalledTimes(1)
    expect(loadB).toHaveBeenCalledTimes(1)
  })

  it('skips background preload on saveData, 2g/slow-2g, or offline', () => {
    expect(isBackgroundPreloadAllowed()).toBe(true)

    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    expect(isBackgroundPreloadAllowed()).toBe(false)

    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '2g' } })
    expect(isBackgroundPreloadAllowed()).toBe(false)

    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: 'slow-2g' } })
    expect(isBackgroundPreloadAllowed()).toBe(false)

    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '4g' } })
    expect(isBackgroundPreloadAllowed()).toBe(true)

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    expect(isBackgroundPreloadAllowed()).toBe(false)
  })

  it('pauses when document.hidden is true and resumes when visible', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    const loadA = vi.fn().mockResolvedValue({})

    render(<TestHarness enabled activeKey="home" items={[{ key: 'a', load: loadA }]} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(loadA).not.toHaveBeenCalled()

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(loadA).toHaveBeenCalledTimes(1)
  })
})
