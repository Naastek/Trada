import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CanvasHTMLAttributes,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import {
  applyTopDownCascade,
  clearCascadeTargets,
  prefersReducedMotion,
  TRADA_PAGE_CASCADE_DURATION_MS,
  TRADA_PAGE_SETTLE_DURATION_MS,
  TRADA_TAB_CASCADE_DURATION_MS,
} from './cascade'
import {
  createCharWave,
  type CharWaveController,
  type CharWaveMode,
  type CharWaveOptions,
  type CharWaveScheme,
  type CharWaveTelemetry,
} from './charWave'
import {
  createRimTraceController,
  type RimTraceController,
  type RimTraceOptions,
} from './rimTrace'

export { createCharWave, createRimTraceController }
export type {
  CharWaveController,
  CharWaveMode,
  CharWaveOptions,
  CharWaveScheme,
  CharWaveTelemetry,
  RimTraceController,
  RimTraceOptions,
}

export const TRADA_MOTION_DURATION_MS = {
  micro: 120,
  fast: 160,
  panel: 220,
  tab: TRADA_TAB_CASCADE_DURATION_MS,
  page: TRADA_PAGE_CASCADE_DURATION_MS,
} as const

/** Extra cleanup buffer beyond CSS transition duration so animating classes are never stripped mid-flight. */
const TRANSITION_CLEANUP_BUFFER_MS = 120

/** Wait threshold (ms) after which late-arriving real content replaces a page skeleton with a gentler top-down settle cascade. */
export const LOADING_SETTLE_FADE_THRESHOLD_MS = 650

export type MotionTransitionDirection = 'forward' | 'backward'

export type MotionSurfaceVariant = 'panel' | 'dialog' | 'drawer' | 'popover' | 'tooltip' | 'toast' | 'notice'
export type MotionListVariant = 'default' | 'compact'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

const VIEW_LOADING_PLACEHOLDER_SELECTOR = [
  '.trada-fullscreen-state--loading',
  '.trada-route-loading',
  '.loading-state--page',
  '.trada-page-skeleton',
  '[data-trada-view-loading="true"]',
].join(',')

function isNodeInHiddenSubtree(node: Element, boundary: HTMLElement): boolean {
  let current: Element | null = node
  while (current && current !== boundary) {
    if (current instanceof HTMLElement) {
      if (current.hidden || current.style.display === 'none' || current.getAttribute('aria-hidden') === 'true') {
        return true
      }
    }
    current = current.parentElement
  }
  return false
}

function isTransitionSubtreeLoading(container: HTMLElement | null): boolean {
  if (!container) return false
  if (container.childElementCount === 0 && !(container.textContent?.trim())) return true
  const matches = container.querySelectorAll(VIEW_LOADING_PLACEHOLDER_SELECTOR)
  for (let index = 0; index < matches.length; index += 1) {
    const node = matches.item(index)
    if (node && !isNodeInHiddenSubtree(node, container)) return true
  }
  return false
}

function hasVisibleSubtreeContent(container: HTMLElement | null): boolean {
  if (!container) return false
  if (container.childElementCount === 0 && !(container.textContent?.trim())) return false
  for (let index = 0; index < container.children.length; index += 1) {
    const child = container.children.item(index)
    if (child && !isNodeInHiddenSubtree(child, container)) return true
  }
  return Boolean(container.textContent?.trim())
}

