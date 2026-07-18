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
  yRatio,
  defaultRotation = 0,
}: {
  assetId: string
  assetVersionId: string
  assetName: string
  pageCount: number
  pageSize?: PageSizeMillimeters
  yRatio: number
  defaultRotation?: number
}): SealLayer[] {
  const normalizedPageCount = Math.max(1, Math.floor(pageCount))
  const groupId = createLayerId('consecutive')
  const clipWidthRatio = Number((1 / normalizedPageCount).toFixed(6))
  const totalWidthRatio = widthRatioForMillimeters(40, pageSize)
  const segmentWidthRatio = totalWidthRatio / normalizedPageCount
  const heightRatio = fortyMillimeterReferenceRatio(pageSize).heightRatio

  return Array.from({ length: normalizedPageCount }, (_, pageIndex) => ({
    id: `${groupId}-${pageIndex + 1}`,
    type: 'stamp' as const,
    placement: 'consecutive' as const,
    groupId,
    pageIndex,
    assetId,
    assetVersionId,
    assetName,
    xRatio: Math.max(0, 1 - segmentWidthRatio),
    yRatio,
    widthRatio: segmentWidthRatio,
    heightRatio,
    rotation: defaultRotation,
    clip: {
      xRatio: Number((pageIndex / normalizedPageCount).toFixed(6)),
      widthRatio: clipWidthRatio,
    },
  }))
}
