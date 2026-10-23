import { describe, expect, it } from 'vitest'
import type { DraftFormValues } from '../../../shared/types'
import { retainFolioSnapshots, selectedFolioSourceKeys, type CapturedFolioSnapshot } from './draftFolioSnapshots'

function draft(overrides: Partial<Pick<DraftFormValues, 'customerId' | 'serviceCompanyId' | 'pickupServiceCompanyId' | 'deliveryServiceCompanyId' | 'productId' | 'lineItems'>> = {}): DraftFormValues {
  return {
    customerId: '',
    serviceCompanyId: '',
    productId: '',
    lineItems: [],
    ...overrides,
  } as DraftFormValues
}

function snapshot(sourceTable: string, sourceRecordId: string, marker: string): CapturedFolioSnapshot {
  return { sourceTable, sourceRecordId, fieldRefs: {}, fields: { marker } }
}

describe('draft Folio snapshot selection', () => {
  it('returns no keys or snapshots for empty selections', () => {
    const empty = draft({ lineItems: [{ productId: '' }] as DraftFormValues['lineItems'] })
    expect([...selectedFolioSourceKeys(empty)]).toEqual([])
    expect(retainFolioSnapshots([snapshot('customers', 'C1', 'old')], empty)).toEqual([])
  })

  it('deduplicates repeated service and main or line product IDs while retaining first key order', () => {
    const values = draft({
      customerId: 'same',
      serviceCompanyId: 'same',
      pickupServiceCompanyId: 'same',
      deliveryServiceCompanyId: 'S2',
      productId: 'P1',
      lineItems: [{ productId: 'P1' }, { productId: 'P2' }, { productId: 'P2' }] as DraftFormValues['lineItems'],
    })
    expect([...selectedFolioSourceKeys(values)]).toEqual([
      'customers:same', 'service_companies:same', 'service_companies:S2', 'products:P1', 'products:P2',
    ])
  })

  it('keeps same IDs from distinct source tables and preserves selected snapshot duplicates and source order', () => {
    const values = draft({ customerId: 'same', serviceCompanyId: 'same', productId: 'P1', lineItems: [{ productId: 'P2' }] as DraftFormValues['lineItems'] })
    const snapshots = [
      snapshot('products', 'P2', 'first'),
      snapshot('customers', 'same', 'customer'),
      snapshot('products', 'P2', 'duplicate'),
      snapshot('service_companies', 'same', 'service'),
      snapshot('products', 'unselected', 'removed'),
      snapshot('products', 'P1', 'main'),
    ]
    expect(retainFolioSnapshots(snapshots, values).map(item => item.fields.marker)).toEqual([
      'first', 'customer', 'duplicate', 'service', 'main',
    ])
    expect(retainFolioSnapshots(snapshots, draft({ customerId: 'other', productId: 'P1' })).map(item => item.fields.marker)).toEqual(['main'])
  })
})
