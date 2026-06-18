import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

type FloatingSide = 'top' | 'bottom' | 'left' | 'right'
type FloatingAlign = 'start' | 'center' | 'end'

export type FloatingPlacement =
  | FloatingSide
  | `${FloatingSide}-${FloatingAlign}`

type FloatingLayerOptions = {
  placement?: FloatingPlacement
  gap?: number
  margin?: number
  fallbackWidth?: number
  fallbackHeight?: number
  matchAnchorWidth?: boolean
  hideWhenAnchorOutOfView?: boolean
}

type FloatingLayerPosition = {
  placement: FloatingPlacement
  style: CSSProperties
}

const DEFAULT_GAP = 8
const DEFAULT_MARGIN = 8
const DEFAULT_WIDTH = 240
const DEFAULT_HEIGHT = 120
const TOP_LAYER_Z_INDEX = 'var(--trada-z-top-layer, 2147483000)'

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max))
}

function parsePlacement(placement: FloatingPlacement): { side: FloatingSide; align: FloatingAlign } {
  const [side, align] = placement.split('-') as [FloatingSide, FloatingAlign | undefined]
  return {
    side,
    align: align ?? 'center',
  }
}

function joinPlacement(side: FloatingSide, align: FloatingAlign): FloatingPlacement {
  return align === 'center' ? side : `${side}-${align}`
}

function layerSize(layer: HTMLElement | null, options: Required<Pick<FloatingLayerOptions, 'fallbackHeight' | 'fallbackWidth'>>) {
  const rect = layer?.getBoundingClientRect()
  return {
    height: Math.ceil(rect?.height || layer?.offsetHeight || options.fallbackHeight),
    width: Math.ceil(rect?.width || layer?.offsetWidth || options.fallbackWidth),
  }
}

function hasOverflowClip(element: HTMLElement) {
  const style = window.getComputedStyle(element)
  return /(auto|scroll|overlay|hidden|clip)/.test(`${style.overflow}${style.overflowX}${style.overflowY}`)
}

function isScrollable(element: HTMLElement) {
  const style = window.getComputedStyle(element)
  const canScrollX = /(auto|scroll|overlay)/.test(style.overflowX) && element.scrollWidth > element.clientWidth
  const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY) && element.scrollHeight > element.clientHeight
  return canScrollX || canScrollY
}

function scrollableAncestors(element: HTMLElement) {
  const ancestors: HTMLElement[] = []
  let current = element.parentElement
  while (current && current !== document.body && current !== document.documentElement) {
    if (isScrollable(current)) ancestors.push(current)
    current = current.parentElement
  }
  return ancestors
}

function rectIntersectsBoundary(rect: DOMRect, boundary: DOMRect | { top: number; right: number; bottom: number; left: number }) {
  return rect.right > boundary.left && rect.left < boundary.right && rect.bottom > boundary.top && rect.top < boundary.bottom
}

function anchorIsVisible(anchor: HTMLElement, viewportWidth: number, viewportHeight: number) {
  const rect = anchor.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return true
  if (!rectIntersectsBoundary(rect, { top: 0, right: viewportWidth, bottom: viewportHeight, left: 0 })) return false

  let current = anchor.parentElement
  while (current && current !== document.body && current !== document.documentElement) {
    if (hasOverflowClip(current) && !rectIntersectsBoundary(rect, current.getBoundingClientRect())) return false
    current = current.parentElement
  }
  return true
}

function sideCandidates(side: FloatingSide, rect: DOMRect, viewportWidth: number, viewportHeight: number, gap: number, margin: number) {
  const space = {
    top: rect.top - margin - gap,
    bottom: viewportHeight - rect.bottom - margin - gap,
    left: rect.left - margin - gap,
    right: viewportWidth - rect.right - margin - gap,
  }
  const fallback = Object.entries(space).sort((left, right) => right[1] - left[1])[0]?.[0] as FloatingSide | undefined
  const opposite: Record<FloatingSide, FloatingSide> = {
    top: 'bottom',
    bottom: 'top',
    left: 'right',
    right: 'left',
  }
  return [side, opposite[side], fallback].filter((candidate, index, candidates): candidate is FloatingSide =>
    Boolean(candidate) && candidates.indexOf(candidate) === index,
  )
}

function sideFits(side: FloatingSide, rect: DOMRect, layerWidth: number, layerHeight: number, viewportWidth: number, viewportHeight: number, gap: number, margin: number) {
  if (side === 'top') return rect.top - layerHeight - gap >= margin
  if (side === 'bottom') return rect.bottom + layerHeight + gap <= viewportHeight - margin
  if (side === 'left') return rect.left - layerWidth - gap >= margin
  return rect.right + layerWidth + gap <= viewportWidth - margin
}

