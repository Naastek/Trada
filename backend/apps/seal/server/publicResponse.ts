import type { FeishuBatchFinalizeResponse, FeishuBatchWorkbench, SealAssetVersion } from '../shared/types.js'

export function publicAsset(asset: SealAssetVersion) {
  return {
    id: asset.id,
    assetId: asset.assetId,
    kind: asset.kind,
    name: asset.name,
    folderId: asset.folderId,
    ownerAuthUserId: asset.ownerAuthUserId,
    imageHash: asset.imageHash,
    widthPx: asset.widthPx,
    heightPx: asset.heightPx,
    defaultRotation: asset.defaultRotation,
    canRestoreCrop: asset.canRestoreCrop,
    enabled: asset.enabled,
    createdAt: asset.createdAt,
  }
}

export function publicFeishuBatch(batch: FeishuBatchWorkbench): FeishuBatchWorkbench {
  return {
    ...batch,
    attachments: batch.attachments.map((attachment) => ({
      ...attachment,
      case: {
        ...attachment.case,
        sourceFilePath: '',
        normalizedPdfPath: '',
        previewPdfPath: '',
        archivedPdfPath: '',
      },
    })),
  }
}

export function publicFeishuBatchFinalizeResponse(result: FeishuBatchFinalizeResponse): FeishuBatchFinalizeResponse {
  return { ...result, batch: publicFeishuBatch(result.batch) }
}
