import { readAllowedSearchParam, replaceSearchParams, type SearchParamUpdates } from '@trada/shared/navigationState'

export const demandOrderFocusValues = ['plans', 'orders'] as const
export type DemandOrderFocus = (typeof demandOrderFocusValues)[number]
export const ALL_CUSTOMERS_VALUE = '__all_customers__'
export const DEFAULT_CUSTOMERS_VALUE = '__default_customers__'

function searchParams(search?: string) {
  return new URLSearchParams(search ?? (typeof window === 'undefined' ? '' : window.location.search))
}

export function readDemandOrderCustomerId(search?: string): string | null {
  const value = searchParams(search).get('customerId')
  return value && value.trim() ? value : null
}

export function readDemandOrderFocus(search?: string): DemandOrderFocus | null {
  return readAllowedSearchParam('focus', demandOrderFocusValues, search)
}

export function demandOrderStateUpdates(input: {
  customerId?: string | null
  focus?: DemandOrderFocus | null
}): SearchParamUpdates {
  const updates: SearchParamUpdates = {}
  if ('customerId' in input) updates.customerId = input.customerId || null
  if ('focus' in input) updates.focus = input.focus || null
  return updates
}

export function replaceDemandOrderSearchParams(updates: SearchParamUpdates) {
  replaceSearchParams(updates)
}
