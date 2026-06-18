import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, RotateCcw, RotateCw, Ruler, Trash2 } from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url'

import type { SealAssetVersion, SealLayer } from '../../shared/types'
import { assetImageUrl } from '../api/client'
import { fortyMillimeterReferenceRatio, type PageSizeMillimeters } from '../layerGeometry'

const PDF_WORKER_CACHE_VERSION = 'seal-pdf-worker-20260618-reset'
pdfjsLib.GlobalWorkerOptions.workerSrc = `${pdfWorkerUrl}?v=${PDF_WORKER_CACHE_VERSION}`

interface RenderedPage {
  height: number
  pageIndex: number
  width: number
  sizeMm: PageSizeMillimeters
}

interface PdfWorkspaceProps {
  assets: SealAssetVersion[]
  layers: SealLayer[]
  pdfUrl: string
  selectedLayer?: SealLayer | null
  selectedLayerId: string | null
  selectedLayerWidth?: number
  showReference: boolean
  onChangeLayer: (id: string, patch: Partial<SealLayer>, groupPatch?: boolean) => void
  onChangeSelectedLayerText?: (text: string) => void
  onDeleteSelectedLayer?: () => void
  onSelectLayer: (id: string) => void
  onPageSizesChange: (pageSizes: PageSizeMillimeters[]) => void
  onRotateSelectedLayer?: (delta: number) => void
  onSetSelectedLayerWidth?: (widthMm: number) => void
}

function layerLabel(layer: SealLayer) {
  if (layer.type === 'date') return layer.text || '日期'
  return layer.assetName || (layer.type === 'signature' ? '签名' : '印章')
}

function LayerImage({ layer }: { layer: SealLayer }) {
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
          width: `${(1 / layer.clip.widthRatio) * 100}%`,
        }}
      />
    </div>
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
  function startDrag(event: React.PointerEvent<HTMLButtonElement>) {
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

  return (
    <div
      className={selected ? 'seal-layer seal-layer--selected' : 'seal-layer'}
      style={{
        height: `${layer.heightRatio * page.height}px`,
        left: `${layer.xRatio * page.width}px`,
        top: `${layer.yRatio * page.height}px`,
        transform: `rotate(${layer.rotation}deg)`,
        width: `${layer.widthRatio * page.width}px`,
      }}
    >
      <button
        aria-label={`调整 ${layerLabel(layer)}`}
        className="seal-layer__surface"
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onSelectLayer(layer.id)
        }}
        onPointerDown={startDrag}
      >
        {layer.type === 'date' ? <span>{layer.text}</span> : <LayerImage layer={layer} />}
      </button>
    </div>
  )
}

export function PdfWorkspace({
  layers,
  pdfUrl,
  selectedLayer,
  selectedLayerId,
  selectedLayerWidth = 0,
  showReference,
  onChangeLayer,
  onChangeSelectedLayerText,
  onDeleteSelectedLayer,
  onPageSizesChange,
  onRotateSelectedLayer,
  onSelectLayer,
  onSetSelectedLayerWidth,
}: PdfWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [pages, setPages] = useState<RenderedPage[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    const canvases: HTMLCanvasElement[] = []

    async function renderPdf() {
      setError('')
      setPages([])
      const container = containerRef.current
      if (!container || !pdfUrl) return
      container.innerHTML = ''

      try {
        const task = pdfjsLib.getDocument({ url: pdfUrl, withCredentials: true })
        const pdf = await task.promise
        const nextPages: RenderedPage[] = []
        const nextSizes: PageSizeMillimeters[] = []

        for (let index = 1; index <= pdf.numPages; index += 1) {
          if (cancelled) return
          const page = await pdf.getPage(index)
          const viewport = page.getViewport({ scale: 1.35 })
          const canvas = document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) continue

          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          canvas.dataset.pageIndex = String(index - 1)
          canvases.push(canvas)
          container.appendChild(canvas)
          await page.render({ canvas, canvasContext: context, viewport }).promise
          nextPages.push({
            height: canvas.height,
            pageIndex: index - 1,
            width: canvas.width,
            sizeMm: {
              widthMm: (viewport.width / 1.35 / 72) * 25.4,
              heightMm: (viewport.height / 1.35 / 72) * 25.4,
            },
          })
          nextSizes.push(nextPages[nextPages.length - 1].sizeMm)
        }

        if (!cancelled) {
          setPages(nextPages)
          onPageSizesChange(nextSizes)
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
      canvases.forEach((canvas) => canvas.remove())
    }
  }, [onPageSizesChange, pdfUrl])

  if (!pdfUrl) {
    return (
      <div className="pdf-empty-state">
        <strong>上传合同后开始预览</strong>
        <span>PDF 和 Word 会先统一成 PDF，然后在这里盖章、签名和放日期。</span>
      </div>
    )
  }

  return (
    <div className="pdf-workspace">
      {error ? <p className="error-banner">{error}</p> : null}
      {selectedLayer ? (
        <div className="pdf-layer-toolbar" aria-label="PDF 图层调整">
          <div className="pdf-layer-toolbar__meta">
            <strong>{layerLabel(selectedLayer)}</strong>
            <span>{Math.round(selectedLayerWidth)}mm · {Math.round(selectedLayer.rotation)}°</span>
          </div>
          {selectedLayer.type === 'date' ? (
            <input
              aria-label="日期文本"
              value={selectedLayer.text ?? ''}
              onChange={(event) => onChangeSelectedLayerText?.(event.target.value)}
            />
          ) : null}
          <div className="pdf-layer-toolbar__actions">
            <button
              aria-label="缩小图层"
              type="button"
              onClick={() => onSetSelectedLayerWidth?.(Math.max(8, selectedLayerWidth - 4))}
            >
              <Minus size={14} />
            </button>
            <button aria-label="放大图层" type="button" onClick={() => onSetSelectedLayerWidth?.(selectedLayerWidth + 4)}>
              <Plus size={14} />
            </button>
            <button aria-label="左旋 5 度" type="button" onClick={() => onRotateSelectedLayer?.(-5)}>
              <RotateCcw size={14} />
            </button>
            <button aria-label="右旋 5 度" type="button" onClick={() => onRotateSelectedLayer?.(5)}>
              <RotateCw size={14} />
            </button>
            <button aria-label="设为 40mm" type="button" onClick={() => onSetSelectedLayerWidth?.(40)}>
              <Ruler size={14} />
            </button>
            <button aria-label="删除图层" className="pdf-layer-toolbar__danger" type="button" onClick={onDeleteSelectedLayer}>
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ) : null}
      <div className="pdf-render-stack" ref={containerRef} aria-hidden="true" />
      <div className="pdf-overlay-stack" aria-label="PDF 用印预览">
        {pages.map((page) => {
          const reference = fortyMillimeterReferenceRatio(page.sizeMm)
          return (
            <section
              aria-label={`第 ${page.pageIndex + 1} 页`}
              className="pdf-page"
              key={page.pageIndex}
              style={{ height: page.height, width: page.width }}
            >
              {showReference ? (
                <div
                  className="reference-frame"
                  style={{
                    height: `${reference.heightRatio * page.height}px`,
                    width: `${reference.widthRatio * page.width}px`,
                  }}
                >
                  40mm
                </div>
              ) : null}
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
          )
        })}
      </div>
    </div>
  )
}
