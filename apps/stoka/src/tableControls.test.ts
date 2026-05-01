import { describe, expect, it } from 'vitest'
import { nextTableSort } from './tableControls'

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
})
