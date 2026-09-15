import { describe, expect, it } from 'vitest'
import { matchesSearchQuery, matchesStatusScope, nextFolioSort } from './folioTableControls'

describe('folioTableControls', () => {
  it('matches search text across provided fields', () => {
    expect(matchesSearchQuery('星双耀', '星双耀集团', 'XS')).toBe(true)
    expect(matchesSearchQuery('missing', '星双耀集团')).toBe(false)
  })

  it('filters active and inactive rows', () => {
    expect(matchesStatusScope({ status: 'active' }, 'active')).toBe(true)
    expect(matchesStatusScope({ status: 'inactive' }, 'active')).toBe(false)
  })

  it('toggles sort direction for the same field', () => {
    expect(nextFolioSort({ field: 'name', direction: 'asc' }, 'name')).toEqual({ field: 'name', direction: 'desc' })
    expect(nextFolioSort(null, 'name')).toEqual({ field: 'name', direction: 'asc' })
  })
})
