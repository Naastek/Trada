import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { ChevronDown, ChevronUp, GripVertical, Minus, PanelLeftClose, PanelLeftOpen, Plus, Trash2 } from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url'

import type { SealAssetVersion, SealLayer } from '../../shared/types'
import { assetImageUrl } from '../api/client'
import { type PageSizeMillimeters } from '../layerGeometry'

const PDF_WORKER_CACHE_VERSION = 'seal-pdf-worker-20260618-reset'
pdfjsLib.GlobalWorkerOptions.workerSrc = `${pdfWorkerUrl}?v=${PDF_WORKER_CACHE_VERSION}`

const DEFAULT_PREVIEW_ZOOM_PERCENT = 100
const MIN_PREVIEW_ZOOM_PERCENT = 50
const MAX_PREVIEW_ZOOM_PERCENT = 200
const PREVIEW_ZOOM_STEP_PERCENT = 10
const PDF_CSS_PIXEL_SCALE = 96 / 72
const CONSECUTIVE_PREVIEW_EDGE_HEIGHT = 158
const CONSECUTIVE_PREVIEW_MIN_SEGMENT_WIDTH = 10
const CONSECUTIVE_PREVIEW_MAX_SEGMENT_WIDTH = 28
const CONSECUTIVE_PREVIEW_FULL_WIDTH = 116
const MIN_THUMBNAIL_STRIP_WIDTH = 44
const MAX_THUMBNAIL_STRIP_WIDTH = 96
const DEFAULT_THUMBNAIL_STRIP_WIDTH = 62

interface RenderedPage {
  height: number
  pageIndex: number
  thumbnailUrl: string
  width: number
  sizeMm: PageSizeMillimeters
}

interface PdfViewportLike {
  height: number
  width: number
}

