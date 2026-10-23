import { describe, expect, it } from 'vitest'
import type { ContractRecord, SigningPresetRecord } from '../../../shared/types'
import { formatContractOptionLabel, formatUpstreamCompanyName, pickSigningPreset } from './draftChoicePresentation'

const contract: ContractRecord = { id: 'contract', customerId: 'customer', contractNumber: 'HT-001', contractType: 'upstream', addedDate: '2026-10-22', description: '年度供货' }
const preset = (id: string, kind: SigningPresetRecord['kind'], isDefault = false): SigningPresetRecord => ({ id, kind, name: id, imageData: '', isDefault })

describe('draft selection presentation', () => {
  it('shows a distinct upstream short name and keeps the official name when they match', () => {
    expect(formatUpstreamCompanyName(undefined)).toBe('')
    expect(formatUpstreamCompanyName({ id: 'a', name: '甲公司', shortName: '甲' })).toBe('甲')
    expect(formatUpstreamCompanyName({ id: 'a', name: '甲公司', shortName: '甲公司' })).toBe('甲公司')
  })

  it('retains contract description and formats the added date without inventing a description', () => {
    expect(formatContractOptionLabel(contract)).toBe('HT-001（年度供货） - 2026/10/22')
    expect(formatContractOptionLabel({ ...contract, description: ' ', addedDate: '' })).toBe('HT-001')
    expect(formatContractOptionLabel({ ...contract, description: '\r\n', addedDate: '' })).toBe('HT-001')
    expect(formatContractOptionLabel({ ...contract, description: ' 年度供货 ', addedDate: '' })).toBe('HT-001（ 年度供货 ）')
  })

  it('prefers a selected preset, then a default of the requested kind, then the first candidate', () => {
    const signature = preset('signature-first', 'signature')
    const signatureDefault = preset('signature-default', 'signature', true)
    const stamp = preset('stamp', 'stamp', true)
    expect(pickSigningPreset([signature, signatureDefault, stamp], 'signature', 'signature-first')).toBe(signature)
    expect(pickSigningPreset([signature, signatureDefault, stamp], 'signature', 'missing')).toBe(signatureDefault)
    expect(pickSigningPreset([signature, stamp], 'signature', 'missing')).toBe(signature)
    expect(pickSigningPreset([stamp], 'signature', 'stamp')).toBeNull()
    expect(pickSigningPreset([], 'signature', '')).toBeNull()
    expect(pickSigningPreset([signatureDefault, { ...signatureDefault }], 'signature', 'missing')).toBe(signatureDefault)
  })
})
