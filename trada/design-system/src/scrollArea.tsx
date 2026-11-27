import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type ReactElement,
  type RefAttributes,
  type TextareaHTMLAttributes,
} from 'react'

type ScrollAxis = 'horizontal' | 'vertical'

interface ScrollMetrics {
  clientSize: number
  maxScroll: number
  scrollOffset: number
  scrollSize: number
  thumbOffset: number
  thumbSize: number
  trackSize: number
}

interface ScrollSurfaceProps extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'onScroll'> {
  as?: 'div' | 'main' | 'nav' | 'section' | 'aside' | 'article' | 'form' | 'fieldset'
  /** Time between the last scroll interaction and hiding the controls. */
  autoHideDelay?: number
  /** Root class; the forwarded ref always targets the scrollable viewport. */
  className?: string
  viewportClassName?: string
}

export type ScrollAreaProps = ScrollSurfaceProps & {
  viewportAs?: 'div'
  children: ReactNode
  viewportProps?: Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>
}

type TextareaScrollAreaProps = ScrollSurfaceProps & {
  viewportAs: 'textarea'
  children?: never
  viewportProps?: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'children' | 'className'>
}

const MIN_THUMB_SIZE = 28

function setBooleanData(element: HTMLElement, key: string, value: boolean) {
  element.dataset[key] = value ? 'true' : 'false'
}

/**
 * Project-owned scroll chrome. The viewport retains native wheel, touch and
 * keyboard scrolling, while the visible tracks and draggable thumbs are fully
 * rendered and controlled by Trada.
 */
