import { describe, expect, it } from 'vitest'
import type { SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import { assetFolderLabel, caseAssetUsage, caseDisplayReason, caseDisplayTitle, caseInfoMatchesRecord, clampLayerPosition, formatSealDateTime, layerDisplayWidthMillimeters, selectedPageSize, selectPreferredAsset } from './appPresentation'

function layer(input: Partial<SealLayer>): SealLayer {
  return { id: 'layer', type: 'stamp', placement: 'normal', pageIndex: 0, assetId: 'asset', assetVersionId: 'version', assetName: '合同章', xRatio: 0, yRatio: 0, widthRatio: 0.1, heightRatio: 0.1, rotation: 0, ...input }
}

function usage(layers: SealLayer[]) {
  return caseAssetUsage({ layers } as SealCaseRecord)
}

describe('Seal archived case asset usage', () => {
  it('counts ordinary placements and unique pages across separate consecutive groups', () => {
    expect(usage([])).toEqual([])
    const result = usage([
      layer({ id: 'normal' }),
      layer({ id: 'edge-1', placement: 'consecutive', groupId: 'first', pageIndex: 0 }),
      layer({ id: 'edge-2', placement: 'consecutive', groupId: 'first', pageIndex: 1 }),
      layer({ id: 'edge-duplicate', placement: 'consecutive', groupId: 'first', pageIndex: 1 }),
      layer({ id: 'edge-3', placement: 'consecutive', groupId: 'second', pageIndex: 2 }),
      layer({ id: 'unsigned', assetVersionId: undefined }),
    ])
    expect(result).toEqual([{ id: 'stamp:version:合同章', label: '合同章', summary: '印章：合同章，普通章 1处，骑缝章 2组（共3页）' }])
  })

  it('keeps signature counts separate from stamps and groups legacy consecutive placements', () => {
    const result = usage([
      layer({ id: 'signature-1', type: 'signature', assetId: 'sign', assetVersionId: 'sign-version', assetName: '签字' }),
      layer({ id: 'signature-2', type: 'signature', assetId: 'sign', assetVersionId: 'sign-version', assetName: '签字' }),
      layer({ id: 'legacy-1', assetVersionId: 'legacy', assetName: '', placement: 'consecutive', pageIndex: 0 }),
      layer({ id: 'legacy-2', assetVersionId: 'legacy', assetName: '', placement: 'consecutive', pageIndex: 1 }),
    ])
    expect(result.map((item) => item.summary)).toEqual(['签名：签字，2处', '印章：未命名资产，骑缝章 1组（2页）'])
  })
})


describe('Seal app presentation and placement', () => {
  it('uses the case title fallback and retains the raw reason', () => {
    const record = { title: '  ', sealReason: ' 原样事由 ' } as SealCaseRecord
    expect(caseDisplayTitle(null)).toBe('未填写用印标题')
    expect(caseDisplayTitle(record)).toBe('未填写用印标题')
    expect(caseDisplayTitle({ ...record, title: '\r\n 合同 \r\n' })).toBe('合同')
    expect(caseDisplayReason(record)).toBe(' 原样事由 ')
  })

  it('matches normalized case inputs including the existing form-text fallback', () => {
    const record = { title: '  合同  ', sealReason: ' 盖章 ', oaExternalRef: '' } as SealCaseRecord
    expect(caseInfoMatchesRecord(record, { title: '合同', sealReason: '盖章' })).toBe(true)
    expect(caseInfoMatchesRecord(record, { title: '合同', sealReason: '合同\n盖章' })).toBe(true)
    expect(caseInfoMatchesRecord(record, { title: '合同', sealReason: '盖章', oaExternalRef: 'OA-1' })).toBe(false)
  })

  it('selects the first enabled asset of the requested kind without reordering', () => {
    const assets = [
      { id: 'disabled', kind: 'stamp', enabled: false },
      { id: 'first', kind: 'stamp', enabled: true },
      { id: 'second', kind: 'stamp', enabled: true },
    ] as SealAssetVersion[]
    expect(selectPreferredAsset(assets, 'stamp')).toBe(assets[1])
    expect(selectPreferredAsset(assets, 'signature')).toBeNull()
    expect(selectPreferredAsset([], 'stamp')).toBeNull()
    expect(assets.map(asset => asset.id)).toEqual(['disabled', 'first', 'second'])
  })

  it('labels unfiled, found and missing folders without mutating them', () => {
    const folders = [{ id: 'folder', name: '合同章' }] as SealAssetFolder[]
    expect(assetFolderLabel({ folderId: '' }, folders)).toBe('未分类')
    expect(assetFolderLabel({ folderId: 'folder' }, folders)).toBe('合同章')
    expect(assetFolderLabel({ folderId: 'missing' }, folders)).toBe('未知文件夹')
    expect(folders).toHaveLength(1)
  })

  it('preserves invalid-date fallback and formats valid stored timestamps', () => {
    expect(formatSealDateTime(null)).toBe('—')
    expect(formatSealDateTime('invalid')).toBe('—')
    expect(formatSealDateTime('2026-10-22T00:00:00.000Z')).toBe('2026-10-22 08:00')
  })

  it('uses the selected page or A4 fallback and expands clipped consecutive layer width', () => {
    const base = layer({ pageIndex: 1, widthRatio: 0.2 })
    const pageSizes = [{ widthMm: 100, heightMm: 200 }, { widthMm: 300, heightMm: 400 }]
    expect(selectedPageSize(pageSizes, base)).toBe(pageSizes[1])
    expect(selectedPageSize(pageSizes, null)).toBe(pageSizes[0])
    expect(selectedPageSize([], base)).toEqual({ widthMm: 210, heightMm: 297 })
    expect(layerDisplayWidthMillimeters(base, pageSizes[1])).toBe(60)
    expect(layerDisplayWidthMillimeters({ ...base, placement: 'consecutive', clip: { widthRatio: 0.5 } } as SealLayer, pageSizes[1])).toBe(120)
  })

  it('keeps the existing centered placement clamp limits', () => {
    expect(clampLayerPosition(0.5, 0.2)).toBe(0.4)
    expect(clampLayerPosition(-1, 0.2)).toBe(0)
    expect(clampLayerPosition(1, 0.2)).toBe(0.78)
  })
})
