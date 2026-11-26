import { formatMillimeters, layerLabel, pageIndexFromElement } from './pdfWorkspaceLayerUtils'
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { GripVertical, Minus, Plus, RotateCcw, RotateCw, Scaling } from 'lucide-react'
import { Field } from '@trada/ui/form'
import { FloatingPopover } from '@trada/ui/floating'
import { Button } from '@trada/ui/controls'
import type { SealLayer } from '../../shared/types'
import { assetImageUrl } from '../api/client'
import { resizeLayerAtCorner, resizeLayerFromCorner, type LayerResizeCorner } from '../layerGeometry'
import { clampLayerTopLeftRatio, type RenderedPage } from './pdfWorkspaceMath'

const CONSECUTIVE_PREVIEW_EDGE_HEIGHT = 158
const CONSECUTIVE_PREVIEW_MIN_SEGMENT_WIDTH = 10
const CONSECUTIVE_PREVIEW_MAX_SEGMENT_WIDTH = 28
const CONSECUTIVE_PREVIEW_FULL_WIDTH = 116

function findPageElementAtPoint(clientX: number, clientY: number, fallbackPageElement: HTMLElement) {
  const overlay = fallbackPageElement.closest('.pdf-overlay-stack') ?? document
  const pages = Array.from(overlay.querySelectorAll<HTMLElement>('.pdf-page[data-page-index]'))
  const containingPage = pages.find((candidate) => {
    const rect = candidate.getBoundingClientRect()
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
  })

  return containingPage ?? fallbackPageElement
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

export function ConsecutiveSealPreview({
  collapsed,
  layers,
  onResizeLayer,
  onRotateLayer,
  pages,
}: {
  collapsed: boolean
  layers: SealLayer[]
  onResizeLayer: (scale: number) => void
  onRotateLayer: (deltaDegrees: number) => void
  pages: RenderedPage[]
}) {
  const previewItems = layers
    .map((layer) => ({ layer, page: pages.find((page) => page.pageIndex === layer.pageIndex) }))
    .filter((item): item is { layer: SealLayer; page: RenderedPage } => Boolean(item.page))

  if (previewItems.length === 0 || collapsed) return null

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

  return (
    <section className="consecutive-seal-preview" aria-label="骑缝章效果预览">
      <header className="consecutive-seal-preview__header">
        <div>
          <strong>骑缝章预览</strong>
          <span>右侧页边，{pageCount} 页叠页</span>
        </div>
        <div className="consecutive-seal-preview__actions">
          <span>整章 {formatMillimeters(totalWidthMm)}mm</span>
          <button type="button" aria-label="缩小骑缝章" title="缩小骑缝章" onClick={() => onResizeLayer(0.92)}>
            <Minus size={13} />
          </button>
          <button type="button" aria-label="放大骑缝章" title="放大骑缝章" onClick={() => onResizeLayer(1.08)}>
            <Plus size={13} />
          </button>
          <button type="button" aria-label="逆时针旋转骑缝章" title="逆时针旋转骑缝章" onClick={() => onRotateLayer(-5)}>
            <RotateCcw size={13} />
          </button>
          <button type="button" aria-label="顺时针旋转骑缝章" title="顺时针旋转骑缝章" onClick={() => onRotateLayer(5)}>
            <RotateCw size={13} />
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

export function LayerView({
  layer,
  page,
  selected,
  onChangeLayer,
  onSelectLayer,
  onDeleteLayer,
  onDeselectLayer,
  registerGesture,
  revealLayer,
}: {
  layer: SealLayer
  page: RenderedPage
  selected: boolean
  onChangeLayer: (id: string, patch: Partial<SealLayer>, groupPatch?: boolean) => void
  onSelectLayer: (id: string) => void
  onDeleteLayer?: () => void
  onDeselectLayer?: () => void
  registerGesture: (cleanup: (() => void) | null) => void
  revealLayer: () => void
}) {
  const layerName = layerLabel(layer)
  // Keep date layout in physical PDF points so zoom cannot change its placement
  // relative to the exported Helvetica text (same baseline and minimum size).
  const dateWidth = layer.widthRatio * page.sizeMm.widthMm * 72 / 25.4
  const dateHeight = layer.heightRatio * page.sizeMm.heightMm * 72 / 25.4

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return
    const pageElement = event.currentTarget.closest('.pdf-page') as HTMLElement | null
    if (!pageElement) return
    event.preventDefault()
    event.stopPropagation()
    onSelectLayer(layer.id)

    const rect = pageElement.getBoundingClientRect()
    const startX = event.clientX
    const startY = event.clientY
    const pointerId = event.pointerId
    const originX = layer.xRatio
    const originY = layer.yRatio
    const pointerOffsetX = startX - (rect.left + originX * rect.width)
    const pointerOffsetY = startY - (rect.top + originY * rect.height)
    let currentPageElement = pageElement
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const targetPageElement = findPageElementAtPoint(moveEvent.clientX, moveEvent.clientY, currentPageElement)
      const targetPageIndex = pageIndexFromElement(targetPageElement)
      const targetRect = targetPageElement.getBoundingClientRect()
      if (targetPageIndex === null || !targetRect.width || !targetRect.height) return
      currentPageElement = targetPageElement

      const nextX = clampLayerTopLeftRatio(
        (moveEvent.clientX - targetRect.left - pointerOffsetX) / targetRect.width,
        layer.widthRatio,
      )
      const nextY = clampLayerTopLeftRatio(
        (moveEvent.clientY - targetRect.top - pointerOffsetY) / targetRect.height,
        layer.heightRatio,
      )
      onChangeLayer(
        layer.id,
        { pageIndex: targetPageIndex, xRatio: nextX, yRatio: nextY },
        layer.placement === 'consecutive',
      )
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      cleanup()
      registerGesture(null)
    }

    registerGesture(cleanup)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return
    const corner = event.currentTarget.dataset.resizeCorner as LayerResizeCorner
    const pageElement = event.currentTarget.closest('.pdf-page') as HTMLElement | null
    if (!pageElement) return
    const rect = pageElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    const pointerId = event.pointerId
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      onChangeLayer(layer.id, resizeLayerFromCorner({
        layer,
        pageSize: page.sizeMm,
        corner,
        deltaXRatio: (moveEvent.clientX - startX) / rect.width,
        deltaYRatio: (moveEvent.clientY - startY) / rect.height,
      }))
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      cleanup()
      registerGesture(null)
      revealLayer()
    }
    registerGesture(cleanup)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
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
        <div className="selected-reference-frame" aria-label={`40mm 参考框：${layerName}`} />
      ) : null}
      <button
        aria-label={`调整 ${layerName}`}
        className="seal-layer__surface"
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onSelectLayer(layer.id)
        }}
        onKeyDown={(event) => {
          if (!selected) return
          const stepMm = event.shiftKey ? 5 : 1
          const stepX = stepMm / page.sizeMm.widthMm
          const stepY = stepMm / page.sizeMm.heightMm
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            onChangeLayer(layer.id, { xRatio: clampLayerTopLeftRatio(layer.xRatio - stepX, layer.widthRatio) }, layer.placement === 'consecutive')
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            onChangeLayer(layer.id, { xRatio: clampLayerTopLeftRatio(layer.xRatio + stepX, layer.widthRatio) }, layer.placement === 'consecutive')
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            onChangeLayer(layer.id, { yRatio: clampLayerTopLeftRatio(layer.yRatio - stepY, layer.heightRatio) }, layer.placement === 'consecutive')
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            onChangeLayer(layer.id, { yRatio: clampLayerTopLeftRatio(layer.yRatio + stepY, layer.heightRatio) }, layer.placement === 'consecutive')
          } else if (event.key === '[' && layer.placement !== 'consecutive') {
            event.preventDefault()
            onChangeLayer(layer.id, { rotation: layer.rotation - 1 }, false)
          } else if (event.key === ']' && layer.placement !== 'consecutive') {
            event.preventDefault()
            onChangeLayer(layer.id, { rotation: layer.rotation + 1 }, false)
          } else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            onDeleteLayer?.()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            onDeselectLayer?.()
          }
        }}
        onPointerDown={startDrag}
      >
        {layer.type === 'date' ? (
          <svg width="100%" height="100%" viewBox={`0 0 ${dateWidth} ${dateHeight}`} overflow="visible" aria-hidden="true">
            <text x="0" y={dateHeight * 0.76} fontSize={Math.max(8, dateHeight * 0.55)} fontFamily="Helvetica, Arial, sans-serif" fontWeight="400" fill="#1f211f">{layer.text}</text>
          </svg>
        ) : (
          <LayerImage layer={layer} rotateClippedImage={layer.placement === 'consecutive'} />
        )}
      </button>
      <button
        aria-label={`拖动 ${layerName}`}
        className="seal-layer__drag-grip"
        title="拖动图层"
        tabIndex={selected ? 0 : -1}
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onSelectLayer(layer.id)
        }}
        onPointerDown={startDrag}
      >
        <GripVertical size={14} strokeWidth={2.4} />
      </button>
      {selected && layer.placement !== 'consecutive' ? (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
        <button
          key={corner}
          type="button"
          className={`seal-layer__resize-handle seal-layer__resize-handle--${corner}`}
          data-resize-corner={corner}
          aria-label={`从${({ nw: '左上角', ne: '右上角', sw: '左下角', se: '右下角' })[corner]}缩放 ${layerName}`}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            const scale = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1.08
              : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? 0.92 : null
            if (scale === null) return
            event.preventDefault()
            event.stopPropagation()
            onChangeLayer(layer.id, resizeLayerAtCorner(layer, page.sizeMm, corner, scale))
          }}
        />
      )) : null}
    </div>
  )
}