const ScrollAreaControl = forwardRef<HTMLElement, ScrollAreaProps | TextareaScrollAreaProps>(function ScrollAreaControl(props, forwardedRef) {
  const {
  as: Root = 'div',
  autoHideDelay = 800,
  children,
  className,
  viewportClassName,
  viewportProps,
  viewportAs,
  ...rootProps
  } = props
  const generatedId = useId()
  const rootRef = useRef<HTMLElement>(null)
  const viewportRef = useRef<HTMLElement>(null)
  const horizontalTrackRef = useRef<HTMLDivElement>(null)
  const verticalTrackRef = useRef<HTMLDivElement>(null)
  const horizontalThumbRef = useRef<HTMLDivElement>(null)
  const verticalThumbRef = useRef<HTMLDivElement>(null)
  const hideTimerRef = useRef<number | undefined>(undefined)
  const frameRef = useRef<number | undefined>(undefined)
  const draggingAxisRef = useRef<ScrollAxis | null>(null)
  const dragStartRef = useRef({ pointer: 0, scroll: 0 })
  const metricsRef = useRef<Record<ScrollAxis, ScrollMetrics | null>>({
    horizontal: null,
    vertical: null,
  })
  const viewportId = viewportProps?.id ?? `trada-scroll-area-${generatedId.replaceAll(':', '')}`

  useImperativeHandle(forwardedRef, () => viewportRef.current as HTMLElement, [])

  function clearHideTimer() {
    if (hideTimerRef.current !== undefined) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = undefined
    }
  }

  function hideControls() {
    const root = rootRef.current
    const controlFocused = horizontalThumbRef.current === document.activeElement
      || verticalThumbRef.current === document.activeElement
    const trackHovered = horizontalTrackRef.current?.matches(':hover')
      || verticalTrackRef.current?.matches(':hover')
    if (!root || draggingAxisRef.current || controlFocused || trackHovered) return
    setBooleanData(root, 'scrollbarsVisible', false)
  }

  function scheduleHide() {
    clearHideTimer()
    hideTimerRef.current = window.setTimeout(hideControls, autoHideDelay)
  }

  function revealControls({ transient = true }: { transient?: boolean } = {}) {
    const root = rootRef.current
    if (!root) return
    setBooleanData(root, 'scrollbarsVisible', true)
    clearHideTimer()
    if (transient) scheduleHide()
  }

  function readMetrics(axis: ScrollAxis): ScrollMetrics | null {
    const viewport = viewportRef.current
    const track = axis === 'vertical' ? verticalTrackRef.current : horizontalTrackRef.current
    if (!viewport || !track) return null

    const clientSize = axis === 'vertical' ? viewport.clientHeight : viewport.clientWidth
    const scrollSize = axis === 'vertical' ? viewport.scrollHeight : viewport.scrollWidth
    const scrollOffset = axis === 'vertical' ? viewport.scrollTop : viewport.scrollLeft
    const trackSize = axis === 'vertical' ? track.clientHeight : track.clientWidth
    const maxScroll = Math.max(0, scrollSize - clientSize)
    const thumbSize = maxScroll > 0 && scrollSize > 0
      ? Math.min(trackSize, Math.max(MIN_THUMB_SIZE, trackSize * clientSize / scrollSize))
      : trackSize
    const thumbTravel = Math.max(0, trackSize - thumbSize)
    const thumbOffset = maxScroll > 0 ? thumbTravel * scrollOffset / maxScroll : 0

    return { clientSize, maxScroll, scrollOffset, scrollSize, thumbOffset, thumbSize, trackSize }
  }

  function updateMetrics() {
    const root = rootRef.current
    if (!root) return

    for (const axis of ['vertical', 'horizontal'] as const) {
      const metrics = readMetrics(axis)
      const thumb = axis === 'vertical' ? verticalThumbRef.current : horizontalThumbRef.current
      const track = axis === 'vertical' ? verticalTrackRef.current : horizontalTrackRef.current
      if (!metrics || !thumb || !track) continue

      metricsRef.current[axis] = metrics
      const scrollable = metrics.maxScroll > 1
      track.dataset.scrollable = scrollable ? 'true' : 'false'
      const viewport = viewportRef.current
      if (axis === 'vertical') {
        root.dataset.canScrollY = scrollable ? 'true' : 'false'
        if (viewport) viewport.dataset.canScrollY = scrollable ? 'true' : 'false'
      } else {
        root.dataset.canScrollX = scrollable ? 'true' : 'false'
        if (viewport) {
          viewport.dataset.canScrollX = scrollable ? 'true' : 'false'
          viewport.dataset.scrolledX = metrics.scrollOffset > 1 ? 'true' : 'false'
          viewport.dataset.scrolledXEnd = scrollable && metrics.scrollOffset < metrics.maxScroll - 1 ? 'true' : 'false'
        }
      }
      thumb.tabIndex = scrollable && viewportAs !== 'textarea' ? 0 : -1
      thumb.setAttribute('aria-hidden', scrollable ? 'false' : 'true')
      thumb.style.setProperty('--trada-scroll-thumb-size', `${metrics.thumbSize}px`)
      thumb.style.setProperty('--trada-scroll-thumb-offset', `${metrics.thumbOffset}px`)
      thumb.setAttribute('aria-valuemax', `${Math.round(metrics.maxScroll)}`)
      thumb.setAttribute('aria-valuenow', `${Math.round(metrics.scrollOffset)}`)
      thumb.setAttribute('aria-valuetext', metrics.maxScroll > 0
        ? `${Math.round(metrics.scrollOffset / metrics.maxScroll * 100)}%`
        : '0%')
    }
  }

  function queueMetricsUpdate() {
    if (frameRef.current !== undefined) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = undefined
      updateMetrics()
    })
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return undefined

    updateMetrics()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(queueMetricsUpdate)
    observer?.observe(viewport)
    for (const child of Array.from(viewport.children)) observer?.observe(child)

    const mutationObserver = new window.MutationObserver(() => {
      observer?.disconnect()
      observer?.observe(viewport)
      for (const child of Array.from(viewport.children)) observer?.observe(child)
      queueMetricsUpdate()
    })
    mutationObserver.observe(viewport, { childList: true, subtree: true, characterData: true })

    return () => {
      observer?.disconnect()
      mutationObserver.disconnect()
      clearHideTimer()
      if (frameRef.current !== undefined) window.cancelAnimationFrame(frameRef.current)
    }
  }, [])

  const textValue = viewportAs === 'textarea' ? props.viewportProps?.value : undefined
  useEffect(() => { updateMetrics() }, [textValue])

  function handleScroll() {
    queueMetricsUpdate()
    revealControls()
  }

  function scrollToOffset(axis: ScrollAxis, offset: number) {
    const viewport = viewportRef.current
    if (!viewport) return
    if (axis === 'vertical') viewport.scrollTop = offset
    else viewport.scrollLeft = offset
    queueMetricsUpdate()
    revealControls()
  }

  function handleTrackPointerDown(axis: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    const metrics = readMetrics(axis)
    if (!metrics || metrics.maxScroll <= 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const pointer = axis === 'vertical' ? event.clientY - rect.top : event.clientX - rect.left
    const thumbTravel = Math.max(1, metrics.trackSize - metrics.thumbSize)
    const targetOffset = (pointer - metrics.thumbSize / 2) / thumbTravel * metrics.maxScroll
    scrollToOffset(axis, Math.max(0, Math.min(metrics.maxScroll, targetOffset)))
  }

  function handleThumbPointerDown(axis: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    const viewport = viewportRef.current
    if (!viewport) return
    draggingAxisRef.current = axis
    const activeTrack = axis === 'vertical' ? verticalTrackRef.current : horizontalTrackRef.current
    if (activeTrack) setBooleanData(activeTrack, 'dragging', true)
    dragStartRef.current = {
      pointer: axis === 'vertical' ? event.clientY : event.clientX,
      scroll: axis === 'vertical' ? viewport.scrollTop : viewport.scrollLeft,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    revealControls({ transient: false })
  }

  function handleThumbPointerMove(axis: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) {
    if (draggingAxisRef.current !== axis || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const metrics = readMetrics(axis)
    if (!metrics || metrics.maxScroll <= 0) return
    const pointer = axis === 'vertical' ? event.clientY : event.clientX
    const pointerDelta = pointer - dragStartRef.current.pointer
    const thumbTravel = Math.max(1, metrics.trackSize - metrics.thumbSize)
    scrollToOffset(axis, dragStartRef.current.scroll + pointerDelta / thumbTravel * metrics.maxScroll)
  }

  function finishThumbDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (verticalTrackRef.current) setBooleanData(verticalTrackRef.current, 'dragging', false)
    if (horizontalTrackRef.current) setBooleanData(horizontalTrackRef.current, 'dragging', false)
    draggingAxisRef.current = null
    scheduleHide()
  }

  function handleThumbKeyDown(axis: ScrollAxis, event: ReactKeyboardEvent<HTMLDivElement>) {
    const metrics = readMetrics(axis)
    if (!metrics || metrics.maxScroll <= 0) return
    const line = 40
    let nextOffset: number | null = null
    if (event.key === 'Home') nextOffset = 0
    else if (event.key === 'End') nextOffset = metrics.maxScroll
    else if (event.key === 'PageUp') nextOffset = metrics.scrollOffset - metrics.clientSize
    else if (event.key === 'PageDown') nextOffset = metrics.scrollOffset + metrics.clientSize
    else if (event.key === 'ArrowUp' && axis === 'vertical') nextOffset = metrics.scrollOffset - line
    else if (event.key === 'ArrowDown' && axis === 'vertical') nextOffset = metrics.scrollOffset + line
    else if (event.key === 'ArrowLeft' && axis === 'horizontal') nextOffset = metrics.scrollOffset - line
    else if (event.key === 'ArrowRight' && axis === 'horizontal') nextOffset = metrics.scrollOffset + line
    if (nextOffset === null) return
    event.preventDefault()
    scrollToOffset(axis, Math.max(0, Math.min(metrics.maxScroll, nextOffset)))
  }

  const rootClassName = ['trada-scroll-area', className].filter(Boolean).join(' ')
  const mergedViewportClassName = ['trada-scroll-area__viewport', viewportClassName].filter(Boolean).join(' ')
  const rootStyle = rootProps.style as CSSProperties | undefined

  return (
    <Root
      {...rootProps}
      className={rootClassName}
      ref={(node: HTMLElement | null) => { rootRef.current = node }}
      style={rootStyle}
      onFocus={event => {
        rootProps.onFocus?.(event)
        revealControls({ transient: event.target !== horizontalThumbRef.current && event.target !== verticalThumbRef.current })
      }}
      onBlur={event => {
        rootProps.onBlur?.(event)
        if (!event.currentTarget.contains(event.relatedTarget)) scheduleHide()
      }}
      onPointerEnter={event => {
        rootProps.onPointerEnter?.(event)
        revealControls()
      }}
      onPointerLeave={event => {
        rootProps.onPointerLeave?.(event)
        scheduleHide()
      }}
      onPointerMove={event => {
        rootProps.onPointerMove?.(event)
        if (!draggingAxisRef.current) revealControls()
      }}
    >
      {props.viewportAs === 'textarea' ? <textarea
        {...props.viewportProps}
        className={mergedViewportClassName}
        id={viewportId}
        onInput={event => { props.viewportProps?.onInput?.(event); queueMetricsUpdate() }}
        onScroll={event => { handleScroll(); props.viewportProps?.onScroll?.(event) }}
        ref={node => { viewportRef.current = node }}
      /> : <div
        {...props.viewportProps}
        className={mergedViewportClassName}
        id={viewportId}
        onScroll={event => { handleScroll(); props.viewportProps?.onScroll?.(event) }}
        ref={node => { viewportRef.current = node }}
      >
        {children}
      </div>}
      <div
        className="trada-scroll-area__track trada-scroll-area__track--vertical"
        data-scrollable="false"
        onClick={event => event.stopPropagation()}
        onPointerDown={event => handleTrackPointerDown('vertical', event)}
        ref={verticalTrackRef}
      >
        <div
          aria-controls={viewportId}
          aria-label="纵向滚动"
          aria-orientation="vertical"
          aria-valuemin={0}
          className="trada-scroll-area__thumb"
          onKeyDown={event => handleThumbKeyDown('vertical', event)}
          onPointerCancel={finishThumbDrag}
          onPointerDown={event => handleThumbPointerDown('vertical', event)}
          onPointerMove={event => handleThumbPointerMove('vertical', event)}
          onPointerUp={finishThumbDrag}
          ref={verticalThumbRef}
          role="scrollbar"
          tabIndex={-1}
        />
      </div>
      <div
        className="trada-scroll-area__track trada-scroll-area__track--horizontal"
        data-scrollable="false"
        onClick={event => event.stopPropagation()}
        onPointerDown={event => handleTrackPointerDown('horizontal', event)}
        ref={horizontalTrackRef}
      >
        <div
          aria-controls={viewportId}
          aria-label="横向滚动"
          aria-orientation="horizontal"
          aria-valuemin={0}
          className="trada-scroll-area__thumb"
          onKeyDown={event => handleThumbKeyDown('horizontal', event)}
          onPointerCancel={finishThumbDrag}
          onPointerDown={event => handleThumbPointerDown('horizontal', event)}
          onPointerMove={event => handleThumbPointerMove('horizontal', event)}
          onPointerUp={finishThumbDrag}
          ref={horizontalThumbRef}
          role="scrollbar"
          tabIndex={-1}
        />
      </div>
      <div aria-hidden="true" className="trada-scroll-area__corner" />
    </Root>
  )
})


export const ScrollArea = ScrollAreaControl as {
  (props: ScrollAreaProps & RefAttributes<HTMLDivElement>): ReactElement | null
  (props: TextareaScrollAreaProps & RefAttributes<HTMLTextAreaElement>): ReactElement | null
}
