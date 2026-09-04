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
