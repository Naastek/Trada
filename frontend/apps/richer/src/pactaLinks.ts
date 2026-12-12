import { TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'

const PACTA_BASE = TRADA_DEPLOY_BASE_PATHS.pacta.replace(/\/$/, '')

export function pactaContractUrl(folioContractId?: string | null): string {
  if (!folioContractId) return `${PACTA_BASE}/?view=contracts`
  return `${PACTA_BASE}/?view=contracts&editContractId=${encodeURIComponent(folioContractId)}`
}

export function pactaGroupUrl(dealId?: string | null): string {
  if (!dealId) return `${PACTA_BASE}/?view=groups`
  return `${PACTA_BASE}/?view=groups&dealId=${encodeURIComponent(dealId)}`
}

export function pactaFreightUrl(vehicleGroupId?: string | null): string {
  if (!vehicleGroupId) return `${PACTA_BASE}/?view=freight`
  return `${PACTA_BASE}/?view=freight&vehicleGroupId=${encodeURIComponent(vehicleGroupId)}`
}

export function pactaOtherCostsUrl(params?: { dealId?: string | null; contractId?: string | null }): string {
  const sp = new URLSearchParams({ view: 'other-costs' })
  if (params?.dealId) sp.set('dealId', params.dealId)
  if (params?.contractId) sp.set('contractId', params.contractId)
  return `${PACTA_BASE}/?${sp.toString()}`
}

export function pactaVariancesUrl(contractId?: string | null): string {
  const sp = new URLSearchParams({ view: 'variances' })
  if (contractId) sp.set('contractId', contractId)
  return `${PACTA_BASE}/?${sp.toString()}`
}

export function pactaCustomerBusinessUrl(params?: {
  customerKey?: string | null
  dealId?: string | null
  contractId?: string | null
  action?: 'view' | 'create_contract' | 'create_deal' | 'record_cost' | 'dispatch'
}): string {
  if (params?.action === 'record_cost') {
    const sp = new URLSearchParams({ view: 'other-costs', from: 'richer' })
    if (params.dealId) sp.set('dealId', params.dealId)
    if (params.contractId) sp.set('contractId', params.contractId)
    return `${PACTA_BASE}/?${sp.toString()}`
  }
  const sp = new URLSearchParams({ view: 'contracts', from: 'richer' })
  if (params?.customerKey) sp.set('customerKey', params.customerKey)
  if (params?.dealId) sp.set('dealId', params.dealId)
  if (params?.contractId) sp.set('contractId', params.contractId)
  return `${PACTA_BASE}/?${sp.toString()}`
}
