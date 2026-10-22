import { describe, expect, it } from 'vitest'
import type { SealLayer } from '../shared/types.js'
import { mapAsset, mapAssetFolder, usedAssetDetails, type AssetRow } from './repositoryAssetModel.js'

const assetRow: AssetRow = {
  id: 'version-1', asset_id: 'asset-1', kind: 'signature', name: '签名', folder_id: 'folder-1',
  owner_auth_user_id: 'user-1', image_path: '/assets/a.png', image_hash: 'hash-1',
  image_size_bytes: 42, width_px: 120, height_px: 60, default_rotation: -12.5,
  enabled: 1, created_at: '2026-10-22T00:00:00.000Z',
}

const layer = (id: string, overrides: Partial<SealLayer> = {}): SealLayer => ({
  id, type: 'stamp', pageIndex: 0, xRatio: 0.1, yRatio: 0.2,
  widthRatio: 0.3, heightRatio: 0.4, rotation: 0, ...overrides,
})

describe('Seal repository asset projections', () => {
  it('projects signature fields and exact enabled semantics without leaking storage-only size', () => {
    const before = structuredClone(assetRow)
    expect(mapAsset(assetRow)).toEqual({
      id: 'version-1', assetId: 'asset-1', kind: 'signature', name: '签名', folderId: 'folder-1',
      ownerAuthUserId: 'user-1', imagePath: '/assets/a.png', imageHash: 'hash-1',
      widthPx: 120, heightPx: 60, defaultRotation: -12.5, canRestoreCrop: false,
      enabled: true, createdAt: '2026-10-22T00:00:00.000Z',
    })
    expect(mapAsset({ ...assetRow, kind: 'unknown', enabled: 2 })).toMatchObject({ kind: 'stamp', enabled: false })
    expect(mapAsset({ ...assetRow, name: '名称\r\n原文', enabled: 0 })).toMatchObject({ name: '名称\r\n原文', enabled: false })
    expect(assetRow).toEqual(before)
  })

  it('projects every folder kind as a stamp folder', () => {
    expect(mapAssetFolder({ id: 'folder-1', kind: 'signature', name: '常用', created_at: '2026-10-22' }))
      .toEqual({ id: 'folder-1', kind: 'stamp', name: '常用', createdAt: '2026-10-22' })
  })

  it('retains duplicate used versions and source layer order while defaulting optional fields', () => {
    const layers = [
      layer('without-asset'),
      layer('first', { assetVersionId: 'version-1', assetId: 'asset-1', assetName: '公章', placement: 'consecutive', pageIndex: 2 }),
      layer('second', { assetVersionId: 'version-1', pageIndex: 0, type: 'signature' }),
      layer('third', { assetVersionId: '', pageIndex: 3 }),
    ]
    const before = structuredClone(layers)
    expect(usedAssetDetails([])).toEqual([])
    expect(usedAssetDetails(layers)).toEqual([
      { assetId: 'asset-1', assetName: '公章', assetVersionId: 'version-1', pageIndex: 2, placement: 'consecutive', type: 'stamp' },
      { assetId: '', assetName: '', assetVersionId: 'version-1', pageIndex: 0, placement: 'normal', type: 'signature' },
    ])
    expect(layers).toEqual(before)
  })
})
