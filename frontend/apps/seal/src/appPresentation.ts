import type { SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import { caseFormText, PENDING_CASE_TITLE } from './casePresentation'
import { layerWidthMillimeters, type PageSizeMillimeters } from './layerGeometry'

export const DEFAULT_PAGE_SIZE: PageSizeMillimeters = { widthMm: 210, heightMm: 297 }

const SEAL_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function formatSealDateTime(value: string | null | undefined) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : SEAL_DATE_TIME_FORMATTER.format(date)
}

export function caseDisplayTitle(record: SealCaseRecord | null) {
  return record?.title.trim() || PENDING_CASE_TITLE
}

export function caseDisplayReason(record: SealCaseRecord) {
  return record.sealReason
}

export function selectedPageSize(pageSizes: PageSizeMillimeters[], layer: SealLayer | null) {
  return pageSizes[layer?.pageIndex ?? 0] ?? DEFAULT_PAGE_SIZE
}

export function layerDisplayWidthMillimeters(layer: SealLayer, pageSize: PageSizeMillimeters) {
  const layerWidth = layerWidthMillimeters(layer, pageSize)
  if (layer.placement === 'consecutive' && layer.clip) {
    return layerWidth / layer.clip.widthRatio
  }
  return layerWidth
}

export function clampLayerPosition(value: number, sizeRatio: number) {
  return Math.max(0, Math.min(0.98 - sizeRatio, value - sizeRatio / 2))
}

export function selectPreferredAsset(assets: SealAssetVersion[], kind: SealAssetVersion['kind']) {
  return assets.find((asset) => asset.kind === kind && asset.enabled) ?? null
}

export function caseInfoMatchesRecord(record: SealCaseRecord, input: { title: string; sealReason: string; oaExternalRef?: string }) {
  return (
    record.title.trim() === input.title &&
    (record.sealReason.trim() === input.sealReason || caseFormText(record) === input.sealReason) &&
    (record.oaExternalRef || '') === (input.oaExternalRef ?? '')
  )
}

export function assetFolderLabel(asset: Pick<SealAssetVersion, 'folderId'>, folders: SealAssetFolder[]) {
  if (!asset.folderId) return '未分类'

  return folders.find((folder) => folder.id === asset.folderId)?.name ?? '未知文件夹'
}

export function layerAssetTypeLabel(layer: SealLayer) {
  return layer.type === 'signature' ? '签名' : '印章'
}

export function caseAssetUsage(record: SealCaseRecord) {
  const usage = new Map<string, {
    consecutiveGroups: Map<string, Set<number>>
    id: string
    label: string
    normalCount: number
    type: string
  }>()
  for (const layer of record.layers) {
    if (!layer.assetVersionId) continue
    const key = `${layer.type}:${layer.assetVersionId}:${layer.assetName ?? ''}`
    let current = usage.get(key)
    if (!current) {
      current = {
        consecutiveGroups: new Map(),
        id: key,
        label: layer.assetName || '未命名资产',
        normalCount: 0,
        type: layerAssetTypeLabel(layer),
      }
      usage.set(key, current)
    }

    if (layer.placement === 'consecutive') {
      const groupId = layer.groupId || `legacy:${key}`
      const pages = current.consecutiveGroups.get(groupId) ?? new Set<number>()
      pages.add(layer.pageIndex)
      current.consecutiveGroups.set(groupId, pages)
    } else {
      current.normalCount += 1
    }
  }

  return Array.from(usage.values()).map((asset) => {
    const consecutiveGroupCount = asset.consecutiveGroups.size
    const consecutivePageCount = Array.from(asset.consecutiveGroups.values())
      .reduce((count, pages) => count + pages.size, 0)
    const details: string[] = []

    if (asset.type === '印章' && asset.normalCount > 0) {
      details.push(`普通章 ${asset.normalCount}处`)
    } else if (asset.type === '签名' && asset.normalCount > 0) {
      details.push(`${asset.normalCount}处`)
    }
    if (consecutiveGroupCount > 0) {
      const pageLabel = consecutiveGroupCount === 1 ? `${consecutivePageCount}页` : `共${consecutivePageCount}页`
      details.push(`骑缝章 ${consecutiveGroupCount}组（${pageLabel}）`)
    }

    return {
      id: asset.id,
      label: asset.label,
      summary: `${asset.type}：${asset.label}${details.length > 0 ? ` · ${details.join(' · ')}` : ''}`,
    }
  })
}
