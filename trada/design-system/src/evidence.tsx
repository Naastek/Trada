import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  LocateFixed,
  Maximize2,
  Pencil,
  RotateCcw,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { ButtonGroup, TextAction } from './controls'
import { FloatingPopover } from './floating'
import { triggerHaptic } from './haptics'

export type EvidenceTone = 'neutral' | 'match' | 'warning' | 'conflict'

export interface EvidenceMarkerProps {
  label: string
  onActivate: () => void
  active?: boolean
  disabled?: boolean
  tone?: EvidenceTone
  showToneBadge?: boolean
  children: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLButtonElement>
}

/** A keyboard-accessible source action. Source identity, coordinates and authority stay in the App. */
export function EvidenceMarker({
  label,
  onActivate,
  active,
  disabled,
  tone = 'neutral',
  showToneBadge,
  children,
  className,
  style,
  ref,
}: EvidenceMarkerProps) {
  const shouldShowBadge = showToneBadge ?? (tone === 'warning' || tone === 'conflict')
  const BadgeIcon = tone === 'conflict'
    ? AlertCircle
    : tone === 'warning'
      ? AlertTriangle
      : tone === 'match'
        ? Check
        : null

  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={[
        'trada-evidence-marker',
        tone !== 'neutral' ? `trada-evidence-marker--${tone}` : undefined,
        active ? 'trada-evidence-marker--active' : undefined,
        className,
      ].filter(Boolean).join(' ')}
      data-tone={tone}
      disabled={disabled}
      ref={ref}
      style={style}
      type="button"
      onClick={onActivate}
    >
      {children}
      {shouldShowBadge && BadgeIcon ? (
        <span aria-hidden="true" className={`trada-evidence-marker__badge trada-evidence-marker__badge--${tone}`}>
          <BadgeIcon size={10} strokeWidth={2.5} />
        </span>
      ) : null}
    </button>
  )
}

export type FieldProvenanceSource = 'extracted' | 'ai' | 'derived' | 'edited' | 'needs-review'

const PROVENANCE_LABELS: Record<FieldProvenanceSource, string> = {
  extracted: '原文提取',
  ai: 'AI 识别',
  derived: '规则推导',
  edited: '人工已改',
  'needs-review': '待核对',
}

export interface FieldProvenanceProps {
  source: FieldProvenanceSource
  label?: string
  excerpt?: string
  location?: string
  originalValue?: string
  onLocate?: () => void
  locateLabel?: string
  onRevert?: () => void
  revertLabel?: string
  className?: string
}

/**
 * Compact, truthful provenance tag for auto-filled or derived form fields.
 * Shows real source metadata, excerpt, locate-source and revert actions without
 * inventing synthetic confidence percentages.
 */
