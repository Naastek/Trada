import { describe, expect, it } from 'vitest'
import { findContractRecordByRef, resolvePrintableContractRef } from './contractRef.js'
import type { ContractRecord } from './documentTypes.js'

const sampleContracts: ContractRecord[] = [
  {
    id: 'c-1',
    customerId: 'cust-1',
    contractNumber: 'XS-2026-01',
    contractType: 'downstream',
    addedDate: '2026-12-01',
    description: '采购合同 XS-2026-01',
    folioCode: 'FC-000015',
  },
]

describe('formdesk-domain contractRef', () => {
  it('excludes calendar dates when extracting printable contract numbers', () => {
    expect(resolvePrintableContractRef('采购合同 2026-12-02 HT-001', 'FC-000018')).toBe('HT-001')
    expect(resolvePrintableContractRef('采购合同 2026/12/02 XS-2026-01', 'FC-000019')).toBe('XS-2026-01')
    expect(resolvePrintableContractRef('采购合同 2026-12-02', 'FC-000020')).toBe('采购合同 2026-12-02')
    expect(resolvePrintableContractRef('星双耀年度框架协议', 'FC-000021')).toBe('星双耀年度框架协议')
  })

  it('matches full hyphenated contract numbers and rejects partial year/month fragments', () => {
    expect(findContractRecordByRef(sampleContracts, 'XS-2026-01')?.id).toBe('c-1')
    expect(findContractRecordByRef(sampleContracts, 'FC-000015')?.id).toBe('c-1')
    expect(findContractRecordByRef(sampleContracts, '2026')).toBeNull()
    expect(findContractRecordByRef(sampleContracts, '2026-01')).toBeNull()
  })
})
