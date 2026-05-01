import { describe, expect, it } from 'vitest'
import { pruneSelection, toggleAllSelection, toggleSelection } from './demandBulkSelection'

describe('demand bulk selection helpers', () => {
  it('toggles one demand id without duplicating selections', () => {
    expect(toggleSelection(['DEM-1'], 'DEM-1')).toEqual([])
    expect(toggleSelection(['DEM-1'], 'DEM-2')).toEqual(['DEM-1', 'DEM-2'])
    expect(toggleSelection(['DEM-1', 'DEM-2'], 'DEM-2')).toEqual(['DEM-1'])
  })

  it('selects and clears all visible demand ids', () => {
    const visibleIds = ['DEM-1', 'DEM-2']

    expect(toggleAllSelection([], visibleIds)).toEqual(['DEM-1', 'DEM-2'])
    expect(toggleAllSelection(['DEM-1', 'DEM-2'], visibleIds)).toEqual([])
    expect(toggleAllSelection(['DEM-1', 'DEM-3'], visibleIds)).toEqual(['DEM-3', 'DEM-1', 'DEM-2'])
  })

  it('removes selected ids that are no longer present after data reload', () => {
    expect(pruneSelection(['DEM-1', 'DEM-2', 'DEM-3'], ['DEM-2', 'DEM-4'])).toEqual(['DEM-2'])
  })
})
