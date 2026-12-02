import { act, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOADING_SETTLE_FADE_THRESHOLD_MS, TRADA_MOTION_DURATION_MS } from '@trada/ui/motion'
import { ContentRefreshTransition } from './ContentRefreshTransition'

const sharedMotionCss = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/motion.css'), 'utf8')

function setWindowScrollPosition({ x, y }: { x: number; y: number }) {
  Object.defineProperty(window, 'scrollX', { configurable: true, value: x })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  window.dispatchEvent(new Event('scroll'))
}

describe('ContentRefreshTransition', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('restores the previous scroll position when the transition key changes', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const { rerender } = render(
      <ContentRefreshTransition transitionKey="week">
        <section>周线性</section>
      </ContentRefreshTransition>,
    )

    setWindowScrollPosition({ x: 12, y: 640 })
    rerender(
      <ContentRefreshTransition transitionKey="daily">
        <section>日线性</section>
      </ContentRefreshTransition>,
    )

    expect(scrollTo).toHaveBeenCalledWith({ top: 640, left: 12, behavior: 'auto' })
  })

  it('can be used without scroll preservation', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const { rerender } = render(
      <ContentRefreshTransition preserveScroll={false} transitionKey="one">
        <section>one</section>
      </ContentRefreshTransition>,
    )

    setWindowScrollPosition({ x: 0, y: 320 })
    rerender(
      <ContentRefreshTransition preserveScroll={false} transitionKey="two">
        <section>two</section>
      </ContentRefreshTransition>,
    )

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('applies the shared Trada motion class during a keyed refresh', () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const { container, rerender } = render(
      <ContentRefreshTransition transitionKey="coverage">
        <section>供货总览</section>
      </ContentRefreshTransition>,
    )

    const root = container.firstElementChild
    expect(root).toHaveClass('content-refresh-transition')
    expect(root).toHaveClass('trada-content-transition')
    expect(root).not.toHaveClass('trada-content-transition--animating')

    rerender(
      <ContentRefreshTransition transitionKey="matrix">
        <section>全盘透视</section>
      </ContentRefreshTransition>,
    )

    expect(root).toHaveClass('trada-content-transition--animating')
    expect(root).toHaveClass('trada-content-transition--pulse-b')

    rerender(
      <ContentRefreshTransition transitionKey="demands">
        <section>计划与订单</section>
      </ContentRefreshTransition>,
    )

    expect(root).toHaveClass('trada-content-transition--animating')
    expect(root).toHaveClass('trada-content-transition--pulse-a')

    act(() => {
      vi.advanceTimersByTime(TRADA_MOTION_DURATION_MS.page)
    })

    // Cleanup fallback waits beyond the 700ms CSS duration so the animation is never cut short.
    expect(root).toHaveClass('trada-content-transition--animating')

    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect(root).not.toHaveClass('trada-content-transition--animating')
  })

  it('keeps sidebar page switches visibly animated without creating a fixed containing block', () => {
    expect(sharedMotionCss).toContain('.trada-content-transition--animating > *')
    expect(sharedMotionCss).toContain('@keyframes trada-motion-view-content-enter')
    expect(sharedMotionCss).not.toContain('will-change: opacity, transform;')
    expect(sharedMotionCss).toContain('@view-transition')
  })

  it('provides a shared animated route-loading surface for lazy page fallbacks', () => {
    expect(sharedMotionCss).toContain('.trada-route-loading')
    expect(sharedMotionCss).toContain('.trada-route-loading::before')
    expect(sharedMotionCss).toContain('@keyframes trada-motion-route-loading-pulse')
  })

  it('slides page skeleton immediately when loading and settles real content gently after long wait', () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const { container, rerender } = render(
      <ContentRefreshTransition ready={true} transitionKey="view-a">
        <section>视图 A</section>
      </ContentRefreshTransition>,
    )

    const root = container.firstElementChild
    rerender(
      <ContentRefreshTransition ready={false} transitionKey="view-b">
        <div className="loading-state loading-state--page trada-page-skeleton">加载中…</div>
      </ContentRefreshTransition>,
    )
    expect(root).toHaveClass('trada-content-transition--animating')
    expect(root).not.toHaveClass('trada-content-transition--settled')

    act(() => {
      vi.advanceTimersByTime(LOADING_SETTLE_FADE_THRESHOLD_MS + 40)
    })

    rerender(
      <ContentRefreshTransition ready={true} transitionKey="view-b">
        <section>视图 B</section>
      </ContentRefreshTransition>,
    )

    expect(root).toHaveClass('trada-content-transition--animating')
    expect(root).toHaveClass('trada-content-transition--settled')
    expect(root).not.toHaveClass('trada-content-transition--dir-forward')
  })
})
