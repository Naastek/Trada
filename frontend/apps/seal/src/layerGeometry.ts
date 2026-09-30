import type { SealAssetVersion, SealLayer } from '../shared/types'

export interface PageSizeMillimeters {
  widthMm: number
  heightMm: number
}

export function fortyMillimeterReferenceRatio(pageSize: PageSizeMillimeters) {
  return {
    widthRatio: 40 / pageSize.widthMm,
    heightRatio: 40 / pageSize.heightMm,
  }
}

export function layerWidthMillimeters(layer: Pick<SealLayer, 'widthRatio'>, pageSize: PageSizeMillimeters): number {
  return layer.widthRatio * pageSize.widthMm
}

export type LayerResizeCorner = 'nw' | 'ne' | 'sw' | 'se'

export function layerScaleLimits(layer: SealLayer) {
  // Bounds apply to the complete image, not each narrow consecutive slice.
  const clipWidth = layer.placement === 'consecutive' ? layer.clip?.widthRatio ?? 1 : 1
  const width = layer.widthRatio / clipWidth
  const height = layer.heightRatio
  if (!(width > 0) || !(height > 0)) return { min: 1, max: 1 }
  const max = Math.min(0.72 / width, 0.72 / height)
  return { min: Math.min(max, Math.max(0.012 / width, 0.012 / height)), max }
}

export function groupLayerScaleLimits(layers: SealLayer[]) {
  const limits = layers.map(layerScaleLimits)
  const max = Math.min(...limits.map((limit) => limit.max))
  return { min: Math.min(max, Math.max(...limits.map((limit) => limit.min))), max }
}

export function resizeLayerDimensions(layer: SealLayer, scale: number, limits = layerScaleLimits(layer)) {
  const boundedScale = Number.isFinite(scale) ? Math.max(limits.min, Math.min(limits.max, scale)) : 1
  return {
    widthRatio: layer.widthRatio * boundedScale,
    heightRatio: layer.heightRatio * boundedScale,
  }
}

export function pageLayerScaleLimits(layer: SealLayer, pageSize: PageSizeMillimeters) {
  const width = layer.widthRatio * pageSize.widthMm
  const height = layer.heightRatio * pageSize.heightMm
  const radians = layer.rotation * Math.PI / 180
  const cos = Math.abs(Math.cos(radians))
  const sin = Math.abs(Math.sin(radians))
  const limits = layerScaleLimits(layer)
  const max = Math.min(limits.max,
    pageSize.widthMm / (cos * width + sin * height),
    pageSize.heightMm / (sin * width + cos * height))
  return { min: Math.min(limits.min, max), max }
}

/** Toolbar resizing may reposition a layer to keep the requested size on-page. */
export function resizeLayerWithinPage(layer: SealLayer, pageSize: PageSizeMillimeters, scale: number) {
  const dimensions = resizeLayerDimensions(layer, scale, pageLayerScaleLimits(layer, pageSize))
  const width = dimensions.widthRatio * pageSize.widthMm
  const height = dimensions.heightRatio * pageSize.heightMm
  const radians = layer.rotation * Math.PI / 180
  const cos = Math.abs(Math.cos(radians))
  const sin = Math.abs(Math.sin(radians))
  const halfWidth = Math.max(width, cos * width + sin * height) / 2
  const halfHeight = Math.max(height, sin * width + cos * height) / 2
  const centerX = Math.max(halfWidth, Math.min(pageSize.widthMm - halfWidth, layer.xRatio * pageSize.widthMm + width / 2))
  const centerY = Math.max(halfHeight, Math.min(pageSize.heightMm - halfHeight, layer.yRatio * pageSize.heightMm + height / 2))
  return { ...dimensions,
    xRatio: Math.max(0, (centerX - width / 2) / pageSize.widthMm),
    yRatio: Math.max(0, (centerY - height / 2) / pageSize.heightMm),
  }
}

