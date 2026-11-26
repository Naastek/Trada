import { useEffect, useRef, useState } from 'react'

export function useDocumentPreviewViewport(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const element = ref.current
    if (!enabled || !element) return
    let frameId = 0
    const measure = () => {
      const width = Math.round(element.getBoundingClientRect().width)
      const height = Math.round(element.clientHeight)
      setSize((current) => current.width === width && current.height === height ? current : { width, height })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(measure)
    })
    observer.observe(element)
    return () => {
      cancelAnimationFrame(frameId)
      observer.disconnect()
    }
  }, [enabled])
  return { ref, ...size }
}
