import { describe, expect, it } from 'vitest'
import { moveTableSort, nextTableSort, removeTableSort } from './tableControls'

describe('nextTableSort', () => {
  it('switches to the clicked header with the default direction', () => {
    expect(nextTableSort({ field: 'warehouse', direction: 'desc' }, 'product')).toEqual({
      field: 'product',
      direction: 'asc',
    })
  })

  it('toggles direction when clicking the active header again', () => {
    expect(nextTableSort({ field: 'product', direction: 'asc' }, 'product')).toEqual({
      field: 'product',
      direction: 'desc',
    })
  })

  it('adds a new field to the end of a multi-sort stack', () => {
    expect(nextTableSort([{ field: 'warehouse', direction: 'asc' }], 'product')).toEqual([
      { field: 'warehouse', direction: 'asc' },
      { field: 'product', direction: 'asc' },
    ])
  })

  it('toggles an existing multi-sort field without changing priority', () => {
    expect(nextTableSort([
      { field: 'warehouse', direction: 'asc' },
      { field: 'product', direction: 'asc' },
    ], 'warehouse')).toEqual([
      { field: 'warehouse', direction: 'desc' },
      { field: 'product', direction: 'asc' },
    ])
  })
})

describe('multi-sort stack helpers', () => {
  it('moves a sort option to a new priority', () => {
    expect(moveTableSort([
      { field: 'warehouse', direction: 'asc' },
      { field: 'product', direction: 'asc' },
      { field: 'updated', direction: 'desc' },
    ], 2, 0)).toEqual([
      { field: 'updated', direction: 'desc' },
      { field: 'warehouse', direction: 'asc' },
      { field: 'product', direction: 'asc' },
    ])
  })

  it('removes a sort option and keeps the remaining order', () => {
    expect(removeTableSort([
      { field: 'warehouse', direction: 'asc' },
      { field: 'product', direction: 'asc' },
      { field: 'updated', direction: 'desc' },
    ], 'product')).toEqual([
      { field: 'warehouse', direction: 'asc' },
      { field: 'updated', direction: 'desc' },
    ])
  })
})
