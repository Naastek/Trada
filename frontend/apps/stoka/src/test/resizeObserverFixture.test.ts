import { afterEach, describe, expect, it, vi } from 'vitest'
import { installResizeObserverFixture } from './resizeObserverFixture'

afterEach(() => vi.unstubAllGlobals())

describe('ResizeObserver fixture subscriptions', () => {
  it('tracks unique targets and releases only the requested subscription', () => {
    const fixture = installResizeObserverFixture()
    const first = document.createElement('div')
    const second = document.createElement('div')
    const observer = new ResizeObserver(() => {})
    observer.observe(first)
    observer.observe(first)
    observer.observe(second)
    expect(fixture.activeTargets()).toEqual([first, second])
    observer.unobserve(first)
    expect(fixture.activeTargets()).toEqual([second])
    observer.disconnect()
    expect(fixture.activeTargets()).toEqual([])
    observer.disconnect()
    observer.unobserve(first)
    expect(fixture.activeTargets()).toEqual([])
  })

  it('keeps observer instances and successive test fixtures independent', () => {
    const fixture = installResizeObserverFixture()
    const target = document.createElement('div')
    const first = new ResizeObserver(() => {})
    const second = new ResizeObserver(() => {})
    first.observe(target)
    second.observe(target)
    first.disconnect()
    expect(fixture.activeTargets()).toEqual([target])
    const next = installResizeObserverFixture()
    expect(next.activeTargets()).toEqual([])
    expect(fixture.activeTargets()).toEqual([target])
    second.disconnect()
    expect(fixture.activeTargets()).toEqual([])
  })
})
