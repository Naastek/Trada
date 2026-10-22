import { describe, expect, it } from 'vitest'

import { cleanStringList } from './acceptedProductSequence.js'

describe('accepted product sequence', () => {
  it('preserves first occurrence order while trimming and deduplicating substitute IDs', () => {
    const input = [' SKU-B ', 'SKU-A', 'SKU-B', '  ', null, 'SKU-C', ' SKU-A ']
    expect(cleanStringList(input)).toEqual(['SKU-B', 'SKU-A', 'SKU-C'])
    expect(input).toEqual([' SKU-B ', 'SKU-A', 'SKU-B', '  ', null, 'SKU-C', ' SKU-A '])
  })

  it('keeps existing nullish, mixed scalar and non-array semantics', () => {
    expect(cleanStringList(undefined)).toEqual([])
    expect(cleanStringList([])).toEqual([])
    expect(cleanStringList([' SKU-B\r\n', '\r\n', 'SKU-A', 'SKU-B'])).toEqual(['SKU-B', 'SKU-A'])
    expect(cleanStringList({ 0: 'SKU-A' })).toEqual([])
    expect(cleanStringList([null, undefined, 0, false, '0', 'false'])).toEqual(['0', 'false'])
  })
})