function computeFloatingLayerPosition(
  anchor: HTMLElement,
  layer: HTMLElement | null,
  options: FloatingLayerOptions = {},
): FloatingLayerPosition {
  const preferredPlacement = options.placement ?? 'top'
  const { side: preferredSide, align } = parsePlacement(preferredPlacement)
  const gap = options.gap ?? DEFAULT_GAP
  const margin = options.margin ?? DEFAULT_MARGIN
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight
  const rect = anchor.getBoundingClientRect()
  const size = layerSize(layer, {
    fallbackHeight: options.fallbackHeight ?? DEFAULT_HEIGHT,
    fallbackWidth: options.fallbackWidth ?? DEFAULT_WIDTH,
  })
  const width = options.matchAnchorWidth ? Math.max(size.width, Math.ceil(rect.width)) : size.width
  const height = size.height
  const side = sideCandidates(preferredSide, rect, viewportWidth, viewportHeight, gap, margin)
    .find((candidate) => sideFits(candidate, rect, width, height, viewportWidth, viewportHeight, gap, margin))
    ?? preferredSide

  let left = rect.left
  let top = rect.top

  if (side === 'top' || side === 'bottom') {
    top = side === 'top' ? rect.top - height - gap : rect.bottom + gap
    if (align === 'start') left = rect.left
    if (align === 'end') left = rect.right - width
    if (align === 'center') left = rect.left + (rect.width - width) / 2
  } else {
    left = side === 'left' ? rect.left - width - gap : rect.right + gap
    if (align === 'start') top = rect.top
    if (align === 'end') top = rect.bottom - height
    if (align === 'center') top = rect.top + (rect.height - height) / 2
  }

  return {
    placement: joinPlacement(side, align),
    style: {
      left: clamp(Math.round(left), margin, Math.max(margin, viewportWidth - width - margin)),
      position: 'fixed',
      top: clamp(Math.round(top), margin, Math.max(margin, viewportHeight - height - margin)),
      visibility: options.hideWhenAnchorOutOfView && !anchorIsVisible(anchor, viewportWidth, viewportHeight) ? 'hidden' : undefined,
      width: options.matchAnchorWidth ? width : undefined,
      zIndex: TOP_LAYER_Z_INDEX,
    },
  }
}

export function useFloatingLayerPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  layerRef: RefObject<HTMLElement | null>,
  options: FloatingLayerOptions = {},
) {
  const [position, setPosition] = useState<FloatingLayerPosition | null>(null)
  const placement = options.placement ?? 'top'
  const gap = options.gap ?? DEFAULT_GAP
  const margin = options.margin ?? DEFAULT_MARGIN
  const fallbackWidth = options.fallbackWidth ?? DEFAULT_WIDTH
  const fallbackHeight = options.fallbackHeight ?? DEFAULT_HEIGHT
  const matchAnchorWidth = options.matchAnchorWidth ?? false
  const hideWhenAnchorOutOfView = options.hideWhenAnchorOutOfView ?? false

  const updatePosition = useCallback(() => {
    if (!anchorRef.current || typeof window === 'undefined') return
    setPosition(computeFloatingLayerPosition(anchorRef.current, layerRef.current, {
      fallbackHeight,
      fallbackWidth,
      gap,
      hideWhenAnchorOutOfView,
      margin,
      matchAnchorWidth,
      placement,
    }))
  }, [anchorRef, fallbackHeight, fallbackWidth, gap, hideWhenAnchorOutOfView, layerRef, margin, matchAnchorWidth, placement])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    updatePosition()
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return undefined
    let frame = 0
    const handleViewportChange = () => {
      if (frame) return
      const scheduleFrame = window.requestAnimationFrame
        ?? ((callback: FrameRequestCallback) => window.setTimeout(() => callback(window.performance?.now() ?? Date.now()), 16))
      frame = scheduleFrame(() => {
        frame = 0
        updatePosition()
      })
    }
    const anchor = anchorRef.current
    const scrollTargets = anchor ? scrollableAncestors(anchor) : []
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('scroll', handleViewportChange, true)
    scrollTargets.forEach((target) => target.addEventListener('scroll', handleViewportChange, { passive: true }))
    return () => {
      if (frame) {
        const cancelFrame = window.cancelAnimationFrame ?? window.clearTimeout
        cancelFrame(frame)
      }
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('scroll', handleViewportChange, true)
      scrollTargets.forEach((target) => target.removeEventListener('scroll', handleViewportChange))
    }
  }, [anchorRef, open, updatePosition])

  useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => updatePosition())
    if (anchorRef.current) observer.observe(anchorRef.current)
    if (layerRef.current) observer.observe(layerRef.current)
    return () => observer.disconnect()
  }, [anchorRef, layerRef, open, updatePosition])

  return {
    placement: position?.placement ?? placement,
    style: position?.style ?? {
      left: 0,
      position: 'fixed' as const,
      top: 0,
      visibility: 'hidden' as const,
      zIndex: TOP_LAYER_Z_INDEX,
    },
    updatePosition,
  }
}
