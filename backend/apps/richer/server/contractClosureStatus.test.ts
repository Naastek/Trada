import { describe, expect, it } from 'vitest'

import type { ContractLink, LegalContract } from './domain.js'
import { deriveContractClosureStatus, deriveContractClosureStatuses } from './contractClosureStatus.js'

const dealId = 'deal-1'

function contract(id: string, direction: LegalContract['direction'], executionStatus: LegalContract['executionStatus']) {
  return { id, dealId, direction, executionStatus }
}

function link(purchaseContractId: string, saleContractId: string) {
  return { dealId, purchaseContractId, saleContractId } satisfies Pick<ContractLink, 'dealId' | 'purchaseContractId' | 'saleContractId'>
}

describe('deriveContractClosureStatus', () => {
  it('reports a missing purchase leg without treating a usable sale contract as closure', () => {
    expect(deriveContractClosureStatus(dealId, [contract('sale-1', 'sale', 'executable')], [])).toEqual({
      directions: {
        purchase: { status: 'missing', contractCount: 0, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'missing_direction',
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_missing'],
    })
  })

  it('reports a missing sale leg without treating a usable purchase contract as closure', () => {
    expect(deriveContractClosureStatus(dealId, [contract('purchase-1', 'purchase', 'executable')], [])).toEqual({
      directions: {
        purchase: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
        sale: { status: 'missing', contractCount: 0, currentlyUsableCount: 0 },
      },
      relationship: 'missing_direction',
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['sale_contract_missing'],
    })
  })

  it('keeps recorded but currently unusable contracts distinct from a missing direction', () => {
    expect(deriveContractClosureStatus(dealId, [
      contract('purchase-draft', 'purchase', 'no_basis'),
      contract('purchase-history', 'purchase', 'stopped'),
      contract('sale-1', 'sale', 'executable'),
    ], [link('purchase-history', 'sale-1')])).toEqual({
      directions: {
        purchase: { status: 'recorded_not_currently_usable', contractCount: 2, currentlyUsableCount: 0 },
        sale: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready',
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['purchase_contract_not_currently_usable', 'linked_contracts_not_currently_executable'],
    })
  })

  it('keeps two currently usable legs unlinked until an explicit relationship exists', () => {
    expect(deriveContractClosureStatus(dealId, [
      contract('purchase-1', 'purchase', 'executable'),
      contract('sale-1', 'sale', 'executable'),
    ], [])).toMatchObject({
      directions: {
        purchase: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
        sale: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
      },
      relationship: 'unlinked',
      confirmedLinkCount: 0,
      executableLinkCount: 0,
      reasonCodes: ['contract_relationship_missing'],
    })
  })

  it('distinguishes confirmed relationships that do not connect the currently usable contracts', () => {
    expect(deriveContractClosureStatus(dealId, [
      contract('purchase-1', 'purchase', 'executable'),
      contract('purchase-history', 'purchase', 'stopped'),
      contract('sale-1', 'sale', 'executable'),
      contract('sale-history', 'sale', 'no_current_price'),
    ], [link('purchase-history', 'sale-history')])).toEqual({
      directions: {
        purchase: { status: 'currently_usable', contractCount: 2, currentlyUsableCount: 1 },
        sale: { status: 'currently_usable', contractCount: 2, currentlyUsableCount: 1 },
      },
      relationship: 'linked_not_ready',
      confirmedLinkCount: 1,
      executableLinkCount: 0,
      reasonCodes: ['linked_contracts_not_currently_executable'],
    })
  })

  it('reports an executable pair without claiming complete quantity or period coverage', () => {
    expect(deriveContractClosureStatus(dealId, [
      contract('purchase-1', 'purchase', 'executable'),
      contract('sale-1', 'sale', 'executable'),
      contract('sale-history', 'sale', 'stopped'),
    ], [
      link('purchase-1', 'sale-1'),
      link('purchase-1', 'sale-history'),
    ])).toEqual({
      directions: {
        purchase: { status: 'currently_usable', contractCount: 1, currentlyUsableCount: 1 },
        sale: { status: 'currently_usable', contractCount: 2, currentlyUsableCount: 1 },
      },
      relationship: 'linked_currently_executable',
      confirmedLinkCount: 2,
      executableLinkCount: 1,
      reasonCodes: [],
    })
  })
})


it('groups a list without allowing contracts from another deal to satisfy its links', () => {
  let reads = 0
  const contracts = Array.from({ length: 120 }, (_, index) => [
    { id: `p${index}`, get dealId() { reads++; return `d${index}` }, direction: 'purchase' as const, executionStatus: 'executable' as const },
    { id: `s${index}`, get dealId() { reads++; return `d${index}` }, direction: 'sale' as const, executionStatus: 'executable' as const },
  ]).flat()
  const links = Array.from({ length: 120 }, (_, index) => ({ get dealId() { reads++; return `d${index}` }, purchaseContractId: `p${index}`, saleContractId: index === 0 ? 's1' : `s${index}` }))
  const statuses = deriveContractClosureStatuses(['missing', ...Array.from({ length: 120 }, (_, i) => `d${i}`)], contracts, links)
  expect(statuses.get('missing')?.relationship).toBe('missing_direction')
  expect(statuses.get('d0')?.relationship).toBe('linked_not_ready')
  expect(statuses.get('d1')?.relationship).toBe('linked_currently_executable')
  expect(reads).toBeLessThan(10 * (contracts.length + links.length))
})