interface PdfPageLike {
  getViewport: (input: { scale: number }) => PdfViewportLike
  render: (input: {
    canvas: HTMLCanvasElement
    canvasContext: CanvasRenderingContext2D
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
  onSelectLayer: (id: string) => void
  onPageSizesChange: (pageSizes: PageSizeMillimeters[]) => void
}

const DROP_TOOLS = new Set<PdfWorkspaceDropTool>(['normal-stamp', 'signature', 'date'])

function clampRatio(value: number, min = 0, max = 0.98) {
  return Math.max(min, Math.min(max, value))
}

function clampPreviewZoomPercent(value: number) {
  return Math.max(MIN_PREVIEW_ZOOM_PERCENT, Math.min(MAX_PREVIEW_ZOOM_PERCENT, value))
}

function pageSizesSignature(pageSizes: PageSizeMillimeters[]) {
  return pageSizes.map((size) => `${size.widthMm.toFixed(3)}x${size.heightMm.toFixed(3)}`).join('|')
}

function previewScaleForZoom(zoomPercent: number) {
  return PDF_CSS_PIXEL_SCALE * (zoomPercent / 100)
}

function layerLabel(layer: SealLayer) {
  if (layer.type === 'date') return layer.text || '日期'
  return layer.assetName || (layer.type === 'signature' ? '签名' : '印章')
}

function formatMillimeters(value: number) {
  if (!Number.isFinite(value)) return '0'
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function LayerImage({ layer, rotateClippedImage = false }: { layer: SealLayer; rotateClippedImage?: boolean }) {
  if (!layer.assetVersionId) {
    return null
  }

  if (!layer.clip) {
    return <img alt={layerLabel(layer)} draggable={false} src={assetImageUrl(layer.assetVersionId)} />
  }

  return (
    <div className="seal-layer__clip">
      <img
        alt={layerLabel(layer)}
        draggable={false}
        src={assetImageUrl(layer.assetVersionId)}
        style={{
          left: `${-(layer.clip.xRatio / layer.clip.widthRatio) * 100}%`,
          transform: rotateClippedImage ? `rotate(${layer.rotation}deg)` : undefined,
          transformOrigin: 'center',
          width: `${(1 / layer.clip.widthRatio) * 100}%`,
        }}
      />
    </div>
  )
}

function ConsecutiveSealPreview({
  collapsed,
  layers,
  onToggle,
  pages,
}: {
  collapsed: boolean
  layers: SealLayer[]
  onToggle: () => void
  pages: RenderedPage[]
}) {
  const previewItems = layers
    .map((layer) => ({ layer, page: pages.find((page) => page.pageIndex === layer.pageIndex) }))
    .filter((item): item is { layer: SealLayer; page: RenderedPage } => Boolean(item.page))

  if (previewItems.length === 0) return null

  const firstItem = previewItems[0]
  const pageCount = previewItems.length
  const firstPageSize = firstItem.page.sizeMm
  const firstLayer = firstItem.layer
  const totalWidthMm = firstLayer.clip
    ? (firstLayer.widthRatio / firstLayer.clip.widthRatio) * firstPageSize.widthMm
    : firstLayer.widthRatio * firstPageSize.widthMm
  const totalHeightMm = firstLayer.heightRatio * firstPageSize.heightMm
  const segmentWidthMm = firstLayer.widthRatio * firstPageSize.widthMm
  const segmentPreviewWidth = Math.max(
    CONSECUTIVE_PREVIEW_MIN_SEGMENT_WIDTH,
    Math.min(CONSECUTIVE_PREVIEW_MAX_SEGMENT_WIDTH, CONSECUTIVE_PREVIEW_FULL_WIDTH / pageCount),
  )
  const fullSealPreviewWidth = segmentPreviewWidth * pageCount
  const fullSealPreviewHeight = Math.max(36, Math.round(fullSealPreviewWidth * (totalHeightMm / Math.max(1, totalWidthMm))))
  const referenceFrameWidth = 86
  const referenceFrameHeight = Math.max(52, Math.round(referenceFrameWidth * (totalHeightMm / Math.max(1, totalWidthMm))))
  const sealPreviewTop = Math.max(
    6,
    Math.min(CONSECUTIVE_PREVIEW_EDGE_HEIGHT - fullSealPreviewHeight - 6, firstLayer.yRatio * CONSECUTIVE_PREVIEW_EDGE_HEIGHT),
  )

  if (collapsed) {
    return (
      <section className="consecutive-seal-preview consecutive-seal-preview--collapsed" aria-label="骑缝章效果预览">
        <button
          className="consecutive-seal-preview__toggle"
          type="button"
          aria-expanded="false"
          aria-label="展开骑缝章预览"
          onClick={onToggle}
        >
          <strong>骑缝章预览</strong>
          <span>{pageCount} 页 · 整章 {formatMillimeters(totalWidthMm)}mm</span>
          <ChevronUp size={14} />
        </button>
      </section>
    )
  }

  return (
    <section className="consecutive-seal-preview" aria-label="骑缝章效果预览">
      <header className="consecutive-seal-preview__header">
        <div>
          <strong>骑缝章预览</strong>
          <span>右侧页边 · {pageCount} 页叠页</span>
        </div>
        <div className="consecutive-seal-preview__header-actions">
          <span>整章 {formatMillimeters(totalWidthMm)}mm</span>
          <button type="button" aria-expanded="true" aria-label="折叠骑缝章预览" onClick={onToggle}>
            <ChevronDown size={14} />
          </button>
        </div>
      </header>
      <div className="consecutive-seal-preview__body">
        <div
          className="consecutive-seal-preview__edge-stack"
          aria-label="右侧骑缝章页边叠放"
          style={{ height: CONSECUTIVE_PREVIEW_EDGE_HEIGHT, width: fullSealPreviewWidth }}
        >
          {previewItems.map(({ layer, page }, index) => {
            const clipLeft = layer.clip ? layer.clip.xRatio * fullSealPreviewWidth : index * segmentPreviewWidth
            return (
              <div
                className="consecutive-seal-preview__edge-page"
                key={layer.id}
                style={{
                  left: index * segmentPreviewWidth,
                  width: segmentPreviewWidth,
                }}
              >
                <div
                  className="consecutive-seal-preview__edge-slice"
                  aria-label={`第 ${page.pageIndex + 1} 页右侧切片`}
                  style={{
                    height: fullSealPreviewHeight,
                    top: sealPreviewTop,
                  }}
                >
                  {layer.assetVersionId ? (
                    <img
                      alt=""
                      draggable={false}
                      src={assetImageUrl(layer.assetVersionId)}
                      style={{
                        height: fullSealPreviewHeight,
                        left: -clipLeft,
                        transform: `rotate(${layer.rotation}deg)`,
                        transformOrigin: 'center',
                        width: fullSealPreviewWidth,
                      }}
                    />
                  ) : null}
                </div>
                <span>{page.pageIndex + 1}</span>
              </div>
            )
          })}
        </div>
        {firstLayer.assetVersionId ? (
          <div className="consecutive-seal-preview__full">
            <span>40mm 参考框</span>
            <div
              className="consecutive-seal-preview__reference-frame"
              aria-label="骑缝章40mm参考框"
              style={{
                height: referenceFrameHeight,
                width: referenceFrameWidth,
              }}
            >
              <div className="consecutive-seal-preview__full-stamp" aria-label="骑缝章完整印面">
                <img
                  alt=""
                  draggable={false}
                  src={assetImageUrl(firstLayer.assetVersionId)}
                  style={{
                    transform: `rotate(${firstLayer.rotation}deg)`,
                  }}
                />
              </div>
              <span className="consecutive-seal-preview__reference-width">{formatMillimeters(totalWidthMm)}mm</span>
              <span className="consecutive-seal-preview__reference-height">{formatMillimeters(totalHeightMm)}mm</span>
            </div>
          </div>
        ) : null}
      </div>
      <footer className="consecutive-seal-preview__meta">
        <span>每页 {formatMillimeters(segmentWidthMm)}mm</span>
        <span>{formatMillimeters(firstLayer.yRatio * firstPageSize.heightMm)}mm 处</span>
      </footer>
    </section>
  )
}

function LayerView({
  layer,
  page,
  selected,
  onChangeLayer,
  onSelectLayer,
}: {
  layer: SealLayer
  page: RenderedPage
  selected: boolean
  onChangeLayer: PdfWorkspaceProps['onChangeLayer']
  onSelectLayer: (id: string) => void
}) {
  const layerName = layerLabel(layer)
  const layerWidthMm = layer.widthRatio * page.sizeMm.widthMm
  const totalSealWidthMm = layer.placement === 'consecutive' && layer.clip
    ? (layer.widthRatio / layer.clip.widthRatio) * page.sizeMm.widthMm
    : layerWidthMm
  const referenceText = layer.placement === 'consecutive'
    ? `${Math.round(totalSealWidthMm)}mm / ${Math.round(layerWidthMm)}mm`
    : `${Math.round(totalSealWidthMm)}mm`
  const dateFontSize = Math.max(11, Math.min(30, layer.heightRatio * page.height * 0.62))

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const pageElement = event.currentTarget.closest('.pdf-page') as HTMLElement | null
    if (!pageElement) return
    event.preventDefault()
    event.stopPropagation()
    onSelectLayer(layer.id)

    const rect = pageElement.getBoundingClientRect()
    const startX = event.clientX
    const startY = event.clientY
    const originX = layer.xRatio
    const originY = layer.yRatio
    const move = (moveEvent: PointerEvent) => {
      const nextX = Math.max(0, Math.min(0.98, originX + (moveEvent.clientX - startX) / rect.width))
      const nextY = Math.max(0, Math.min(0.98, originY + (moveEvent.clientY - startY) / rect.height))
      onChangeLayer(layer.id, { xRatio: nextX, yRatio: nextY }, layer.placement === 'consecutive')
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.stopPropagation()
    onSelectLayer(layer.id)

    const startX = event.clientX
    const startY = event.clientY
    const originWidthRatio = layer.widthRatio
    const originHeightRatio = layer.heightRatio
    const originWidthPx = Math.max(1, layer.widthRatio * page.width)
    const originHeightPx = Math.max(1, layer.heightRatio * page.height)
    const basePx = Math.max(originWidthPx, originHeightPx)

    const move = (moveEvent: PointerEvent) => {
      const delta = Math.max(moveEvent.clientX - startX, moveEvent.clientY - startY)
      const scale = Math.max(0.25, Math.min(3, (basePx + delta) / basePx))
      const nextWidthRatio = clampRatio(originWidthRatio * scale, 0.012, 0.72)
      const nextHeightRatio = clampRatio(originHeightRatio * scale, 0.012, 0.72)
      onChangeLayer(
        layer.id,
        { widthRatio: nextWidthRatio, heightRatio: nextHeightRatio },
        layer.placement === 'consecutive',
      )
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }

  function startRotate(event: ReactPointerEvent<HTMLButtonElement>) {
    const layerElement = event.currentTarget.closest('.seal-layer') as HTMLElement | null
    if (!layerElement) return
    event.preventDefault()
    event.stopPropagation()
    onSelectLayer(layer.id)

    const rect = layerElement.getBoundingClientRect()
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    const startAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX)
    const originRotation = layer.rotation

    const move = (moveEvent: PointerEvent) => {
      const nextAngle = Math.atan2(moveEvent.clientY - centerY, moveEvent.clientX - centerX)
      const deltaDegrees = ((nextAngle - startAngle) * 180) / Math.PI
      onChangeLayer(layer.id, { rotation: originRotation + deltaDegrees }, layer.placement === 'consecutive')
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
  }

  return (
    <div
      className={selected ? 'seal-layer seal-layer--selected' : 'seal-layer'}
      style={{
        height: `${layer.heightRatio * page.height}px`,
        left: `${layer.xRatio * page.width}px`,
        top: `${layer.yRatio * page.height}px`,
        transform: layer.placement === 'consecutive' ? 'none' : `rotate(${layer.rotation}deg)`,
        width: `${layer.widthRatio * page.width}px`,
      }}
    >
      {selected && layer.type === 'stamp' ? (
        <div className="selected-reference-frame" aria-label={`40mm 参考框：${layerName}`}>
          <span>{referenceText}</span>
        </div>
      ) : null}
      <button
        aria-label={`调整 ${layerName}`}
        className="seal-layer__surface"
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onSelectLayer(layer.id)
        }}
        onPointerDown={startDrag}
      >
        {layer.type === 'date' ? (
          <span style={{ fontSize: `${dateFontSize}px` }}>{layer.text}</span>
        ) : (
          <LayerImage layer={layer} rotateClippedImage={layer.placement === 'consecutive'} />
        )}
      </button>
      {selected ? (
        <>
          <button
            aria-label={`缩放 ${layerName}`}
            className="seal-layer__handle seal-layer__handle--resize"
            type="button"
            onPointerDown={startResize}
          />
          <button
            aria-label={`旋转 ${layerName}`}
            className="seal-layer__handle seal-layer__handle--rotate"
            type="button"
            onPointerDown={startRotate}
          />
        </>
      ) : null}
    </div>
  )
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
  onPageSizesChange,
  onSelectLayer,
}: PdfWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const [activePageIndex, setActivePageIndex] = useState(0)
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentLike | null>(null)
  const [pages, setPages] = useState<RenderedPage[]>([])
  const [error, setError] = useState('')
  const [previewZoomPercent, setPreviewZoomPercent] = useState(DEFAULT_PREVIEW_ZOOM_PERCENT)
  const [consecutivePreviewCollapsed, setConsecutivePreviewCollapsed] = useState(false)
  const [layerToolbarCollapsed, setLayerToolbarCollapsed] = useState(true)
  const [scrollbarsVisible, setScrollbarsVisible] = useState(false)
  const [thumbnailStripCollapsed, setThumbnailStripCollapsed] = useState(false)
  const [thumbnailStripWidth, setThumbnailStripWidth] = useState(DEFAULT_THUMBNAIL_STRIP_WIDTH)
  const pageSizesSignatureRef = useRef('')
  const scrollbarTimerRef = useRef<number | null>(null)
  const thumbnailUrlsRef = useRef<string[]>([])
  const selectedConsecutiveLayers = useMemo(() => {
    if (selectedLayer?.placement !== 'consecutive' || !selectedLayer.groupId) return []
    return layers
      .filter((layer) => layer.placement === 'consecutive' && layer.groupId === selectedLayer.groupId)
      .sort((left, right) => left.pageIndex - right.pageIndex)
  }, [layers, selectedLayer])

  useEffect(() => {
    setPreviewZoomPercent(DEFAULT_PREVIEW_ZOOM_PERCENT)
  }, [pdfUrl])

  useEffect(() => {
    setLayerToolbarCollapsed(true)
  }, [selectedLayerId])

  useEffect(() => () => {
    if (scrollbarTimerRef.current !== null) {
      window.clearTimeout(scrollbarTimerRef.current)
    }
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
      const previousScrollLeft = scrollArea?.scrollLeft ?? 0
      const previousScrollTop = scrollArea?.scrollTop ?? 0
      const previousMaxScrollLeft = Math.max(1, (scrollArea?.scrollWidth ?? 0) - (scrollArea?.clientWidth ?? 0))
      const previousMaxScrollTop = Math.max(1, (scrollArea?.scrollHeight ?? 0) - (scrollArea?.clientHeight ?? 0))
      const previousScrollLeftRatio = previousScrollLeft / previousMaxScrollLeft
      const previousScrollTopRatio = previousScrollTop / previousMaxScrollTop
      const fragment = document.createDocumentFragment()

      try {
        const nextPages: RenderedPage[] = []
        const nextSizes: PageSizeMillimeters[] = []

        for (let index = 1; index <= pdfDocument.numPages; index += 1) {
          if (cancelled) return
          const page = await pdfDocument.getPage(index)
          const baseViewport = page.getViewport({ scale: 1 })
          const scale = previewScaleForZoom(previewZoomPercent)
          const viewport = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) continue

          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          canvas.dataset.pageIndex = String(index - 1)
          canvases.push(canvas)
          fragment.appendChild(canvas)
          await page.render({ canvas, canvasContext: context, viewport }).promise
          let thumbnailUrl = thumbnailUrlsRef.current[index - 1] ?? ''
          if (!thumbnailUrl) {
            try {
              thumbnailUrl = canvas.toDataURL('image/png')
              thumbnailUrlsRef.current[index - 1] = thumbnailUrl
            } catch {
              thumbnailUrl = ''
            }
          }
          nextPages.push({
            height: canvas.height,
            pageIndex: index - 1,
            thumbnailUrl,
            width: canvas.width,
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
          setPages(nextPages)
          setActivePageIndex((current) => Math.min(current, Math.max(0, nextPages.length - 1)))
          const nextSizesSignature = pageSizesSignature(nextSizes)
          if (nextSizesSignature !== pageSizesSignatureRef.current) {
            pageSizesSignatureRef.current = nextSizesSignature
            onPageSizesChange(nextSizes)
          }
          requestAnimationFrame(() => {
            if (cancelled || !scrollAreaRef.current) return
            const nextMaxScrollLeft = Math.max(0, scrollAreaRef.current.scrollWidth - scrollAreaRef.current.clientWidth)
            const nextMaxScrollTop = Math.max(0, scrollAreaRef.current.scrollHeight - scrollAreaRef.current.clientHeight)
            scrollAreaRef.current.scrollLeft = previousScrollLeftRatio * nextMaxScrollLeft
            scrollAreaRef.current.scrollTop = previousScrollTopRatio * nextMaxScrollTop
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

  function showScrollbarsBriefly() {
    setScrollbarsVisible(true)
    if (scrollbarTimerRef.current !== null) {
      window.clearTimeout(scrollbarTimerRef.current)
    }
    scrollbarTimerRef.current = window.setTimeout(() => {
      setScrollbarsVisible(false)
      scrollbarTimerRef.current = null
    }, 900)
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

  if (!pdfUrl) {
    return (
      <div className="pdf-empty-state">
        <strong>上传合同后开始预览</strong>
        <span>PDF 和 Word 会先统一成 PDF，然后在这里盖章、签名和放日期。</span>
      </div>
    )
  }

  const workspaceClassName = [
    'pdf-workspace',
    scrollbarsVisible ? 'pdf-workspace--scrollbars-visible' : '',
    thumbnailStripCollapsed ? 'pdf-workspace--thumbnails-collapsed' : '',
  ].filter(Boolean).join(' ')
  const workspaceStyle = {
    '--pdf-thumbnail-strip-width': `${thumbnailStripWidth}px`,
  } as CSSProperties
  const layerToolbarClassName = [
    'pdf-layer-toolbar',
    layerToolbarCollapsed ? 'pdf-layer-toolbar--collapsed' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={workspaceClassName} style={workspaceStyle}>
      {error ? <p className="error-banner">{error}</p> : null}
      <div className="pdf-preview-toolbar" aria-label="PDF 预览比例">
        <button
          aria-label="缩小预览"
          disabled={previewZoomPercent <= MIN_PREVIEW_ZOOM_PERCENT}
          title="缩小预览"
          type="button"
          onClick={() => setPreviewZoomPercent((current) => clampPreviewZoomPercent(current - PREVIEW_ZOOM_STEP_PERCENT))}
        >
          <Minus size={14} />
        </button>
        <span aria-label="预览比例">{previewZoomPercent}%</span>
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
        <div className={layerToolbarClassName} aria-label="PDF 图层操作">
          <button
            className="pdf-layer-toolbar__summary"
            type="button"
            aria-expanded={!layerToolbarCollapsed}
            aria-label={layerToolbarCollapsed ? '展开图层操作' : '折叠图层操作'}
            onClick={() => setLayerToolbarCollapsed((value) => !value)}
          >
            <span className="pdf-layer-toolbar__meta">
              <strong>{layerLabel(selectedLayer)}</strong>
              <span>{Math.round(selectedLayerWidth)}mm · {Math.round(selectedLayer.rotation)}°</span>
            </span>
            {layerToolbarCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          {layerToolbarCollapsed ? (
            <button aria-label="删除图层" className="pdf-layer-toolbar__danger" type="button" onClick={onDeleteSelectedLayer}>
              <Trash2 size={14} />
            </button>
          ) : (
            <>
              {selectedLayer.type === 'date' ? (
                <input
                  aria-label="日期文本"
                  value={selectedLayer.text ?? ''}
                  onChange={(event) => onChangeSelectedLayerText?.(event.target.value)}
                />
              ) : null}
              <div className="pdf-layer-toolbar__actions">
                <button aria-label="删除图层" className="pdf-layer-toolbar__danger" type="button" onClick={onDeleteSelectedLayer}>
                  <Trash2 size={14} />
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
      {selectedConsecutiveLayers.length > 0 ? (
        <ConsecutiveSealPreview
          collapsed={consecutivePreviewCollapsed}
          layers={selectedConsecutiveLayers}
          pages={pages}
          onToggle={() => setConsecutivePreviewCollapsed((value) => !value)}
        />
      ) : null}
      <div className="pdf-workspace__body">
        <aside className="pdf-page-thumbnails" aria-label="PDF 页面导航" onScroll={showScrollbarsBriefly}>
          <div className="pdf-page-thumbnails__controls">
            <button
              type="button"
              aria-label={thumbnailStripCollapsed ? '显示页面缩略图' : '隐藏页面缩略图'}
              title={thumbnailStripCollapsed ? '显示页面缩略图' : '隐藏页面缩略图'}
              onClick={() => setThumbnailStripCollapsed((value) => !value)}
            >
              {thumbnailStripCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>
            {thumbnailStripCollapsed ? null : <span>{pages.length} 页</span>}
          </div>
          {thumbnailStripCollapsed ? null : (
            <>
              <div className="pdf-page-thumbnails__list">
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
              </div>
              <button
                className="pdf-page-thumbnails__resize"
                type="button"
                aria-label="调整页面缩略图宽度"
                title="拖动调整缩略图宽度"
                onPointerDown={startResizeThumbnails}
              >
                <GripVertical size={14} />
              </button>
            </>
          )}
        </aside>
        <div className="pdf-page-scroll" ref={scrollAreaRef} onScroll={showScrollbarsBriefly}>
          <div className="pdf-page-stage">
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
                        onSelectLayer={onSelectLayer}
                      />
                    ))}
                </section>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