export function ContentRefreshTransition({
  children,
  className = '',
  direction,
  preserveScroll = true,
  ready,
  transitionDurationMs = TRADA_MOTION_DURATION_MS.page,
  transitionIndex,
  transitionKey,
}: {
  children: ReactNode
  className?: string
  /** Optional explicit order direction; defaults to 'forward' or derived from transitionIndex. */
  direction?: MotionTransitionDirection
  preserveScroll?: boolean
  /** Optional explicit readiness signal; when false, shows skeleton immediately and smoothly cascades real content once ready becomes true. */
  ready?: boolean
  transitionDurationMs?: number
  /** Optional numeric order index; when supplied without explicit direction, derives forward/backward automatically. */
  transitionIndex?: number
  transitionKey: string | number
}) {
  const transitionRef = useRef<HTMLDivElement>(null)
  const viewPositions = useRef(new Map<string | number, { top: number; left: number }>())
  const previousKeyRef = useRef(transitionKey)
  const previousIndexRef = useRef(transitionIndex)
  const pendingRevealRef = useRef(false)
  const skeletonShownRef = useRef(false)
  const loadingWaitStartedAtRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const pulseRef = useRef<0 | 1>(0)
  const activeCascadeNodesRef = useRef<HTMLElement[]>([])
  const scrollYRef = useRef(0)
  const scrollXRef = useRef(0)
  const [animating, setAnimating] = useState(false)
  const [cascadeActive, setCascadeActive] = useState(false)
  const [settledFade, setSettledFade] = useState(false)
  const [activeDirection, setActiveDirection] = useState<MotionTransitionDirection>(direction ?? 'forward')
  const [pulse, setPulse] = useState<0 | 1>(0)

  const clearAnimationTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const resetActiveCascade = () => {
    clearCascadeTargets(activeCascadeNodesRef.current)
  }

  const triggerEntrance = ({
    durationMs = transitionDurationMs,
    fadeOnly = false,
  }: {
    durationMs?: number
    fadeOnly?: boolean
  } = {}) => {
    clearAnimationTimer()
    if (prefersReducedMotion()) {
      resetActiveCascade()
      setAnimating(false)
      setCascadeActive(false)
      setSettledFade(false)
      return
    }
    const nextPulse: 0 | 1 = pulseRef.current === 0 ? 1 : 0
    pulseRef.current = nextPulse
    const stamped = applyTopDownCascade(transitionRef.current, activeCascadeNodesRef.current, {
      durationMs,
      pulse: nextPulse,
      settled: fadeOnly,
    })
    const containerEl = transitionRef.current
    if (containerEl) {
      containerEl.classList.add('content-refresh-transition--animating', 'trada-content-transition--animating')
      containerEl.classList.toggle('trada-content-transition--cascade', stamped.length > 0)
      containerEl.classList.toggle('trada-content-transition--settled', fadeOnly)
      containerEl.classList.toggle('trada-content-transition--pulse-a', nextPulse === 0)
      containerEl.classList.toggle('trada-content-transition--pulse-b', nextPulse === 1)
    }
    setSettledFade(fadeOnly)
    setCascadeActive(stamped.length > 0)
    setAnimating(true)
    setPulse(nextPulse)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      resetActiveCascade()
      setAnimating(false)
      setCascadeActive(false)
      setSettledFade(false)
    }, durationMs + TRANSITION_CLEANUP_BUFFER_MS)
  }

  const triggerRealContentHandoff = () => {
    const waitedMs = loadingWaitStartedAtRef.current === null ? 0 : Date.now() - loadingWaitStartedAtRef.current
    const hadVisibleSkeleton = skeletonShownRef.current
    pendingRevealRef.current = false
    skeletonShownRef.current = false
    loadingWaitStartedAtRef.current = null
    if (hadVisibleSkeleton || waitedMs >= LOADING_SETTLE_FADE_THRESHOLD_MS) {
      triggerEntrance({
        durationMs: Math.min(transitionDurationMs, TRADA_PAGE_SETTLE_DURATION_MS),
        fadeOnly: true,
      })
      return
    }
    const blendedDurationMs = Math.min(
      transitionDurationMs,
      Math.max(120, transitionDurationMs - Math.round(waitedMs * 0.25)),
    )
    triggerEntrance({
      durationMs: blendedDurationMs,
      fadeOnly: false,
    })
  }

  useEffect(() => () => {
    clearAnimationTimer()
    resetActiveCascade()
  }, [])

  useEffect(() => {
    function rememberScroll() {
      scrollYRef.current = window.scrollY
      scrollXRef.current = window.scrollX
    }

    rememberScroll()
    window.addEventListener('scroll', rememberScroll, { passive: true })
    return () => window.removeEventListener('scroll', rememberScroll)
  }, [])

  useLayoutEffect(() => {
    if (preserveScroll) return
    const viewport = transitionRef.current?.closest<HTMLElement>('.app-shell__main-viewport')
    if (!viewport) return

    const position = viewPositions.current.get(transitionKey)
    viewport.scrollTop = position?.top ?? 0
    viewport.scrollLeft = position?.left ?? 0
    function remember() {
      if (viewport) viewPositions.current.set(transitionKey, { top: viewport.scrollTop, left: viewport.scrollLeft })
    }
    viewport.addEventListener('scroll', remember, { passive: true })
    return () => viewport.removeEventListener('scroll', remember)
  }, [preserveScroll, transitionKey])

  useLayoutEffect(() => {
    if (previousKeyRef.current === transitionKey) {
      previousIndexRef.current = transitionIndex
      return undefined
    }

    const prevIndex = previousIndexRef.current
    previousKeyRef.current = transitionKey
    previousIndexRef.current = transitionIndex
    const resolvedDirection: MotionTransitionDirection =
      direction ??
      (typeof transitionIndex === 'number' && typeof prevIndex === 'number' && transitionIndex < prevIndex
        ? 'backward'
        : 'forward')
    setActiveDirection(resolvedDirection)

    clearAnimationTimer()
    resetActiveCascade()
    if (preserveScroll) {
      window.scrollTo({ top: scrollYRef.current, left: scrollXRef.current, behavior: 'auto' })
    }

    const container = transitionRef.current
    const currentlyLoading = ready === false || isTransitionSubtreeLoading(container)

    if (!currentlyLoading) {
      pendingRevealRef.current = false
      skeletonShownRef.current = false
      loadingWaitStartedAtRef.current = null
      triggerEntrance({ durationMs: transitionDurationMs, fadeOnly: false })
      return undefined
    }

    // Immediately slide in the lightweight page skeleton / frame without waiting,
    // while observing in parallel for real content arrival to seamlessly settle it in.
    pendingRevealRef.current = true
    loadingWaitStartedAtRef.current = Date.now()
    if (hasVisibleSubtreeContent(container)) {
      skeletonShownRef.current = true
      triggerEntrance({ durationMs: transitionDurationMs, fadeOnly: false })
    } else {
      skeletonShownRef.current = false
      setAnimating(false)
      setCascadeActive(false)
      setSettledFade(false)
    }

    if (!container || typeof MutationObserver === 'undefined') return undefined

    const observer = new MutationObserver(() => {
      if (!pendingRevealRef.current) {
        observer.disconnect()
        return
      }
      if (ready === false) return
      if (!isTransitionSubtreeLoading(container)) {
        observer.disconnect()
        triggerRealContentHandoff()
      }
    })
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'style', 'data-trada-view-loading'],
    })
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preserveScroll, transitionDurationMs, transitionKey])

  useLayoutEffect(() => {
    if (!pendingRevealRef.current || ready !== true) return
    if (isTransitionSubtreeLoading(transitionRef.current)) return
    triggerRealContentHandoff()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  return (
    <div
      ref={transitionRef}
      className={classNames([
        'content-refresh-transition',
        'trada-content-transition',
        animating && 'content-refresh-transition--animating',
        animating && 'trada-content-transition--animating',
        animating && cascadeActive && 'trada-content-transition--cascade',
        animating && settledFade && 'trada-content-transition--settled',
        animating && !settledFade && (activeDirection === 'backward' ? 'trada-content-transition--dir-backward' : 'trada-content-transition--dir-forward'),
        animating && (pulse === 0 ? 'trada-content-transition--pulse-a' : 'trada-content-transition--pulse-b'),
        className,
      ])}
    >
      {children}
    </div>
  )
}

export function MotionSurface({
  as: Component = 'div',
  children,
  className,
  ref,
  variant = 'panel',
  ...props
}: HTMLAttributes<HTMLElement> & {
  as?: ElementType
  children: ReactNode
  ref?: Ref<HTMLElement>
  variant?: MotionSurfaceVariant
}) {
  return (
    <Component
      {...props}
      className={classNames(['trada-motion-surface', `trada-motion-surface--${variant}`, className])}
      ref={ref}
    >
      {children}
    </Component>
  )
}

export function MotionList({
  as: Component = 'div',
  children,
  className,
  variant = 'default',
  ...props
}: HTMLAttributes<HTMLElement> & {
  as?: ElementType
  children: ReactNode
  variant?: MotionListVariant
}) {
  return (
    <Component
      {...props}
      className={classNames([
        'trada-motion-list',
        variant !== 'default' && `trada-motion-list--${variant}`,
        className,
      ])}
    >
      {children}
    </Component>
  )
}

export interface CharWaveCanvasProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'children'> {
  mode?: CharWaveMode
  scheme?: CharWaveScheme
  paused?: boolean
  foregroundSelector?: string
  onControllerReady?: (controller: CharWaveController | null) => void
}

/** Reusable subtle light-silver / dark-slate alphanumeric ocean wave canvas for portal surfaces. */
export function CharWaveCanvas({
  mode = 'flow',
  scheme = 'light',
  paused = false,
  foregroundSelector,
  onControllerReady,
  className,
  ...rest
}: CharWaveCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const controllerRef = useRef<CharWaveController | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const controller = createCharWave(canvas, { mode, scheme, paused, foregroundSelector })
    controllerRef.current = controller
    onControllerReady?.(controller)
    return () => {
      controller.destroy()
      controllerRef.current = null
      onControllerReady?.(null)
    }
    // Re-create only when foregroundSelector changes; mode/scheme/paused update live below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foregroundSelector])

  useEffect(() => {
    controllerRef.current?.update({ mode, scheme, paused })
  }, [mode, scheme, paused])

  return (
    <canvas
      {...rest}
      aria-hidden="true"
      className={classNames(['trada-charwave-canvas', className])}
      ref={canvasRef}
    />
  )
}

/** React hook wiring proximity hairline specular rim-trace for .trada-specular-card / .specular-card grids. */
export function useRimTrace(
  rootRef?: RefObject<ParentNode | null>,
  options: Omit<RimTraceOptions, 'root'> & { enabled?: boolean } = {},
) {
  const { enabled = true, selector, proximityRadius } = options
  const controllerRef = useRef<RimTraceController | null>(null)

  useEffect(() => {
    if (!enabled) return undefined
    const controller = createRimTraceController({
      root: rootRef?.current ?? document,
      selector,
      proximityRadius,
    })
    controllerRef.current = controller
    return () => {
      controller.destroy()
      controllerRef.current = null
    }
  }, [enabled, proximityRadius, rootRef, selector])

  return controllerRef
}