export function cornerLayerScaleLimits(layer: SealLayer, pageSize: PageSizeMillimeters, corner: LayerResizeCorner) {
  const width = layer.widthRatio * pageSize.widthMm
  const height = layer.heightRatio * pageSize.heightMm
  const sx = corner.endsWith('w') ? -1 : 1
  const sy = corner.startsWith('n') ? -1 : 1
  const radians = layer.rotation * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const offsetX = cos * sx * width / 2 - sin * sy * height / 2
  const offsetY = sin * sx * width / 2 + cos * sy * height / 2
  const anchorX = layer.xRatio * pageSize.widthMm + width / 2 - offsetX
  const anchorY = layer.yRatio * pageSize.heightMm + height / 2 - offsetY
  if (anchorX < 0 || anchorY < 0 || anchorX > pageSize.widthMm || anchorY > pageSize.heightMm) {
    return { min: 0, max: 0 }
  }
  // Keep both the rotated outline and the stored unrotated frame within the
  // page, while keeping the opposite corner fixed throughout the gesture.
  const halfWidth = Math.max(width / 2, (Math.abs(cos) * width + Math.abs(sin) * height) / 2)
  const halfHeight = Math.max(height / 2, (Math.abs(sin) * width + Math.abs(cos) * height) / 2)
  const limits = layerScaleLimits(layer)
  const edgeLimit = (distance: number, extent: number) => extent > 1e-9 ? distance / extent : Infinity
  const max = Math.min(limits.max,
    edgeLimit(anchorX, halfWidth - offsetX), edgeLimit(pageSize.widthMm - anchorX, halfWidth + offsetX),
    edgeLimit(anchorY, halfHeight - offsetY), edgeLimit(pageSize.heightMm - anchorY, halfHeight + offsetY))
  return { min: Math.min(limits.min, Math.max(0, max)), max: Math.max(0, max) }
}

export function resizeLayerFromCorner({ layer, pageSize, corner, deltaXRatio, deltaYRatio }: {
  layer: SealLayer
  pageSize: PageSizeMillimeters
  corner: LayerResizeCorner
  deltaXRatio: number
  deltaYRatio: number
}): Pick<SealLayer, 'xRatio' | 'yRatio' | 'widthRatio' | 'heightRatio'> {
  const width = layer.widthRatio * pageSize.widthMm
  const height = layer.heightRatio * pageSize.heightMm
  const sx = corner.endsWith('w') ? -1 : 1
  const sy = corner.startsWith('n') ? -1 : 1
  const radians = layer.rotation * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = deltaXRatio * pageSize.widthMm
  const dy = deltaYRatio * pageSize.heightMm
  const localX = cos * dx + sin * dy
  const localY = -sin * dx + cos * dy
  const scale = 1 + (sx * width * localX + sy * height * localY) / (width * width + height * height)
  const offsetX = cos * sx * width / 2 - sin * sy * height / 2
  const offsetY = sin * sx * width / 2 + cos * sy * height / 2
  const limits = cornerLayerScaleLimits(layer, pageSize, corner)
  if (!(limits.max > 0)) {
    return { xRatio: layer.xRatio, yRatio: layer.yRatio, widthRatio: layer.widthRatio, heightRatio: layer.heightRatio }
  }
  const dimensions = resizeLayerDimensions(layer, scale, limits)
  const actualScale = dimensions.widthRatio / layer.widthRatio
  const x = layer.xRatio * pageSize.widthMm + width / 2 + offsetX * (actualScale - 1) - width * actualScale / 2
  const y = layer.yRatio * pageSize.heightMm + height / 2 + offsetY * (actualScale - 1) - height * actualScale / 2
  return {
    ...dimensions,
    xRatio: Math.max(0, Math.min(1 - dimensions.widthRatio, x / pageSize.widthMm)),
    yRatio: Math.max(0, Math.min(1 - dimensions.heightRatio, y / pageSize.heightMm)),
  }
}