export function LayerSizeControl({ layer, widthMm, limits, onResize }: { layer: SealLayer; widthMm: number; limits: { min: number; max: number }; onResize: (scale: number) => void }) {
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  return <>
    <button
      ref={anchorRef}
      type="button"
      aria-label="设置图层尺寸"
      aria-expanded={open}
      onClick={() => {
        setDraft(formatMillimeters(widthMm))
        setError('')
        setOpen((value) => !value)
      }}
    ><Scaling size={14} /></button>
    <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} placement="left-start" width={210} label="图层尺寸" initialFocus className="seal-layer-size-popover">
      <form onSubmit={(event) => {
        event.preventDefault()
        const width = Number(draft.trim())
        if (!draft.trim() || !Number.isFinite(width) || width <= 0 || width < widthMm * limits.min || width > widthMm * limits.max) {
          setError(`宽度须在 ${formatMillimeters(widthMm * limits.min)}–${formatMillimeters(widthMm * limits.max)}mm 之间`)
          return
        }
        onResize(width / widthMm)
        setOpen(false)
      }}>
        <Field label={layer.placement === 'consecutive' ? '整章宽度（mm）' : '宽度（mm）'} inputMode="decimal" value={draft} onChange={(value) => { setDraft(value); setError('') }} />
        {error ? <p className="seal-layer-size-error" role="alert">{error}</p> : null}
        <Button type="submit" variant="primary">应用尺寸</Button>
      </form>
    </FloatingPopover>
  </>
}

