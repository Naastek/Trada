import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export function ContentRefreshTransition({
  children,
  className = '',
  preserveScroll = true,
  transitionKey,
}: {
  children: ReactNode
  className?: string
  preserveScroll?: boolean
  transitionKey: string | number
}) {
  const previousKeyRef = useRef(transitionKey)
  const scrollYRef = useRef(0)
  const scrollXRef = useRef(0)
  const [animating, setAnimating] = useState(false)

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
    if (previousKeyRef.current === transitionKey) return

    previousKeyRef.current = transitionKey
    if (preserveScroll) {
      window.scrollTo({ top: scrollYRef.current, left: scrollXRef.current, behavior: 'auto' })
    }

    setAnimating(true)
    const timer = window.setTimeout(() => setAnimating(false), 220)
    return () => window.clearTimeout(timer)
  }, [preserveScroll, transitionKey])

  const classes = [
    'content-refresh-transition',
    animating ? 'content-refresh-transition--animating' : '',
    className,
  ].filter(Boolean).join(' ')

  return <div className={classes}>{children}</div>
}
