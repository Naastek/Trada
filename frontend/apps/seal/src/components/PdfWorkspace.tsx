import { formatMillimeters, layerLabel, pageIndexFromElement } from './pdfWorkspaceLayerUtils'
import { ConsecutiveSealPreview, LayerSizeControl, LayerView } from './PdfWorkspaceLayers'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Minus, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, RotateCw, Trash2 } from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, ErrorState } from '@trada/ui/states'

import type { SealAssetVersion, SealLayer } from '../../shared/types'
import { pageLayerScaleLimits, resizeLayerWithinPage, groupLayerScaleLimits, resizeLayerDimensions, type PageSizeMillimeters } from '../layerGeometry'
import { DEFAULT_PREVIEW_ZOOM_PERCENT, MIN_PREVIEW_ZOOM_PERCENT, MAX_PREVIEW_ZOOM_PERCENT, clampRatio, clampPreviewZoomPercent, pageSizesSignature, previewScaleForZoom, type RenderedPage, type PreviewStageSize } from './pdfWorkspaceMath'

const PDF_WORKER_CACHE_VERSION = 'seal-pdf-worker-20260618-reset'
pdfjsLib.GlobalWorkerOptions.workerSrc = `${pdfWorkerUrl}?v=${PDF_WORKER_CACHE_VERSION}`

const PREVIEW_ZOOM_STEP_PERCENT = 10
const MIN_THUMBNAIL_STRIP_WIDTH = 44
const MAX_THUMBNAIL_STRIP_WIDTH = 96
const DEFAULT_THUMBNAIL_STRIP_WIDTH = 62

interface PdfViewportLike {
  height: number
  width: number
}

interface PdfPageLike {
  getViewport: (input: { scale: number }) => PdfViewportLike
  render: (input: {
    canvas: HTMLCanvasElement
    canvasContext: CanvasRenderingContext2D
    transform?: [number, number, number, number, number, number]
    viewport: PdfViewportLike
  }) => { promise: Promise<unknown> }
}

interface PdfDocumentLike {
  destroy?: () => Promise<void> | void
  getPage: (pageNumber: number) => Promise<PdfPageLike>
  numPages: number
}

interface PdfLoadingTaskLike {
  destroy?: () => Promise<void> | void
  promise: Promise<PdfDocumentLike>
}

interface PdfPreviewGestureEvent extends Event {
  clientX: number
  clientY: number
  scale: number
}

export type PdfWorkspaceDropTool = 'normal-stamp' | 'signature' | 'date'

export interface PdfWorkspaceDropInput {
  pageIndex: number
  tool: PdfWorkspaceDropTool
  xRatio: number
  yRatio: number
}

interface PdfWorkspaceProps {
  assets: SealAssetVersion[]
  layers: SealLayer[]
  pdfUrl: string
  selectedLayer?: SealLayer | null
  selectedLayerId: string | null
  selectedLayerWidth?: number
  onChangeLayer: (id: string, patch: Partial<SealLayer>, groupPatch?: boolean) => void
  onChangeSelectedLayerText?: (text: string) => void
  onDeleteSelectedLayer?: () => void
  onDropTool?: (input: PdfWorkspaceDropInput) => void
  onActivePageChange?: (pageIndex: number) => void
  onSelectLayer: (id: string) => void
  onPageSizesChange: (pageSizes: PageSizeMillimeters[]) => void
}

const DROP_TOOLS = new Set<PdfWorkspaceDropTool>(['normal-stamp', 'signature', 'date'])
const MAX_PDF_CANVAS_PIXELS = 4_000_000
const MAX_THUMBNAIL_WIDTH_PX = 240

function measurePreviewStage(content: HTMLElement): PreviewStageSize {
  return {
    height: Math.max(content.offsetHeight, content.scrollHeight),
    width: Math.max(content.offsetWidth, content.scrollWidth),
  }
}

function applyPreviewStageScale(
  stage: HTMLElement,
  content: HTMLElement,
  baseSize: PreviewStageSize,
  scale: number,
) {
  stage.style.height = `${baseSize.height * scale}px`
  stage.style.width = `${baseSize.width * scale}px`
  content.style.transform = `scale(${scale})`
  content.style.willChange = 'transform'
}

function resetPreviewStageScale(stage: HTMLElement | null, content: HTMLElement | null) {
  stage?.style.removeProperty('height')
  stage?.style.removeProperty('width')
  content?.style.removeProperty('transform')
  content?.style.removeProperty('will-change')
}

