import type { ContractLink, LegalContract } from './domain.js'

export type ContractLegClosureStatus = 'missing' | 'recorded_not_currently_usable' | 'currently_usable'
export type ContractRelationshipClosureStatus = 'missing_direction' | 'unlinked' | 'linked_not_ready' | 'linked_currently_executable'
export type ContractClosureReasonCode =
  | 'purchase_contract_missing'
  | 'sale_contract_missing'
  | 'purchase_contract_not_currently_usable'
  | 'sale_contract_not_currently_usable'
  | 'contract_relationship_missing'
  | 'linked_contracts_not_currently_executable'

export type ContractClosureStatus = {
  directions: {
    purchase: ContractDirectionClosureStatus
    sale: ContractDirectionClosureStatus
  }
  relationship: ContractRelationshipClosureStatus
  confirmedLinkCount: number
  executableLinkCount: number
  reasonCodes: ContractClosureReasonCode[]
}

export type ContractDirectionClosureStatus = {
  status: ContractLegClosureStatus
  contractCount: number
  currentlyUsableCount: number
}

type ClosureContract = Pick<LegalContract, 'id' | 'dealId' | 'direction' | 'executionStatus'>
type ClosureLink = Pick<ContractLink, 'dealId' | 'purchaseContractId' | 'saleContractId'>

function deriveDirectionStatus(contracts: ClosureContract[]): ContractDirectionClosureStatus {
  const currentlyUsableCount = contracts.filter((contract) => contract.executionStatus === 'executable').length
  return {
    status: contracts.length === 0 ? 'missing' : currentlyUsableCount > 0 ? 'currently_usable' : 'recorded_not_currently_usable',
    contractCount: contracts.length,
    currentlyUsableCount,
  }
}

export function deriveContractClosureStatus(dealId: string, contracts: ClosureContract[], links: ClosureLink[]): ContractClosureStatus {
  const dealContracts = contracts.filter((contract) => contract.dealId === dealId)
  const purchaseContracts = dealContracts.filter((contract) => contract.direction === 'purchase')
  const saleContracts = dealContracts.filter((contract) => contract.direction === 'sale')
  const purchase = deriveDirectionStatus(purchaseContracts)
  const sale = deriveDirectionStatus(saleContracts)
  const contractById = new Map(dealContracts.map((contract) => [contract.id, contract]))
  const confirmedLinks = links.filter((link) => link.dealId === dealId)
  const executableLinkCount = confirmedLinks.filter((link) => {
    const purchaseContract = contractById.get(link.purchaseContractId)
    const saleContract = contractById.get(link.saleContractId)
    return purchaseContract?.direction === 'purchase'
      && purchaseContract.executionStatus === 'executable'
      && saleContract?.direction === 'sale'
      && saleContract.executionStatus === 'executable'
  }).length
  const relationship: ContractRelationshipClosureStatus = purchase.contractCount === 0 || sale.contractCount === 0
    ? 'missing_direction'
    : confirmedLinks.length === 0
      ? 'unlinked'
      : executableLinkCount > 0
        ? 'linked_currently_executable'
        : 'linked_not_ready'
  const reasonCodes: ContractClosureReasonCode[] = []
  if (purchase.status === 'missing') reasonCodes.push('purchase_contract_missing')
  else if (purchase.status === 'recorded_not_currently_usable') reasonCodes.push('purchase_contract_not_currently_usable')
  if (sale.status === 'missing') reasonCodes.push('sale_contract_missing')
  else if (sale.status === 'recorded_not_currently_usable') reasonCodes.push('sale_contract_not_currently_usable')
  if (relationship === 'unlinked') reasonCodes.push('contract_relationship_missing')
  else if (relationship === 'linked_not_ready') reasonCodes.push('linked_contracts_not_currently_executable')

  return {
    directions: { purchase, sale },
    relationship,
    confirmedLinkCount: confirmedLinks.length,
    executableLinkCount,
    reasonCodes,
  }
}

/** Group once for list responses; single-deal semantics and source order stay unchanged. */
export function deriveContractClosureStatuses(dealIds: readonly string[], contracts: ClosureContract[], links: ClosureLink[]): Map<string, ContractClosureStatus> {
  const contractsByDeal = new Map<string, ClosureContract[]>()
  const linksByDeal = new Map<string, ClosureLink[]>()
  for (const contract of contracts) {
    if (!contract.dealId) continue
    const group = contractsByDeal.get(contract.dealId) ?? []
    group.push(contract)
    contractsByDeal.set(contract.dealId, group)
  }
  for (const link of links) {
    const group = linksByDeal.get(link.dealId) ?? []
    group.push(link)
    linksByDeal.set(link.dealId, group)
  }
  return new Map(dealIds.map(id => [id, deriveContractClosureStatus(id, contractsByDeal.get(id) ?? [], linksByDeal.get(id) ?? [])]))
}
