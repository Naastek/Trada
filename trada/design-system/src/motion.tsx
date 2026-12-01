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
  tab: 700,
  page: 700,
} as const

/** Extra cleanup buffer beyond CSS transition duration so animating classes are never stripped mid-flight. */
const TRANSITION_CLEANUP_BUFFER_MS = 160

/** Wait threshold (ms) after which deferred async reveal settles in place with fade-only (no horizontal slide). */
export const LOADING_SETTLE_FADE_THRESHOLD_MS = 180

export type MotionTransitionDirection = 'forward' | 'backward'

export type MotionSurfaceVariant = 'panel' | 'dialog' | 'drawer' | 'popover' | 'tooltip' | 'toast' | 'notice'
export type MotionListVariant = 'default' | 'compact'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

const VIEW_LOADING_PLACEHOLDER_SELECTOR = [
  '.trada-fullscreen-state--loading',
  '.trada-route-loading',
  '.loading-state:not(.loading-state--inline)',
  '[data-trada-view-loading="true"]',
  '[aria-busy="true"]:not(button):not([role="button"]):not(input):not(select):not(textarea)',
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
  /** Optional explicit horizontal slide direction; defaults to 'forward' (right-to-left entrance). */
  direction?: MotionTransitionDirection
  preserveScroll?: boolean
  /** Optional explicit readiness signal; when false, defers entrance animation until true. */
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
  const loadingWaitStartedAtRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const scrollYRef = useRef(0)
  const scrollXRef = useRef(0)
  const [animating, setAnimating] = useState(false)
  const [settledFade, setSettledFade] = useState(false)
  const [activeDirection, setActiveDirection] = useState<MotionTransitionDirection>(direction ?? 'forward')
  const [pulse, setPulse] = useState<0 | 1>(0)

  const clearAnimationTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const triggerEntrance = (fadeOnly = false) => {
    clearAnimationTimer()
    setSettledFade(fadeOnly)
    setAnimating(true)
    setPulse((current) => (current === 0 ? 1 : 0))
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setAnimating(false)
      setSettledFade(false)
    }, transitionDurationMs + TRANSITION_CLEANUP_BUFFER_MS)
  }

  useEffect(() => () => clearAnimationTimer(), [])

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
    if (preserveScroll) {
      window.scrollTo({ top: scrollYRef.current, left: scrollXRef.current, behavior: 'auto' })
    }

    const container = transitionRef.current
    const currentlyLoading = ready === false || isTransitionSubtreeLoading(container)

    if (!currentlyLoading) {
      pendingRevealRef.current = false
      loadingWaitStartedAtRef.current = null
      triggerEntrance(false)
      return undefined
    }

    // Defer entrance until async chunk / data loading placeholder clears and real content mounts.
    pendingRevealRef.current = true
    loadingWaitStartedAtRef.current = Date.now()
    setAnimating(false)
    setSettledFade(false)

    if (!container || typeof MutationObserver === 'undefined') return undefined

    const observer = new MutationObserver(() => {
      if (!pendingRevealRef.current) {
        observer.disconnect()
        return
      }
      if (ready === false) return
      if (!isTransitionSubtreeLoading(container)) {
        const waitedMs = loadingWaitStartedAtRef.current === null ? 0 : Date.now() - loadingWaitStartedAtRef.current
        pendingRevealRef.current = false
        loadingWaitStartedAtRef.current = null
        observer.disconnect()
        triggerEntrance(waitedMs >= LOADING_SETTLE_FADE_THRESHOLD_MS)
      }
    })
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-busy', 'data-trada-view-loading'],
    })
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preserveScroll, transitionDurationMs, transitionKey])

  useLayoutEffect(() => {
    if (!pendingRevealRef.current || ready !== true) return
    if (isTransitionSubtreeLoading(transitionRef.current)) return
    const waitedMs = loadingWaitStartedAtRef.current === null ? 0 : Date.now() - loadingWaitStartedAtRef.current
    pendingRevealRef.current = false
    loadingWaitStartedAtRef.current = null
    triggerEntrance(waitedMs >= LOADING_SETTLE_FADE_THRESHOLD_MS)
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
