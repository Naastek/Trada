import { afterEach, describe, expect, it } from 'vitest'
import {
  ALL_CUSTOMERS_VALUE,
  demandOrderStateUpdates,
  readDemandOrderCustomerId,
  readDemandOrderFocus,
  replaceDemandOrderSearchParams,
} from './demandOrderQuery'

describe('demandOrderQuery', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('reads customer and focus from the current URL', () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=demands&customerId=CUST-002&focus=orders')

    expect(readDemandOrderCustomerId()).toBe('CUST-002')
    expect(readDemandOrderFocus()).toBe('orders')
  })

  it('ignores blank or unknown workspace query values', () => {
    expect(readDemandOrderCustomerId('?customerId=')).toBeNull()
    expect(readDemandOrderFocus('?focus=shipments')).toBeNull()
  })

  it('writes customer and focus without dropping unrelated search params', () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=demands&keep=1')
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: 'CUST-001', focus: 'plans' }))

    expect(window.location.search).toContain('view=demands')
    expect(window.location.search).toContain('keep=1')
    expect(window.location.search).toContain('customerId=CUST-001')
    expect(window.location.search).toContain('focus=plans')

    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: null, focus: null }))
    expect(window.location.search).not.toContain('customerId=')
    expect(window.location.search).not.toContain('focus=')
    expect(window.location.search).toContain('view=demands')
  })

  it('preserves the explicit all-customer sentinel in the URL', () => {
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: ALL_CUSTOMERS_VALUE }))
    expect(readDemandOrderCustomerId()).toBe(ALL_CUSTOMERS_VALUE)
  })
})
