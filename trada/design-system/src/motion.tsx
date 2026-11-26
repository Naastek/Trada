import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react'

export const TRADA_MOTION_DURATION_MS = {
  micro: 120,
  fast: 160,
  panel: 220,
  page: 260,
} as const

export type MotionSurfaceVariant = 'panel' | 'dialog' | 'drawer' | 'popover' | 'tooltip' | 'toast' | 'notice'
export type MotionListVariant = 'default' | 'compact'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function ContentRefreshTransition({
  children,
  className = '',
  preserveScroll = true,
  transitionDurationMs = TRADA_MOTION_DURATION_MS.page,
  transitionKey,
}: {
  children: ReactNode
  className?: string
  preserveScroll?: boolean
  transitionDurationMs?: number
  transitionKey: string | number
}) {
  const transitionRef = useRef<HTMLDivElement>(null)
  const viewPositions = useRef(new Map<string | number, { top: number; left: number }>())
  const previousKeyRef = useRef(transitionKey)
  const scrollYRef = useRef(0)
  const scrollXRef = useRef(0)
  const [animating, setAnimating] = useState(false)
  const [pulse, setPulse] = useState<0 | 1>(0)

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
    if (preserveScroll || !window.matchMedia?.('(max-width: 1023px)').matches) return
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
    if (previousKeyRef.current === transitionKey) return undefined

    previousKeyRef.current = transitionKey
    if (preserveScroll) {
      window.scrollTo({ top: scrollYRef.current, left: scrollXRef.current, behavior: 'auto' })
    }

    setAnimating(true)
    setPulse((current) => (current === 0 ? 1 : 0))
    const timer = window.setTimeout(() => setAnimating(false), transitionDurationMs)
    return () => window.clearTimeout(timer)
  }, [preserveScroll, transitionDurationMs, transitionKey])

  return (
    <div
      ref={transitionRef}
      className={classNames([
        'content-refresh-transition',
        'trada-content-transition',
        animating && 'content-refresh-transition--animating',
        animating && 'trada-content-transition--animating',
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