export function FieldProvenance({
  source,
  label,
  excerpt,
  location,
  originalValue,
  onLocate,
  locateLabel = '定位原件',
  onRevert,
  revertLabel = '恢复原值',
  className,
}: FieldProvenanceProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverId = useId()
  const resolvedLabel = label ?? PROVENANCE_LABELS[source]
  const hasPopoverContent = Boolean(excerpt || location || originalValue || onLocate || onRevert)
  const SourceIcon = source === 'ai'
    ? Sparkles
    : source === 'derived'
      ? Calculator
      : source === 'edited'
        ? Pencil
        : source === 'needs-review'
          ? AlertTriangle
          : FileText

  if (!hasPopoverContent) {
    return (
      <span
        className={[
          'trada-field-provenance',
          `trada-field-provenance--${source}`,
          className,
        ].filter(Boolean).join(' ')}
        data-provenance-source={source}
      >
        <SourceIcon aria-hidden="true" className="trada-field-provenance__icon" size={12} strokeWidth={2.1} />
        <span>{resolvedLabel}</span>
      </span>
    )
  }

  return (
    <>
      <button
        aria-controls={open ? popoverId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${resolvedLabel}，查看来源详情`}
        className={[
          'trada-field-provenance',
          'trada-field-provenance--interactive',
          `trada-field-provenance--${source}`,
          className,
        ].filter(Boolean).join(' ')}
        data-provenance-source={source}
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <SourceIcon aria-hidden="true" className="trada-field-provenance__icon" size={12} strokeWidth={2.1} />
        <span>{resolvedLabel}</span>
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        className="trada-field-provenance__popover"
        exclusiveGroup="trada-field-provenance"
        id={popoverId}
        label={`${resolvedLabel}来源详情`}
        open={open}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpen(false)}
      >
        <div className="trada-field-provenance__details">
          <div className="trada-field-provenance__header">
            <strong className="trada-field-provenance__title">{resolvedLabel}</strong>
            {location ? <span className="trada-field-provenance__location">{location}</span> : null}
          </div>
          {excerpt ? <blockquote className="trada-field-provenance__excerpt">{excerpt}</blockquote> : null}
          {originalValue !== undefined ? (
            <div className="trada-field-provenance__original">
              <span className="trada-field-provenance__original-label">识别原值</span>
              <span className="trada-field-provenance__original-value">{originalValue || '—'}</span>
            </div>
          ) : null}
          {onLocate || onRevert ? (
            <div className="trada-field-provenance__actions">
              {onLocate ? (
                <TextAction
                  onClick={() => {
                    setOpen(false)
                    onLocate()
                  }}
                >
                  <LocateFixed aria-hidden="true" size={13} strokeWidth={2.1} />
                  <span>{locateLabel}</span>
                </TextAction>
              ) : null}
              {onRevert ? (
                <TextAction
                  onClick={() => {
                    setOpen(false)
                    onRevert()
                  }}
                >
                  <RotateCcw aria-hidden="true" size={13} strokeWidth={2.1} />
                  <span>{revertLabel}</span>
                </TextAction>
              ) : null}
            </div>
          ) : null}
        </div>
      </FloatingPopover>
    </>
  )
}

export interface DocumentViewportToolbarProps {
  page: number
  pageCount: number
  onPageChange?: (page: number) => void
  zoom: number
  onZoomChange?: (zoom: number) => void
  onFitWidth?: () => void
  minZoom?: number
  maxZoom?: number
  zoomStep?: number
  issueCount?: number
  activeIssueIndex?: number
  onPrevIssue?: () => void
  onNextIssue?: () => void
  enableShortcuts?: boolean
  label?: string
  extra?: ReactNode
  className?: string
}

/** Compact 32px single-row document viewport toolbar for page navigation, zoom and issue jumping. */
export function DocumentViewportToolbar({
  page,
  pageCount,
  onPageChange,
  zoom,
  onZoomChange,
  onFitWidth,
  minZoom = 0.5,
  maxZoom = 2.5,
  zoomStep = 0.25,
  issueCount = 0,
  activeIssueIndex = 0,
  onPrevIssue,
  onNextIssue,
  enableShortcuts = true,
  label = '原件预览工具栏',
  extra,
  className,
}: DocumentViewportToolbarProps) {
  const safePageCount = Math.max(1, pageCount)
  const clampedPage = Math.min(Math.max(1, page), safePageCount)
  const clampZoom = useCallback(
    (next: number) => Math.round(Math.min(maxZoom, Math.max(minZoom, next)) * 100) / 100,
    [maxZoom, minZoom],
  )

  useEffect(() => {
    if (!enableShortcuts) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const inEditable = Boolean(
        target
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      )
      if ((event.ctrlKey || event.metaKey) && !event.altKey && onZoomChange) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault()
          onZoomChange(clampZoom(zoom + zoomStep))
          return
        }
        if (event.key === '-') {
          event.preventDefault()
          onZoomChange(clampZoom(zoom - zoomStep))
          return
        }
        if (event.key === '0') {
          event.preventDefault()
          onZoomChange(clampZoom(1))
          return
        }
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !inEditable && issueCount > 0) {
        if (event.key === 'ArrowUp' && onPrevIssue) {
          event.preventDefault()
          onPrevIssue()
        } else if (event.key === 'ArrowDown' && onNextIssue) {
          event.preventDefault()
          onNextIssue()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [clampZoom, enableShortcuts, issueCount, onNextIssue, onPrevIssue, onZoomChange, zoom, zoomStep])

  const zoomPercent = Math.round(zoom * 100)

  return (
    <div
      aria-label={label}
      className={['trada-document-toolbar', className].filter(Boolean).join(' ')}
      role="toolbar"
    >
      <div className="trada-document-toolbar__group">
        <button
          aria-label="上一页"
          className="trada-document-toolbar__button"
          disabled={!onPageChange || clampedPage <= 1}
          type="button"
          onClick={() => onPageChange?.(clampedPage - 1)}
        >
          <ChevronLeft aria-hidden="true" size={14} strokeWidth={2.2} />
        </button>
        <span aria-live="polite" className="trada-document-toolbar__readout">
          {clampedPage} / {safePageCount}
        </span>
        <button
          aria-label="下一页"
          className="trada-document-toolbar__button"
          disabled={!onPageChange || clampedPage >= safePageCount}
          type="button"
          onClick={() => onPageChange?.(clampedPage + 1)}
        >
          <ChevronRight aria-hidden="true" size={14} strokeWidth={2.2} />
        </button>
      </div>

      <div className="trada-document-toolbar__group">
        <ButtonGroup ariaLabel="缩放控制" compact>
          <button
            aria-label="缩小"
            className="trada-document-toolbar__button"
            disabled={!onZoomChange || zoom <= minZoom}
            type="button"
            onClick={() => onZoomChange?.(clampZoom(zoom - zoomStep))}
          >
            <ZoomOut aria-hidden="true" size={14} strokeWidth={2.1} />
          </button>
          <button
            aria-label={`当前缩放 ${zoomPercent}%，点击重置为 100%`}
            className="trada-document-toolbar__readout-button"
            disabled={!onZoomChange}
            type="button"
            onClick={() => onZoomChange?.(clampZoom(1))}
          >
            {zoomPercent}%
          </button>
          <button
            aria-label="放大"
            className="trada-document-toolbar__button"
            disabled={!onZoomChange || zoom >= maxZoom}
            type="button"
            onClick={() => onZoomChange?.(clampZoom(zoom + zoomStep))}
          >
            <ZoomIn aria-hidden="true" size={14} strokeWidth={2.1} />
          </button>
        </ButtonGroup>
        {onFitWidth ? (
          <button
            aria-label="适应宽度"
            className="trada-document-toolbar__button trada-document-toolbar__button--labeled"
            type="button"
            onClick={onFitWidth}
          >
            <Maximize2 aria-hidden="true" size={13} strokeWidth={2.1} />
            <span>适应宽度</span>
          </button>
        ) : null}
      </div>

      {issueCount > 0 ? (
        <div className="trada-document-toolbar__group trada-document-toolbar__group--issues">
          <span className="trada-document-toolbar__issue-badge">
            异常 {Math.min(Math.max(1, activeIssueIndex + 1), issueCount)}/{issueCount}
          </span>
          <button
            aria-label="上一处异常"
            className="trada-document-toolbar__button"
            disabled={!onPrevIssue}
            type="button"
            onClick={onPrevIssue}
          >
            <ChevronUp aria-hidden="true" size={14} strokeWidth={2.2} />
          </button>
          <button
            aria-label="下一处异常"
            className="trada-document-toolbar__button"
            disabled={!onNextIssue}
            type="button"
            onClick={onNextIssue}
          >
            <ChevronDown aria-hidden="true" size={14} strokeWidth={2.2} />
          </button>
        </div>
      ) : null}

      {extra ? <div className="trada-document-toolbar__extra">{extra}</div> : null}
    </div>
  )
}

export interface EvidenceSyncTarget {
  id: string
  page?: number
}

export interface UseEvidenceSyncOptions {
  onPageChange?: (page: number) => void
  scrollPadding?: number
}

export interface UseEvidenceSyncResult {
  activeId: string | null
  containerRef: RefObject<HTMLElement | null>
  registerAnchor: (id: string) => (node: HTMLElement | null) => void
  focusEvidence: (target: string | EvidenceSyncTarget) => void
  clearActive: () => void
}

function scrollAnchorWithinContainer(container: HTMLElement, anchor: HTMLElement, padding: number) {
  const containerRect = container.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const relativeTop = anchorRect.top - containerRect.top + container.scrollTop
  const relativeLeft = anchorRect.left - containerRect.left + container.scrollLeft
  const centeredTop = Math.max(0, Math.round(relativeTop - Math.max(padding, (container.clientHeight - anchorRect.height) / 2)))
  const centeredLeft = Math.max(0, Math.round(relativeLeft - Math.max(padding, (container.clientWidth - anchorRect.width) / 2)))
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({
      top: centeredTop,
      left: centeredLeft,
      behavior: reduced ? 'auto' : 'smooth',
    })
  } else {
    container.scrollTop = centeredTop
    container.scrollLeft = centeredLeft
  }
}

/**
 * Container-scoped bidirectional evidence focus synchronization hook.
 * Scrolls only the preview container via scrollTo/scrollTop/scrollLeft and
 * never invokes element.scrollIntoView() so the outer page never jumps.
 */
export function useEvidenceSync({
  onPageChange,
  scrollPadding = 24,
}: UseEvidenceSyncOptions = {}): UseEvidenceSyncResult {
  const [activeId, setActiveId] = useState<string | null>(null)
  const containerRef = useRef<HTMLElement | null>(null)
  const anchorsRef = useRef<Map<string, HTMLElement>>(new Map())
  const pendingScrollIdRef = useRef<string | null>(null)
  const onPageChangeRef = useRef(onPageChange)
  onPageChangeRef.current = onPageChange

  const scrollToAnchor = useCallback((id: string) => {
    const container = containerRef.current
    const anchor = anchorsRef.current.get(id)
    if (!container || !anchor) return false
    scrollAnchorWithinContainer(container, anchor, scrollPadding)
    return true
  }, [scrollPadding])

  const registerAnchor = useCallback((id: string) => (node: HTMLElement | null) => {
    if (node) {
      anchorsRef.current.set(id, node)
      if (pendingScrollIdRef.current === id) {
        pendingScrollIdRef.current = null
        scrollToAnchor(id)
      }
    } else {
      anchorsRef.current.delete(id)
    }
  }, [scrollToAnchor])

  const focusEvidence = useCallback((target: string | EvidenceSyncTarget) => {
    const resolved = typeof target === 'string' ? { id: target } : target
    setActiveId(resolved.id)
    if (resolved.page !== undefined) {
      onPageChangeRef.current?.(resolved.page)
    }
    if (!scrollToAnchor(resolved.id)) {
      pendingScrollIdRef.current = resolved.id
    } else {
      pendingScrollIdRef.current = null
    }
  }, [scrollToAnchor])

  const clearActive = useCallback(() => {
    pendingScrollIdRef.current = null
    setActiveId(null)
  }, [])

  return {
    activeId,
    containerRef,
    registerAnchor,
    focusEvidence,
    clearActive,
  }
}

export interface UseDocumentTouchZoomOptions {
  zoom: number
  onZoomChange: (zoom: number) => void
  minZoom?: number
  maxZoom?: number
  doubleTapZoom?: number
  enabled?: boolean
}

export interface UseDocumentTouchZoomResult {
  viewportRef: RefObject<HTMLElement | null>
  isPinching: boolean
  isPanning: boolean
  touchHandlers: {
    onTouchStart: (event: ReactTouchEvent<HTMLElement>) => void
    onTouchMove: (event: ReactTouchEvent<HTMLElement>) => void
    onTouchEnd: (event: ReactTouchEvent<HTMLElement>) => void
    onTouchCancel: () => void
  }
}

function touchPairMetrics(first: { clientX: number; clientY: number }, second: { clientX: number; clientY: number }) {
  const dx = second.clientX - first.clientX
  const dy = second.clientY - first.clientY
  return {
    distance: Math.hypot(dx, dy),
    midX: (first.clientX + second.clientX) / 2,
    midY: (first.clientY + second.clientY) / 2,
  }
}

/**
 * Container-scoped touch pinch-to-zoom, zoomed single-finger pan and double-tap
 * zoom toggle for document/evidence previews. Leaves normal 1x scroll untouched.
 */
export function useDocumentTouchZoom({
  zoom,
  onZoomChange,
  minZoom = 0.5,
  maxZoom = 2.5,
  doubleTapZoom = 1.75,
  enabled = true,
}: UseDocumentTouchZoomOptions): UseDocumentTouchZoomResult {
  const viewportRef = useRef<HTMLElement | null>(null)
  const [isPinching, setIsPinching] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange

  const pinchRef = useRef<{
    startDistance: number
    startZoom: number
    anchorContentX: number
    anchorContentY: number
  } | null>(null)

  const panRef = useRef<{
    startX: number
    startY: number
    startScrollLeft: number
    startScrollTop: number
    moved: boolean
  } | null>(null)

  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null)

  const clampZoom = useCallback(
    (next: number) => Math.round(Math.min(maxZoom, Math.max(minZoom, next)) * 100) / 100,
    [maxZoom, minZoom],
  )

  const onTouchStart = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    if (!enabled) return
    const viewport = viewportRef.current ?? event.currentTarget
    if (!viewport) return

    if (event.touches.length === 2) {
      const { distance, midX, midY } = touchPairMetrics(event.touches[0], event.touches[1])
      if (distance < 10) return
      const rect = viewport.getBoundingClientRect()
      const currentZoom = zoomRef.current || 1
      pinchRef.current = {
        startDistance: distance,
        startZoom: currentZoom,
        anchorContentX: (viewport.scrollLeft + (midX - rect.left)) / currentZoom,
        anchorContentY: (viewport.scrollTop + (midY - rect.top)) / currentZoom,
      }
      panRef.current = null
      lastTapRef.current = null
      setIsPinching(true)
      setIsPanning(false)
      return
    }

    if (event.touches.length === 1) {
      const touch = event.touches[0]
      pinchRef.current = null
      setIsPinching(false)
      panRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startScrollLeft: viewport.scrollLeft,
        startScrollTop: viewport.scrollTop,
        moved: false,
      }
    }
  }, [enabled])

  const onTouchMove = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    if (!enabled) return
    const viewport = viewportRef.current ?? event.currentTarget
    if (!viewport) return

    if (event.touches.length === 2 && pinchRef.current) {
      const { distance, midX, midY } = touchPairMetrics(event.touches[0], event.touches[1])
      if (distance < 10) return
      if (event.cancelable) event.preventDefault()
      const { startDistance, startZoom, anchorContentX, anchorContentY } = pinchRef.current
      const nextZoom = clampZoom(startZoom * (distance / startDistance))
      if (nextZoom !== zoomRef.current) {
        onZoomChangeRef.current(nextZoom)
        const rect = viewport.getBoundingClientRect()
        viewport.scrollLeft = Math.max(0, Math.round(anchorContentX * nextZoom - (midX - rect.left)))
        viewport.scrollTop = Math.max(0, Math.round(anchorContentY * nextZoom - (midY - rect.top)))
      }
      return
    }

    if (event.touches.length === 1 && panRef.current) {
      const touch = event.touches[0]
      const dx = touch.clientX - panRef.current.startX
      const dy = touch.clientY - panRef.current.startY
      if (Math.hypot(dx, dy) > 6) {
        panRef.current.moved = true
      }
      if (zoomRef.current > 1.01 && panRef.current.moved) {
        if (event.cancelable) event.preventDefault()
        setIsPanning(true)
        viewport.scrollLeft = Math.max(0, panRef.current.startScrollLeft - dx)
        viewport.scrollTop = Math.max(0, panRef.current.startScrollTop - dy)
      }
    }
  }, [clampZoom, enabled])

  const onTouchEnd = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    if (!enabled) return
    const viewport = viewportRef.current ?? event.currentTarget
    if (event.touches.length < 2 && pinchRef.current) {
      pinchRef.current = null
      setIsPinching(false)
    }
    if (event.touches.length === 0) {
      const pan = panRef.current
      panRef.current = null
      setIsPanning(false)
      const changed = event.changedTouches?.[0]
      const target = event.target as HTMLElement | null
      if (
        pan
        && !pan.moved
        && changed
        && !target?.closest('button, a, input, [role="button"]')
      ) {
        const now = Date.now()
        const previous = lastTapRef.current
        if (
          previous
          && now - previous.time <= 300
          && Math.hypot(changed.clientX - previous.x, changed.clientY - previous.y) <= 28
        ) {
          lastTapRef.current = null
          const currentZoom = zoomRef.current || 1
          const nextZoom = currentZoom > 1.05 ? clampZoom(1) : clampZoom(doubleTapZoom)
          triggerHaptic('selection')
          onZoomChangeRef.current(nextZoom)
          if (viewport && nextZoom > 1) {
            const rect = viewport.getBoundingClientRect()
            const contentX = (viewport.scrollLeft + (changed.clientX - rect.left)) / currentZoom
            const contentY = (viewport.scrollTop + (changed.clientY - rect.top)) / currentZoom
            viewport.scrollLeft = Math.max(0, Math.round(contentX * nextZoom - (changed.clientX - rect.left)))
            viewport.scrollTop = Math.max(0, Math.round(contentY * nextZoom - (changed.clientY - rect.top)))
          }
        } else {
          lastTapRef.current = { time: now, x: changed.clientX, y: changed.clientY }
        }
      }
    }
  }, [clampZoom, doubleTapZoom, enabled])

  const onTouchCancel = useCallback(() => {
    pinchRef.current = null
    panRef.current = null
    setIsPinching(false)
    setIsPanning(false)
  }, [])

  return {
    viewportRef,
    isPinching,
    isPanning,
    touchHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
    },
  }
}
