import { describe, expect, it } from 'vitest'
import type { FeishuBatchFinalizeResponse, FeishuBatchWorkbench, SealAssetVersion } from '../shared/types.js'

import { publicAsset, publicFeishuBatch, publicFeishuBatchFinalizeResponse } from './publicResponse.js'

describe('Seal public response projection', () => {
  it('preserves an empty attachment list in batch and finalize responses', () => {
    const batch = { id: 'empty', attachments: [] } as unknown as FeishuBatchWorkbench
    expect(publicFeishuBatch(batch)).toEqual(batch)
    expect(publicFeishuBatchFinalizeResponse({ batch } as FeishuBatchFinalizeResponse)).toEqual({ batch })
  })

  it('returns only the explicit public asset fields', () => {
    const asset = {
      id: 'version-1', assetId: 'asset-1', kind: 'stamp', name: '样本章', folderId: 'folder-1',
      ownerAuthUserId: 'actor-1', imageHash: 'hash-1', widthPx: 120, heightPx: 120,
      defaultRotation: 0, enabled: true, createdAt: '2026-10-22T00:00:00.000Z',
      privateFixtureField: 'private-value',
    } as SealAssetVersion & { privateFixtureField: string }

    expect(publicAsset(asset)).toEqual({
      id: 'version-1', assetId: 'asset-1', kind: 'stamp', name: '样本章', folderId: 'folder-1',
      ownerAuthUserId: 'actor-1', imageHash: 'hash-1', widthPx: 120, heightPx: 120,
      defaultRotation: 0, canRestoreCrop: undefined, enabled: true, createdAt: '2026-10-22T00:00:00.000Z',
    })
  })

  it('redacts private paths from each attachment without changing the stored batch', () => {
    const caseRecord = {
      id: 'case-1', sourceFilePath: '/private/source.pdf', normalizedPdfPath: '/private/normalized.pdf',
      previewPdfPath: '/private/preview.pdf', archivedPdfPath: '/private/archive.pdf',
    }
    const batch = {
      id: 'batch-1', attachments: [{ attachmentIndex: 2, case: caseRecord }, { attachmentIndex: 1, case: caseRecord }],
    } as unknown as FeishuBatchWorkbench

    const projected = publicFeishuBatch(batch)
    expect(projected.attachments.map((attachment) => attachment.attachmentIndex)).toEqual([2, 1])
    for (const attachment of projected.attachments) {
      expect(attachment.case).toMatchObject({
        sourceFilePath: '', normalizedPdfPath: '', previewPdfPath: '', archivedPdfPath: '',
      })
    }
    expect(JSON.stringify(projected)).not.toContain('/private/')
    expect(batch.attachments[0].case.sourceFilePath).toBe('/private/source.pdf')
    expect(publicFeishuBatchFinalizeResponse({ batch } as FeishuBatchFinalizeResponse).batch.attachments[0].case.sourceFilePath).toBe('')
  })
})
