import { useMemo, type Dispatch, type DragEvent, type SetStateAction } from 'react'
import type { SealAssetVersion, SealCaseRecord, SealLayer } from '../../shared/types'
import { todayText } from '../appHelpers'
import { clampLayerPosition, DEFAULT_PAGE_SIZE, layerDisplayWidthMillimeters, selectedPageSize, selectPreferredAsset } from '../appPresentation'
import type { PdfWorkspaceDropInput, PdfWorkspaceDropTool } from '../components/PdfWorkspace'
import { createConsecutiveSealLayers, createDateLayer, createNormalStampLayer, synchronizeConsecutiveSealLayers, type PageSizeMillimeters } from '../layerGeometry'

type PdfLayersOptions = {
  activeCase: SealCaseRecord | null
  activePreviewPageIndex: number
  canPlaceTools: boolean
  documentPageCount: number
  enabledAssets: SealAssetVersion[]
  layers: SealLayer[]
  pageSizes: PageSizeMillimeters[]
  selectedAsset: SealAssetVersion | null
  selectedLayer: SealLayer | null
  selectedLayerId: string | null
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setSelectedAssetId: Dispatch<SetStateAction<string>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
}

export function usePdfLayers({ activeCase, activePreviewPageIndex, canPlaceTools, documentPageCount, enabledAssets, layers, pageSizes, selectedAsset, selectedLayer, selectedLayerId, setLayers, setLayersDirty, setSelectedAssetId, setSelectedLayerId }: PdfLayersOptions) {
  function addAssetLayer(
    asset: SealAssetVersion | null,
    placement: SealLayer['placement'] = 'normal',
    placementTarget?: { pageIndex: number; xRatio: number; yRatio: number },
  ) {
    if (!asset || !canPlaceTools || (activeCase?.source === 'feishu' && !enabledAssets.some((candidate) => candidate.id === asset.id))) return
    const pageIndex = placementTarget?.pageIndex ?? (
      placement === 'final-page'
        ? Math.max(0, documentPageCount - 1)
        : Math.min(activePreviewPageIndex, documentPageCount - 1)
    )
    const pageSize = pageSizes[pageIndex] ?? DEFAULT_PAGE_SIZE
    const layer = createNormalStampLayer({
      assetId: asset.assetId,
      assetVersionId: asset.id,
      assetName: asset.name,
      kind: asset.kind,
      defaultRotation: asset.defaultRotation,
      pageIndex,
      pageSize,
      placement,
    })
    const nextLayer = placementTarget
      ? {
          ...layer,
          xRatio: clampLayerPosition(placementTarget.xRatio, layer.widthRatio),
          yRatio: clampLayerPosition(placementTarget.yRatio, layer.heightRatio),
        }
      : layer
    setLayers((current) => [...current, nextLayer])
    setLayersDirty(true)
    setSelectedLayerId(nextLayer.id)
  }

  function addNormalLayer(approvedAsset?: SealAssetVersion) {
    const stampAsset = approvedAsset ?? (selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp'))
    addAssetLayer(stampAsset, 'normal')
  }

  function addSignatureLayer() {
    const signatureAsset = selectedAsset?.kind === 'signature' ? selectedAsset : selectPreferredAsset(enabledAssets, 'signature')
    addAssetLayer(signatureAsset, 'final-page')
  }

  function addConsecutiveLayerGroup(approvedAsset?: SealAssetVersion) {
    const stampAsset = approvedAsset ?? (selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp'))
    if (!stampAsset || !canPlaceTools || (activeCase?.source === 'feishu' && !enabledAssets.some((candidate) => candidate.id === stampAsset.id))) return
    const next = createConsecutiveSealLayers({
      assetId: stampAsset.assetId,
      assetVersionId: stampAsset.id,
      assetName: stampAsset.name,
      defaultRotation: stampAsset.defaultRotation,
      pageCount: documentPageCount,
      pageSize: pageSizes[0] ?? DEFAULT_PAGE_SIZE,
      pageSizes,
      yRatio: 0.38,
    })
    const nextGroupId = next[0]?.groupId
    setLayers((current) => [
      ...current.filter((layer) => layer.placement !== 'consecutive' || layer.groupId !== nextGroupId),
      ...next,
    ])
    setLayersDirty(true)
    setSelectedLayerId(next[0]?.id ?? null)
  }

  function addDate() {
    if (!canPlaceTools) return
    const pageIndex = Math.max(0, documentPageCount - 1)
    const layer = createDateLayer({ pageIndex, text: todayText() })
    setLayers((current) => [...current, layer])
    setLayersDirty(true)
    setSelectedLayerId(layer.id)
  }

  function addDateAt(target: { pageIndex: number; xRatio: number; yRatio: number }) {
    if (!canPlaceTools) return
    const layer = createDateLayer({ pageIndex: target.pageIndex, text: todayText() })
    const nextLayer = {
      ...layer,
      xRatio: clampLayerPosition(target.xRatio, layer.widthRatio),
      yRatio: clampLayerPosition(target.yRatio, layer.heightRatio),
    }
    setLayers((current) => [...current, nextLayer])
    setLayersDirty(true)
    setSelectedLayerId(nextLayer.id)
  }

  function placeDroppedTool(input: PdfWorkspaceDropInput) {
    if (input.tool === 'date') {
      addDateAt(input)
      return
    }

    if (input.tool === 'signature') {
      const signatureAsset = selectedAsset?.kind === 'signature' ? selectedAsset : selectPreferredAsset(enabledAssets, 'signature')
      addAssetLayer(signatureAsset, 'final-page', input)
      return
    }

    const stampAsset = selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp')
    addAssetLayer(stampAsset, 'normal', input)
  }

  function dragTool(tool: PdfWorkspaceDropTool, event: DragEvent<HTMLButtonElement>) {
    event.dataTransfer.setData('application/x-seal-tool', tool)
    event.dataTransfer.effectAllowed = 'copy'
  }

  function updateLayer(id: string, patch: Partial<SealLayer>, groupPatch = false) {
    setLayers((current) => {
      const source = current.find((layer) => layer.id === id)
      const groupId = source?.groupId
      if (groupPatch && source?.placement === 'consecutive' && groupId) {
        const synchronized = synchronizeConsecutiveSealLayers({
          layers: current.filter((layer) => layer.placement === 'consecutive' && layer.groupId === groupId),
          pageSizes,
          patch,
          sourceLayer: source,
        })
        const byId = new Map(synchronized.map((layer) => [layer.id, layer]))
        return current.map((layer) => byId.get(layer.id) ?? layer)
      }
      return current.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer))
    })
    setLayersDirty(true)
  }

  function replaceSelectedLayerAsset(asset: SealAssetVersion) {
    setLayers((current) => {
      const selected = current.find((layer) => layer.id === selectedLayerId)
      if (!selected || selected.type === 'date' || selected.type !== asset.kind) return current

      return current.map((layer) => {
        const shouldReplaceGroup = selected.placement === 'consecutive' && selected.groupId && layer.groupId === selected.groupId
        if (!shouldReplaceGroup && layer.id !== selected.id) return layer

        return {
          ...layer,
          assetId: asset.assetId,
          assetVersionId: asset.id,
          assetName: asset.name,
        }
      })
    })
    setLayersDirty(true)
  }

  function selectAssetForTool(assetVersionId: string) {
    setSelectedAssetId(assetVersionId)
    const asset = enabledAssets.find((item) => item.id === assetVersionId)
    if (asset) replaceSelectedLayerAsset(asset)
  }

  function removeSelectedLayer() {
    if (!selectedLayerId) return
    const selected = layers.find((layer) => layer.id === selectedLayerId)
    setLayers((current) =>
      selected?.placement === 'consecutive' && selected.groupId
        ? current.filter((layer) => layer.groupId !== selected.groupId)
        : current.filter((layer) => layer.id !== selectedLayerId),
    )
    setLayersDirty(true)
    setSelectedLayerId(null)
  }

  const selectedLayerWidth = useMemo(() => {
    if (!selectedLayer) return 0
    return layerDisplayWidthMillimeters(selectedLayer, selectedPageSize(pageSizes, selectedLayer))
  }, [pageSizes, selectedLayer])

  return { addNormalLayer, addSignatureLayer, addConsecutiveLayerGroup, addDate, placeDroppedTool, dragTool, updateLayer, selectAssetForTool, removeSelectedLayer, selectedLayerWidth }
}