export function resizeLayerAtCorner(layer: SealLayer, pageSize: PageSizeMillimeters, corner: LayerResizeCorner, scale: number) {
  const sx = corner.endsWith('w') ? -1 : 1
  const sy = corner.startsWith('n') ? -1 : 1
  const radians = layer.rotation * Math.PI / 180
  const dx = sx * layer.widthRatio * pageSize.widthMm * (scale - 1)
  const dy = sy * layer.heightRatio * pageSize.heightMm * (scale - 1)
  return resizeLayerFromCorner({ layer, pageSize, corner,
    deltaXRatio: (Math.cos(radians) * dx - Math.sin(radians) * dy) / pageSize.widthMm,
    deltaYRatio: (Math.sin(radians) * dx + Math.cos(radians) * dy) / pageSize.heightMm,
  })
}

export function widthRatioForMillimeters(widthMm: number, pageSize: PageSizeMillimeters): number {
  return Math.max(0.005, widthMm / pageSize.widthMm)
}

function ratioForConsecutiveWidthMillimeters(widthMm: number, pageSize: PageSizeMillimeters): number {
  return widthMm / pageSize.widthMm
}

function ratioForConsecutiveHeightMillimeters(heightMm: number, pageSize: PageSizeMillimeters): number {
  return heightMm / pageSize.heightMm
}

