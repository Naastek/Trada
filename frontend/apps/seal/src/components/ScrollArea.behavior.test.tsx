import { fireEvent, render, waitFor } from '@testing-library/react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { describe, expect, it, vi } from 'vitest'

function setFixedDimension(element: HTMLElement, property: string, value: number) {
  Object.defineProperty(element, property, { configurable: true, value })
}

describe('shared ScrollArea behavior', () => {
  it('keeps track, thumb, keyboard, drag, resize, and idle-hide behavior synchronized', async () => {
    const { container, unmount } = render(
      <ScrollArea autoHideDelay={200} viewportProps={{ 'aria-label': '测试滚动区域', tabIndex: 0 }}>
        <div>可滚动内容</div>
      </ScrollArea>,
    )
    const root = container.querySelector('.trada-scroll-area') as HTMLElement
    const viewport = container.querySelector('.trada-scroll-area__viewport') as HTMLDivElement
    const verticalTrack = container.querySelector('.trada-scroll-area__track--vertical') as HTMLDivElement
    const horizontalTrack = container.querySelector('.trada-scroll-area__track--horizontal') as HTMLDivElement
    const verticalThumb = verticalTrack.querySelector('[role="scrollbar"]') as HTMLDivElement
    const horizontalThumb = horizontalTrack.querySelector('[role="scrollbar"]') as HTMLDivElement
    let scrollHeight = 500

    setFixedDimension(viewport, 'clientHeight', 100)
    setFixedDimension(viewport, 'clientWidth', 100)
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    setFixedDimension(viewport, 'scrollWidth', 400)
    setFixedDimension(verticalTrack, 'clientHeight', 100)
    setFixedDimension(horizontalTrack, 'clientWidth', 100)
    vi.spyOn(verticalTrack, 'getBoundingClientRect').mockReturnValue({
      bottom: 100, height: 100, left: 0, right: 10, top: 0, width: 10, x: 0, y: 0, toJSON: () => ({}),
    })
    vi.spyOn(horizontalTrack, 'getBoundingClientRect').mockReturnValue({
      bottom: 10, height: 10, left: 0, right: 100, top: 0, width: 100, x: 0, y: 0, toJSON: () => ({}),
    })

    fireEvent.scroll(viewport)
    await waitFor(() => expect(verticalThumb).toHaveAttribute('aria-valuemax', '400'))
    expect(horizontalThumb).toHaveAttribute('aria-valuemax', '300')
    expect(root).toHaveAttribute('data-scrollbars-visible', 'true')

    fireEvent.pointerDown(verticalTrack, { clientY: 50, pointerId: 1 })
    expect(viewport.scrollTop).toBeCloseTo(200, 0)

    fireEvent.keyDown(verticalThumb, { key: 'Home' })
    expect(viewport.scrollTop).toBe(0)
    fireEvent.keyDown(verticalThumb, { key: 'ArrowDown' })
    expect(viewport.scrollTop).toBe(40)
    fireEvent.keyDown(verticalThumb, { key: 'PageDown' })
    expect(viewport.scrollTop).toBe(140)
    fireEvent.keyDown(verticalThumb, { key: 'End' })
    expect(viewport.scrollTop).toBe(400)

    fireEvent.keyDown(horizontalThumb, { key: 'Home' })
    fireEvent.keyDown(horizontalThumb, { key: 'ArrowRight' })
    expect(viewport.scrollLeft).toBe(40)

    Object.defineProperties(verticalThumb, {
      hasPointerCapture: { configurable: true, value: vi.fn(() => true) },
      releasePointerCapture: { configurable: true, value: vi.fn() },
      setPointerCapture: { configurable: true, value: vi.fn() },
    })
    fireEvent.keyDown(verticalThumb, { key: 'Home' })
    fireEvent.pointerDown(verticalThumb, { clientY: 10, pointerId: 2 })
    fireEvent.pointerMove(verticalThumb, { clientY: 46, pointerId: 2 })
    expect(viewport.scrollTop).toBeCloseTo(200, 0)
    fireEvent.pointerUp(verticalThumb, { pointerId: 2 })
    expect(verticalThumb.releasePointerCapture).toHaveBeenCalledWith(2)

    scrollHeight = 900
    viewport.appendChild(document.createElement('div'))
    await waitFor(() => expect(verticalThumb).toHaveAttribute('aria-valuemax', '800'))

    vi.useFakeTimers()
    try {
      fireEvent.scroll(viewport)
      expect(root).toHaveAttribute('data-scrollbars-visible', 'true')
      vi.advanceTimersByTime(201)
      expect(root).toHaveAttribute('data-scrollbars-visible', 'false')

      const cancelAnimationFrame = vi.spyOn(window, 'cancelAnimationFrame')
      fireEvent.scroll(viewport)
      unmount()
      expect(cancelAnimationFrame).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
