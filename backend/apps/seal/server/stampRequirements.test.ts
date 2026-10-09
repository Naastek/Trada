import { describe, expect, it } from 'vitest'

import { stampRequirements } from './stampRequirements.js'

const proof = {
  version: 1, source: 'approval_definition', widgetId: 'stamps', controlType: 'checkboxV2',
  selectedElectronicOptions: [{ optionId: 'contract', assetId: 'asset-contract' }, { optionId: 'company', assetId: 'asset-company' }],
}

describe('approval stamp provenance', () => {
  it('derives requirements from a verified source selection without changing the saved snapshot', () => {
    const summary = { feishuStampApproval: proof }
    const before = JSON.stringify(summary)
    expect(stampRequirements(summary, ['asset-contract', 'asset-company'])).toEqual({
      requiredStampAssetIds: ['asset-contract', 'asset-company'], stampRequirementStatus: 'verified',
    })
    expect(JSON.stringify(summary)).toBe(before)
  })

  it.each([
    { ...proof, controlType: 'radioV2' },
    { ...proof, controlType: 'unknown' },
    { ...proof, selectedElectronicOptions: [{ optionId: 'contract', assetId: 'asset-contract' }, { optionId: 'company', assetId: 'asset-contract' }] },
    { ...proof, selectedElectronicOptions: [{ optionId: 'contract', assetId: 'asset-contract' }, { optionId: 'contract', assetId: 'asset-company' }] },
    { ...proof, selectedElectronicOptions: [{ optionId: 'contract', assetId: 'asset-contract' }] },
    { ...proof, selectedElectronicOptions: null },
  ])('fails closed for ambiguous, incomplete or conflicting provenance %#', (invalid) => {
    expect(stampRequirements({ feishuStampApproval: invalid }, ['asset-contract', 'asset-company'])).toEqual({
      requiredStampAssetIds: [], stampRequirementStatus: 'needs_review',
    })
  })
})