function createLayerId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`
}

export function createNormalStampLayer({
  assetId,
  assetVersionId,
  assetName,
  pageIndex,
  pageSize,
  kind = 'stamp',
  placement = 'normal',
  defaultRotation = 0,
}: {
  assetId: string
  assetVersionId: string
  assetName: string
  pageIndex: number
  pageSize: PageSizeMillimeters
  kind?: SealAssetVersion['kind']
  placement?: SealLayer['placement']
  defaultRotation?: number
}): SealLayer {
  const widthRatio = widthRatioForMillimeters(40, pageSize)

  return {
    id: createLayerId(kind),
    type: kind,
    placement,
    pageIndex,
    assetId,
    assetVersionId,
    assetName,
    xRatio: placement === 'final-page' ? 0.62 : 0.58,
    yRatio: placement === 'final-page' ? 0.72 : 0.58,
    widthRatio,
    heightRatio: widthRatio * (pageSize.widthMm / pageSize.heightMm),
    rotation: defaultRotation,
  }
}

export function createDateLayer({
  pageIndex,
  text,
}: {
  pageIndex: number
  text: string
}): SealLayer {
  return {
    id: createLayerId('date'),
    type: 'date',
    placement: 'final-page',
    pageIndex,
    text,
    xRatio: 0.62,
    yRatio: 0.86,
    widthRatio: 0.2,
    heightRatio: 0.035,
    rotation: 0,
  }
}

export function createConsecutiveSealLayers({
  assetId,
  assetVersionId,
  assetName,
  pageCount,
  pageSize = { widthMm: 210, heightMm: 297 },
  pageSizes = [],
  yRatio,
  defaultRotation = 0,
}: {
  assetId: string
  assetVersionId: string
  assetName: string
  pageCount: number
  pageSize?: PageSizeMillimeters
  pageSizes?: PageSizeMillimeters[]
  yRatio: number
  defaultRotation?: number
}): SealLayer[] {
  const normalizedPageCount = Math.max(1, Math.floor(pageCount))
  const groupId = createLayerId('consecutive')
  const clipWidthRatio = Number((1 / normalizedPageCount).toFixed(6))
  const displayedPageSizes = Array.from(
    { length: normalizedPageCount },
    (_, pageIndex) => pageSizes[pageIndex] ?? pageSize,
  )
  // Keep the old same-page lower bound on the complete seal, then split that
  // physical width across pages. A per-slice lower bound changes the total
  // width when a document has many pages.
  const totalWidthMm = widthRatioForMillimeters(40, displayedPageSizes[0]) * displayedPageSizes[0].widthMm
  const segmentWidthMm = totalWidthMm / normalizedPageCount
  const heightMm = 40
  const yMm = clampConsecutiveTopMillimeters(
    yRatio * displayedPageSizes[0].heightMm,
    displayedPageSizes,
    heightMm,
  )

  return Array.from({ length: normalizedPageCount }, (_, pageIndex) => {
    const displayedPageSize = displayedPageSizes[pageIndex]
    const segmentWidthRatio = ratioForConsecutiveWidthMillimeters(segmentWidthMm, displayedPageSize)
    const heightRatio = ratioForConsecutiveHeightMillimeters(heightMm, displayedPageSize)

    return {
      id: `${groupId}-${pageIndex + 1}`,
      type: 'stamp' as const,
      placement: 'consecutive' as const,
      groupId,
      pageIndex,
      assetId,
      assetVersionId,
      assetName,
      xRatio: Math.max(0, 1 - segmentWidthRatio),
      yRatio: yMm / displayedPageSize.heightMm,
      widthRatio: segmentWidthRatio,
      heightRatio,
      rotation: defaultRotation,
      clip: {
        xRatio: Number((pageIndex / normalizedPageCount).toFixed(6)),
        widthRatio: clipWidthRatio,
      },
    }
  })
}

function pageSizeForLayer(pageSizes: PageSizeMillimeters[], pageIndex: number) {
  return pageSizes[pageIndex] ?? { widthMm: 210, heightMm: 297 }
}

function clampConsecutiveTopMillimeters(yMm: number, pageSizes: PageSizeMillimeters[], heightMm: number) {
  const maximumTopMm = Math.min(
    ...pageSizes.map((pageSize) => Math.max(0, pageSize.heightMm * 0.98 - heightMm)),
  )
  return Math.max(0, Math.min(maximumTopMm, yMm))
}

/**
 * A consecutive seal shares a physical size and vertical position across pages.
 * Ratios are page-local, so linked updates must translate through the page sizes.
 */
export function synchronizeConsecutiveSealLayers({
  layers,
  pageSizes,
  patch,
  sourceLayer,
}: {
  layers: SealLayer[]
  pageSizes: PageSizeMillimeters[]
  patch: Partial<SealLayer>
  sourceLayer: SealLayer
}): SealLayer[] {
  const sourcePageSize = pageSizeForLayer(pageSizes, sourceLayer.pageIndex)
  const widthChanged = patch.widthRatio !== undefined
  const heightChanged = patch.heightRatio !== undefined
  const yChanged = patch.yRatio !== undefined
  const targetWidthMm = (patch.widthRatio ?? sourceLayer.widthRatio) * sourcePageSize.widthMm
  const targetHeightMm = (patch.heightRatio ?? sourceLayer.heightRatio) * sourcePageSize.heightMm
  const targetYMm = (patch.yRatio ?? sourceLayer.yRatio) * sourcePageSize.heightMm
  const geometryChanged = widthChanged || heightChanged || yChanged
  const groupPageSizes = layers.map((layer) => pageSizeForLayer(pageSizes, layer.pageIndex))
  const synchronizedYMm = geometryChanged
    ? clampConsecutiveTopMillimeters(targetYMm, groupPageSizes, targetHeightMm)
    : 0

  return layers.map((layer) => {
    const pageSize = pageSizeForLayer(pageSizes, layer.pageIndex)
    const widthRatio = geometryChanged ? ratioForConsecutiveWidthMillimeters(targetWidthMm, pageSize) : layer.widthRatio
    const heightRatio = geometryChanged ? ratioForConsecutiveHeightMillimeters(targetHeightMm, pageSize) : layer.heightRatio
    const yRatio = geometryChanged ? synchronizedYMm / pageSize.heightMm : layer.yRatio

    return {
      ...layer,
      xRatio: geometryChanged ? Math.max(0, 1 - widthRatio) : layer.xRatio,
      yRatio,
      widthRatio,
      heightRatio,
      rotation: patch.rotation ?? layer.rotation,
    }
  })
}