function canvasOutputScale(viewport: PdfViewportLike) {
  const screenScale = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
  const pixelLimitedScale = Math.sqrt(MAX_PDF_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height))
  return Math.min(screenScale, pixelLimitedScale)
}

function thumbnailDataUrl(source: HTMLCanvasElement) {
  const scale = Math.min(1, MAX_THUMBNAIL_WIDTH_PX / Math.max(1, source.width))
  const thumbnail = document.createElement('canvas')
  thumbnail.width = Math.max(1, Math.floor(source.width * scale))
  thumbnail.height = Math.max(1, Math.floor(source.height * scale))
  const context = thumbnail.getContext('2d')
  if (!context) return ''
  context.drawImage(source, 0, 0, thumbnail.width, thumbnail.height)
  return thumbnail.toDataURL('image/png')
}

export function PdfWorkspace({
  layers,
  pdfUrl,
  selectedLayer,
  selectedLayerId,
  selectedLayerWidth = 0,
  onChangeLayer,
  onChangeSelectedLayerText,
  onDeleteSelectedLayer,
  onDropTool,
  onActivePageChange,
  onPageSizesChange,
  onSelectLayer,
}: PdfWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const stageContentRef = useRef<HTMLDivElement | null>(null)
  const revealAfterResizeRef = useRef(false)
  const revealSelectedLayer = useCallback(() => {
    overlayRef.current?.querySelector<HTMLElement>('.seal-layer--selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])
  useEffect(() => {
    if (!revealAfterResizeRef.current) return
    revealAfterResizeRef.current = false
    revealSelectedLayer()
  }, [layers, revealSelectedLayer])
  const pendingZoomAnchorRef = useRef<{
    contentX: number
    contentY: number
    offsetX: number
    offsetY: number
    zoomPercent: number
  } | null>(null)
  const previewZoomPercentRef = useRef(DEFAULT_PREVIEW_ZOOM_PERCENT)
  const renderedPreviewZoomPercentRef = useRef(DEFAULT_PREVIEW_ZOOM_PERCENT)
  const trackpadZoomTargetRef = useRef<number | null>(null)
  const trackpadZoomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const trackpadVisualFrameRef = useRef<number | null>(null)
  const previewStageSizeRef = useRef<PreviewStageSize | null>(null)
  const safariGestureStartZoomRef = useRef<number | null>(null)
  const pagePanCleanupRef = useRef<(() => void) | null>(null)
  const layerGestureCleanupRef = useRef<(() => void) | null>(null)
  const registerLayerGesture = useCallback((cleanup: (() => void) | null) => {
    layerGestureCleanupRef.current?.()
    layerGestureCleanupRef.current = cleanup
  }, [])
  useEffect(() => () => registerLayerGesture(null), [pdfUrl, registerLayerGesture])
  const [activePageIndex, setActivePageIndex] = useState(0)
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentLike | null>(null)
  const [pages, setPages] = useState<RenderedPage[]>([])
  const [error, setError] = useState('')
  const [previewZoomPercent, setPreviewZoomPercent] = useState(DEFAULT_PREVIEW_ZOOM_PERCENT)
  const [consecutivePreviewCollapsed, setConsecutivePreviewCollapsed] = useState(false)
  const [thumbnailStripCollapsed, setThumbnailStripCollapsed] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 767px)').matches),
  )
  const [thumbnailStripWidth, setThumbnailStripWidth] = useState(DEFAULT_THUMBNAIL_STRIP_WIDTH)
  const [panning, setPanning] = useState(false)
  const pageSizesSignatureRef = useRef('')
  const thumbnailUrlsRef = useRef<string[]>([])
  const selectedConsecutiveLayers = useMemo(() => {
    if (selectedLayer?.placement !== 'consecutive' || !selectedLayer.groupId) return []
    return layers
      .filter((layer) => layer.placement === 'consecutive' && layer.groupId === selectedLayer.groupId)
      .sort((left, right) => left.pageIndex - right.pageIndex)
  }, [layers, selectedLayer])

  useEffect(() => {
    setPreviewZoomPercent(DEFAULT_PREVIEW_ZOOM_PERCENT)
    previewZoomPercentRef.current = DEFAULT_PREVIEW_ZOOM_PERCENT
    renderedPreviewZoomPercentRef.current = DEFAULT_PREVIEW_ZOOM_PERCENT
    trackpadZoomTargetRef.current = null
    if (trackpadZoomTimerRef.current) clearTimeout(trackpadZoomTimerRef.current)
    trackpadZoomTimerRef.current = null
    if (trackpadVisualFrameRef.current !== null) cancelAnimationFrame(trackpadVisualFrameRef.current)
    trackpadVisualFrameRef.current = null
    safariGestureStartZoomRef.current = null
    pendingZoomAnchorRef.current = null
    previewStageSizeRef.current = null
    resetPreviewStageScale(stageRef.current, stageContentRef.current)
    pagePanCleanupRef.current?.()
    pagePanCleanupRef.current = null
    setPanning(false)
  }, [pdfUrl])

  useEffect(() => {
    previewZoomPercentRef.current = previewZoomPercent
    if (trackpadZoomTargetRef.current === previewZoomPercent) trackpadZoomTargetRef.current = null
  }, [previewZoomPercent])

  useEffect(() => {
    onActivePageChange?.(activePageIndex)
  }, [activePageIndex, onActivePageChange])

  useEffect(() => {
    const scrollArea = scrollAreaRef.current
    const stage = stageRef.current
    const stageContent = stageContentRef.current
    if (!scrollArea) return

    const captureZoomAnchor = (clientX: number, clientY: number) => {
      if (pendingZoomAnchorRef.current) return
      const rect = scrollArea.getBoundingClientRect()
      const offsetX = clientX - rect.left
      const offsetY = clientY - rect.top
      pendingZoomAnchorRef.current = {
        contentX: scrollArea.scrollLeft + offsetX,
        contentY: scrollArea.scrollTop + offsetY,
        offsetX,
        offsetY,
        zoomPercent: previewZoomPercentRef.current,
      }
      if (stageContent && !previewStageSizeRef.current) {
        previewStageSizeRef.current = measurePreviewStage(stageContent)
      }
    }

    const schedulePreviewZoom = (nextTarget: number) => {
      const currentTarget = trackpadZoomTargetRef.current ?? previewZoomPercentRef.current
      if (nextTarget === currentTarget) return
      trackpadZoomTargetRef.current = nextTarget
      if (trackpadVisualFrameRef.current === null) {
        trackpadVisualFrameRef.current = requestAnimationFrame(() => {
          trackpadVisualFrameRef.current = null
          const target = trackpadZoomTargetRef.current
          if (target === null || !stage || !stageContent) return
          const baseSize = previewStageSizeRef.current ?? measurePreviewStage(stageContent)
          previewStageSizeRef.current = baseSize
          applyPreviewStageScale(stage, stageContent, baseSize, target / renderedPreviewZoomPercentRef.current)
          const zoomAnchor = pendingZoomAnchorRef.current
          if (zoomAnchor) {
            const zoomRatio = target / zoomAnchor.zoomPercent
            scrollArea.scrollLeft = zoomAnchor.contentX * zoomRatio - zoomAnchor.offsetX
            scrollArea.scrollTop = zoomAnchor.contentY * zoomRatio - zoomAnchor.offsetY
          }
        })
      }
      if (trackpadZoomTimerRef.current) clearTimeout(trackpadZoomTimerRef.current)
      trackpadZoomTimerRef.current = setTimeout(() => {
        trackpadZoomTimerRef.current = null
        const target = trackpadZoomTargetRef.current
        if (target === previewZoomPercentRef.current) {
          trackpadZoomTargetRef.current = null
          pendingZoomAnchorRef.current = null
          previewStageSizeRef.current = null
          resetPreviewStageScale(stage, stageContent)
          return
        }
        if (target !== null) setPreviewZoomPercent(target)
      }, 40)
    }

    const containPreviewGesture = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
    }

    const handleTrackpadZoom = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      containPreviewGesture(event)

      const direction = Math.sign(-event.deltaY)
      if (!direction) return
      const zoomDelta = direction * Math.min(10, Math.max(1, Math.round(Math.abs(event.deltaY) * 0.2)))

      const currentTarget = trackpadZoomTargetRef.current ?? previewZoomPercentRef.current
      const nextTarget = clampPreviewZoomPercent(currentTarget + zoomDelta)
      if (nextTarget === currentTarget) return
      captureZoomAnchor(event.clientX, event.clientY)
      schedulePreviewZoom(nextTarget)
    }

    const handleSafariGestureStart = (event: Event) => {
      const gestureEvent = event as PdfPreviewGestureEvent
      containPreviewGesture(event)
      safariGestureStartZoomRef.current = trackpadZoomTargetRef.current ?? previewZoomPercentRef.current
      captureZoomAnchor(gestureEvent.clientX, gestureEvent.clientY)
    }

    const handleSafariGestureChange = (event: Event) => {
      const gestureEvent = event as PdfPreviewGestureEvent
      containPreviewGesture(event)
      const startZoom = safariGestureStartZoomRef.current
      if (startZoom === null || !Number.isFinite(gestureEvent.scale) || gestureEvent.scale <= 0) return
      schedulePreviewZoom(clampPreviewZoomPercent(Math.round(startZoom * gestureEvent.scale)))
    }

    const handleSafariGestureEnd = (event: Event) => {
      containPreviewGesture(event)
      safariGestureStartZoomRef.current = null
      if (trackpadZoomTargetRef.current === null) pendingZoomAnchorRef.current = null
    }

    const listenerOptions: AddEventListenerOptions = { capture: true, passive: false }
    scrollArea.addEventListener('wheel', handleTrackpadZoom, listenerOptions)
    scrollArea.addEventListener('gesturestart', handleSafariGestureStart, listenerOptions)
    scrollArea.addEventListener('gesturechange', handleSafariGestureChange, listenerOptions)
    scrollArea.addEventListener('gestureend', handleSafariGestureEnd, listenerOptions)
    return () => {
      scrollArea.removeEventListener('wheel', handleTrackpadZoom, listenerOptions)
      scrollArea.removeEventListener('gesturestart', handleSafariGestureStart, listenerOptions)
      scrollArea.removeEventListener('gesturechange', handleSafariGestureChange, listenerOptions)
      scrollArea.removeEventListener('gestureend', handleSafariGestureEnd, listenerOptions)
      if (trackpadZoomTimerRef.current) clearTimeout(trackpadZoomTimerRef.current)
      trackpadZoomTimerRef.current = null
      if (trackpadVisualFrameRef.current !== null) cancelAnimationFrame(trackpadVisualFrameRef.current)
      trackpadVisualFrameRef.current = null
      trackpadZoomTargetRef.current = null
      safariGestureStartZoomRef.current = null
      pendingZoomAnchorRef.current = null
      previewStageSizeRef.current = null
      resetPreviewStageScale(stage, stageContent)
    }
  }, [pdfUrl])

  useEffect(() => () => {
    pagePanCleanupRef.current?.()
    pagePanCleanupRef.current = null
  }, [])

  useEffect(() => {
    let cancelled = false
    let loadingTask: PdfLoadingTaskLike | null = null
    let loadedDocument: PdfDocumentLike | null = null

    setError('')
    setPages([])
    setActivePageIndex(0)
    setPdfDocument(null)
    pageSizesSignatureRef.current = ''
    thumbnailUrlsRef.current = []
    containerRef.current?.replaceChildren()

    if (!pdfUrl) {
      return () => {
        cancelled = true
      }
    }

    async function loadPdf() {
      try {
        loadingTask = pdfjsLib.getDocument({ url: pdfUrl, withCredentials: true }) as unknown as PdfLoadingTaskLike
        const pdf = await loadingTask.promise
        if (cancelled) {
          void pdf.destroy?.()
          return
        }
        loadedDocument = pdf
        setPdfDocument(pdf)
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : 'PDF 预览加载失败')
        }
      }
    }

    void loadPdf()

    return () => {
      cancelled = true
      if (loadedDocument) {
        void loadedDocument.destroy?.()
      } else {
        void loadingTask?.destroy?.()
      }
    }
  }, [pdfUrl])

  useEffect(() => {
    let cancelled = false
    let committed = false
    const canvases: HTMLCanvasElement[] = []

    async function renderPdf() {
      setError('')
      const container = containerRef.current
      if (!container || !pdfDocument) return
      const scrollArea = scrollAreaRef.current
      const previousScrollTop = scrollArea?.scrollTop ?? 0
      const previousMaxScrollTop = Math.max(1, (scrollArea?.scrollHeight ?? 0) - (scrollArea?.clientHeight ?? 0))
      const previousScrollTopRatio = previousScrollTop / previousMaxScrollTop
      const previousScrollLeft = scrollArea?.scrollLeft ?? 0
      const previousMaxScrollLeft = Math.max(1, (scrollArea?.scrollWidth ?? 0) - (scrollArea?.clientWidth ?? 0))
      const previousScrollLeftRatio = previousScrollLeft / previousMaxScrollLeft
      const renderAvailableWidth = scrollArea?.clientWidth ?? 0
      const fragment = document.createDocumentFragment()

      try {
        const nextPages: RenderedPage[] = []
        const nextSizes: PageSizeMillimeters[] = []

        for (let index = 1; index <= pdfDocument.numPages; index += 1) {
          if (cancelled) return
          const page = await pdfDocument.getPage(index)
          const baseViewport = page.getViewport({ scale: 1 })
          const scale = previewScaleForZoom(previewZoomPercent, baseViewport.width, renderAvailableWidth)
          const viewport = page.getViewport({ scale })
          const outputScale = canvasOutputScale(viewport)
          const canvas = document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) continue

          canvas.width = Math.max(1, Math.floor(viewport.width * outputScale))
          canvas.height = Math.max(1, Math.floor(viewport.height * outputScale))
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          canvas.dataset.pageIndex = String(index - 1)
          canvases.push(canvas)
          fragment.appendChild(canvas)
          await page.render({
            canvas,
            canvasContext: context,
            transform: outputScale > 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
            viewport,
          }).promise
          let thumbnailUrl = thumbnailUrlsRef.current[index - 1] ?? ''
          if (!thumbnailUrl) {
            try {
              thumbnailUrl = thumbnailDataUrl(canvas)
              thumbnailUrlsRef.current[index - 1] = thumbnailUrl
            } catch {
              thumbnailUrl = ''
            }
          }
          nextPages.push({
            height: Math.floor(viewport.height),
            pageIndex: index - 1,
            thumbnailUrl,
            width: Math.floor(viewport.width),
            sizeMm: {
              widthMm: (baseViewport.width / 72) * 25.4,
              heightMm: (baseViewport.height / 72) * 25.4,
            },
          })
          nextSizes.push(nextPages[nextPages.length - 1].sizeMm)
        }

        if (!cancelled) {
          container.replaceChildren(fragment)
          committed = true
          renderedPreviewZoomPercentRef.current = previewZoomPercent
          const stage = stageRef.current
          const stageContent = stageContentRef.current
          const liveTarget = trackpadZoomTargetRef.current
          if (stage && stageContent && liveTarget !== null && liveTarget !== previewZoomPercent) {
            const baseSize = measurePreviewStage(stageContent)
            previewStageSizeRef.current = baseSize
            applyPreviewStageScale(stage, stageContent, baseSize, liveTarget / previewZoomPercent)
          } else {
            previewStageSizeRef.current = null
            resetPreviewStageScale(stage, stageContent)
          }
          setPages(nextPages)
          setActivePageIndex((current) => Math.min(current, Math.max(0, nextPages.length - 1)))
          const nextSizesSignature = pageSizesSignature(nextSizes)
          if (nextSizesSignature !== pageSizesSignatureRef.current) {
            pageSizesSignatureRef.current = nextSizesSignature
            onPageSizesChange(nextSizes)
          }
          requestAnimationFrame(() => {
            if (cancelled || !scrollAreaRef.current) return
            const nextScrollArea = scrollAreaRef.current
            const zoomAnchor = pendingZoomAnchorRef.current
            if (zoomAnchor) {
              const liveTarget = trackpadZoomTargetRef.current
              const zoomRatio = (liveTarget ?? previewZoomPercent) / zoomAnchor.zoomPercent
              nextScrollArea.scrollLeft = zoomAnchor.contentX * zoomRatio - zoomAnchor.offsetX
              nextScrollArea.scrollTop = zoomAnchor.contentY * zoomRatio - zoomAnchor.offsetY
              if (liveTarget === null) pendingZoomAnchorRef.current = null
              return
            }
            const nextMaxScrollTop = Math.max(0, nextScrollArea.scrollHeight - nextScrollArea.clientHeight)
            const nextMaxScrollLeft = Math.max(0, nextScrollArea.scrollWidth - nextScrollArea.clientWidth)
            nextScrollArea.scrollLeft = previousScrollLeftRatio * nextMaxScrollLeft
            nextScrollArea.scrollTop = previousScrollTopRatio * nextMaxScrollTop
          })
        }
      } catch (renderError) {
        if (!cancelled) {
          setError(renderError instanceof Error ? renderError.message : 'PDF 预览加载失败')
        }
      }
    }

    void renderPdf()

    return () => {
      cancelled = true
      if (!committed) {
        canvases.forEach((canvas) => canvas.remove())
      }
    }
  }, [onPageSizesChange, pdfDocument, previewZoomPercent])

  function jumpToPage(pageIndex: number) {
    setActivePageIndex(pageIndex)
    const target = overlayRef.current?.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`)
    const scrollArea = scrollAreaRef.current
    if (!target || !scrollArea) return

    scrollArea.scrollTop = Math.max(0, target.offsetTop - 12)
  }

  function updateActivePageFromScroll() {
    const scrollArea = scrollAreaRef.current
    const pageElements = overlayRef.current?.querySelectorAll<HTMLElement>('.pdf-page[data-page-index]')
    if (!scrollArea || !pageElements?.length) return

    const viewport = scrollArea.getBoundingClientRect()
    let nextPageIndex = activePageIndex
    let greatestVisibleHeight = 0

    pageElements.forEach((pageElement) => {
      const pageIndex = pageIndexFromElement(pageElement)
      if (pageIndex === null) return
      const page = pageElement.getBoundingClientRect()
      const visibleHeight = Math.max(0, Math.min(page.bottom, viewport.bottom) - Math.max(page.top, viewport.top))
      if (visibleHeight > greatestVisibleHeight) {
        greatestVisibleHeight = visibleHeight
        nextPageIndex = pageIndex
      }
    })

    if (greatestVisibleHeight > 0) setActivePageIndex(nextPageIndex)
  }

  function startResizeThumbnails(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.stopPropagation()

    const startX = event.clientX
    const originWidth = thumbnailStripWidth
    const move = (moveEvent: PointerEvent) => {
      const nextWidth = Math.round(originWidth + moveEvent.clientX - startX)
      setThumbnailStripWidth(Math.max(MIN_THUMBNAIL_STRIP_WIDTH, Math.min(MAX_THUMBNAIL_STRIP_WIDTH, nextWidth)))
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }

  function startPagePan(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('.seal-layer, button, input, textarea, select, a, [draggable="true"]')) return

    event.preventDefault()
    const scrollArea = event.currentTarget
    const startX = event.clientX
    const startY = event.clientY
    const pointerId = event.pointerId
    const originScrollLeft = scrollArea.scrollLeft
    const originScrollTop = scrollArea.scrollTop
    pagePanCleanupRef.current?.()
    setPanning(true)

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      scrollArea.scrollLeft = originScrollLeft - (moveEvent.clientX - startX)
      scrollArea.scrollTop = originScrollTop - (moveEvent.clientY - startY)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      cleanup()
      pagePanCleanupRef.current = null
      setPanning(false)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    pagePanCleanupRef.current = cleanup
  }

  function handlePageDrop(event: ReactDragEvent<HTMLElement>, page: RenderedPage) {
    const tool = event.dataTransfer.getData('application/x-seal-tool') as PdfWorkspaceDropTool
    if (!onDropTool || !DROP_TOOLS.has(tool)) return
    event.preventDefault()

    const rect = event.currentTarget.getBoundingClientRect()
    const clientX = Number.isFinite(event.clientX) ? event.clientX : rect.left + rect.width / 2
    const clientY = Number.isFinite(event.clientY) ? event.clientY : rect.top + rect.height / 2
    onDropTool({
      pageIndex: page.pageIndex,
      tool,
      xRatio: clampRatio((clientX - rect.left) / rect.width),
      yRatio: clampRatio((clientY - rect.top) / rect.height),
    })
  }

  const selectedPageSize = pages.find((page) => page.pageIndex === selectedLayer?.pageIndex)?.sizeMm ?? { widthMm: 210, heightMm: 297 }
  const selectedScaleLimits = selectedLayer
    ? selectedConsecutiveLayers.length > 0 ? groupLayerScaleLimits(selectedConsecutiveLayers) : pageLayerScaleLimits(selectedLayer, selectedPageSize)
    : { min: 1, max: 1 }

  function resizeSelectedLayer(scale: number) {
    if (!selectedLayer) return
    revealAfterResizeRef.current = true
    onChangeLayer(
      selectedLayer.id,
      selectedLayer.placement === 'consecutive'
        ? resizeLayerDimensions(selectedLayer, scale, selectedScaleLimits)
        : resizeLayerWithinPage(selectedLayer, selectedPageSize, scale),
      selectedLayer.placement === 'consecutive',
    )
  }

  function rotateSelectedLayer(deltaDegrees: number) {
    if (!selectedLayer) return
    onChangeLayer(
      selectedLayer.id,
      { rotation: selectedLayer.rotation + deltaDegrees },
      selectedLayer.placement === 'consecutive',
    )
  }

  if (!pdfUrl) {
    return (
      <EmptyState
        className="pdf-empty-state"
        title="上传合同后开始预览"
        message="PDF 和 Word 会先统一成 PDF，然后在这里盖章、签名和放日期。"
      />
    )
  }

  const workspaceClassName = [
    'pdf-workspace',
    thumbnailStripCollapsed ? 'pdf-workspace--thumbnails-collapsed' : '',
  ].filter(Boolean).join(' ')
  const workspaceStyle = {
    '--pdf-thumbnail-strip-width': `${thumbnailStripWidth}px`,
  } as CSSProperties
  const selectedLayerName = selectedLayer ? layerLabel(selectedLayer) : ''
  const selectedLayerMeta = selectedLayer
    ? `${selectedLayer.placement === 'consecutive' ? '骑缝章' : selectedLayer.type === 'date' ? '日期' : '普通章'}，${formatMillimeters(selectedLayerWidth)}mm，${Math.round(selectedLayer.rotation)}°`
    : ''

  return (
    <div className={workspaceClassName} style={workspaceStyle}>
      {error ? <ErrorState message={error} /> : null}
      {selectedConsecutiveLayers.length > 0 ? (
        <ConsecutiveSealPreview
          collapsed={consecutivePreviewCollapsed}
          layers={selectedConsecutiveLayers}
          onResizeLayer={resizeSelectedLayer}
          onRotateLayer={rotateSelectedLayer}
          pages={pages}
        />
      ) : null}
      <div className="pdf-workspace__body">
        {thumbnailStripCollapsed ? null : (
          <nav className="pdf-page-thumbnails" aria-label="PDF 页面导航">
            <div className="pdf-page-thumbnails__controls">
              <span>{pages.length} 页</span>
              <button
                type="button"
                aria-label="隐藏页面缩略图"
                title="隐藏页面缩略图"
                onClick={() => setThumbnailStripCollapsed(true)}
              >
                <PanelLeftClose size={14} />
              </button>
            </div>
            <ScrollArea className="pdf-page-thumbnails__list-scroll-area" viewportClassName="pdf-page-thumbnails__list" >
              {pages.map((page) => (
                <button
                  aria-current={activePageIndex === page.pageIndex ? 'page' : undefined}
                  aria-label={`第 ${page.pageIndex + 1} 页缩略图`}
                  className="pdf-thumbnail-button"
                  key={page.pageIndex}
                  type="button"
                  onClick={() => jumpToPage(page.pageIndex)}
                >
                  {page.thumbnailUrl ? <img alt="" src={page.thumbnailUrl} /> : <span>{page.pageIndex + 1}</span>}
                </button>
              ))}
            </ScrollArea>
            <button
              className="pdf-page-thumbnails__resize"
              type="button"
              aria-label="调整页面缩略图宽度"
              title="拖动调整缩略图宽度"
              onPointerDown={startResizeThumbnails}
            >
            </button>
          </nav>
        )}
        {thumbnailStripCollapsed ? (
          <div className="pdf-page-thumbnails-toggle" aria-label="PDF 缩略图折叠栏">
            <button
              type="button"
              aria-label="显示页面缩略图"
              title="显示页面缩略图"
              onClick={() => setThumbnailStripCollapsed(false)}
            >
              <PanelLeftOpen size={14} />
            </button>
          </div>
        ) : null}
        <ScrollArea
          autoHideDelay={800}
          className="pdf-page-scroll-shell"
          ref={scrollAreaRef}
          viewportClassName={panning ? 'pdf-page-scroll pdf-page-scroll--panning' : 'pdf-page-scroll'}
          viewportProps={{
            'aria-label': 'PDF 页面画布，可拖动平移或使用触摸板缩放',
            onPointerDown: startPagePan,
            onScroll: updateActivePageFromScroll,
            role: 'region',
            tabIndex: 0,
            title: '按住页面拖动平移；触摸板双指捏合缩放',
          }}
        >
          <div className="pdf-page-stage" ref={stageRef}>
            <div className="pdf-page-stage__content" ref={stageContentRef}>
              <div className="pdf-render-stack" ref={containerRef} aria-hidden="true" />
              <div className="pdf-overlay-stack" ref={overlayRef} aria-label="PDF 用印预览">
                {pages.map((page) => (
                  <section
                    aria-label={`第 ${page.pageIndex + 1} 页`}
                    className="pdf-page"
                    data-page-index={page.pageIndex}
                    key={page.pageIndex}
                    style={{ height: page.height, width: page.width }}
                    onDragOver={(event) => {
                      if (onDropTool) event.preventDefault()
                    }}
                    onDrop={(event) => handlePageDrop(event, page)}
                  >
                    {layers
                      .filter((layer) => layer.pageIndex === page.pageIndex)
                      .map((layer) => (
                        <LayerView
                          key={layer.id}
                          layer={layer}
                          page={page}
                          selected={selectedLayerId === layer.id}
                          onChangeLayer={onChangeLayer}
                          onDeleteLayer={onDeleteSelectedLayer}
                          onDeselectLayer={() => onSelectLayer('')}
                          onSelectLayer={onSelectLayer}
                          registerGesture={registerLayerGesture}
                          revealLayer={revealSelectedLayer}
                        />
                      ))}
                  </section>
                ))}
              </div>
            </div>
          </div>
        </ScrollArea>
      </div>
      <ScrollArea className="pdf-workspace-toolbar-scroll-area" viewportClassName="pdf-workspace-toolbar"  viewportProps={{ "aria-label": "PDF 右侧工具栏" }}>
        <div className="pdf-workspace-toolbar__group" role="group" aria-label="PDF 预览缩放">
          <span className="pdf-workspace-toolbar__section-label">预览</span>
          <button
            aria-label="缩小预览"
            disabled={previewZoomPercent <= MIN_PREVIEW_ZOOM_PERCENT}
            title="缩小预览"
            type="button"
            onClick={() => setPreviewZoomPercent((current) => clampPreviewZoomPercent(current - PREVIEW_ZOOM_STEP_PERCENT))}
          >
            <Minus size={14} />
          </button>
          <span className="pdf-workspace-toolbar__value" aria-label="预览比例">{previewZoomPercent}%</span>
          <button
            aria-label="重置预览比例为 100%"
            disabled={previewZoomPercent === 100}
            title="适应宽度 / 100%"
            type="button"
            onClick={() => setPreviewZoomPercent(100)}
          >
            适应
          </button>
          <button
            aria-label="放大预览"
            disabled={previewZoomPercent >= MAX_PREVIEW_ZOOM_PERCENT}
            title="放大预览"
            type="button"
            onClick={() => setPreviewZoomPercent((current) => clampPreviewZoomPercent(current + PREVIEW_ZOOM_STEP_PERCENT))}
          >
            <Plus size={14} />
          </button>
        </div>
        {selectedLayer ? (
          <div className="pdf-workspace-toolbar__group pdf-workspace-toolbar__layer" role="group" aria-label="选中图层操作">
            <span className="pdf-workspace-toolbar__section-label">编辑</span>
            <span className="pdf-workspace-toolbar__meta">
              <strong>{selectedLayerName}</strong>
              <span>{selectedLayerMeta}</span>
            </span>
            {selectedLayer.type === 'date' ? (
              <input
                aria-label="日期文本"
                value={selectedLayer.text ?? ''}
                onChange={(event) => onChangeSelectedLayerText?.(event.target.value)}
              />
            ) : null}
            <button type="button" aria-label="缩小图层" title="缩小图层" onClick={() => resizeSelectedLayer(0.92)}>
              <Minus size={14} />
            </button>
            <button type="button" aria-label="放大图层" title="放大图层" onClick={() => resizeSelectedLayer(1.08)}>
              <Plus size={14} />
            </button>
            {selectedLayer.type !== 'date' ? <LayerSizeControl key={selectedLayer.id} layer={selectedLayer} widthMm={selectedLayerWidth} limits={selectedScaleLimits} onResize={resizeSelectedLayer} /> : null}
            <button type="button" aria-label="逆时针旋转图层" title="逆时针旋转" onClick={() => rotateSelectedLayer(-5)}>
              <RotateCcw size={14} />
            </button>
            <button type="button" aria-label="顺时针旋转图层" title="顺时针旋转" onClick={() => rotateSelectedLayer(5)}>
              <RotateCw size={14} />
            </button>
            <button
              aria-label="删除图层"
              className="pdf-workspace-toolbar__danger"
              type="button"
              title="删除图层"
              onClick={onDeleteSelectedLayer}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ) : null}
        {selectedConsecutiveLayers.length > 0 ? (
          <div className="pdf-workspace-toolbar__group pdf-workspace-toolbar__group--consecutive" role="group" aria-label="骑缝章预览">
            <button
              className="pdf-workspace-toolbar__preview-toggle"
              type="button"
              aria-expanded={!consecutivePreviewCollapsed}
              title={consecutivePreviewCollapsed ? '显示骑缝章预览' : '隐藏骑缝章预览'}
              aria-label={consecutivePreviewCollapsed ? '显示骑缝章预览' : '隐藏骑缝章预览'}
              onClick={() => setConsecutivePreviewCollapsed((value) => !value)}
            >
              <span>骑缝章</span>
            </button>
          </div>
        ) : null}
      </ScrollArea>
    </div>
  )
}
