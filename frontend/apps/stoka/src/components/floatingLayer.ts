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

  const updatePosition = useCallback(() => {
    if (!anchorRef.current || typeof window === 'undefined') return
    setPosition(computeFloatingLayerPosition(anchorRef.current, layerRef.current, {
      fallbackHeight,
      fallbackWidth,
      gap,
      margin,
      matchAnchorWidth,
      placement,
    }))
  }, [anchorRef, fallbackHeight, fallbackWidth, gap, layerRef, margin, matchAnchorWidth, placement])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    updatePosition()
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return undefined
    const handleViewportChange = () => updatePosition()
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('scroll', handleViewportChange, true)
    return () => {
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('scroll', handleViewportChange, true)
    }
  }, [open, updatePosition])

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
