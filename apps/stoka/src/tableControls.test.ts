import { describe, expect, it } from 'vitest'
import {
  createTableSortChips,
  moveTableSort,
  nextTableSort,
  removeTableSort,
  tableSortLabelFromColumns,
} from './tableControls'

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

describe('table sort column labels', () => {
  const columns = [
    { key: 'warehouse', title: '仓库', sortField: 'warehouse' },
    { key: 'quantity', title: '数量吨', sortField: 'quantity' },
    { key: 'updated', title: '更新', sortField: 'updated' },
  ] as const

  it('builds sort labels from sortable table column titles', () => {
    expect(tableSortLabelFromColumns([
      { field: 'warehouse', direction: 'asc' },
      { field: 'quantity', direction: 'desc' },
    ], columns)).toBe('仓库升序 > 数量吨降序')
  })

  it('builds removable sort chips from sortable table column titles', () => {
    const removed: string[] = []

    expect(createTableSortChips([
      { field: 'warehouse', direction: 'asc' },
      { field: 'updated', direction: 'desc' },
    ], columns, (field) => removed.push(field))).toEqual([
      { key: 'warehouse', label: '仓库', direction: 'asc', onClear: expect.any(Function) },
      { key: 'updated', label: '更新', direction: 'desc', onClear: expect.any(Function) },
    ])

    createTableSortChips([
      { field: 'updated', direction: 'desc' },
    ], columns, (field) => removed.push(field))[0]?.onClear?.()

    expect(removed).toEqual(['updated'])
  })

  it('rejects duplicate sort fields across visible sortable columns', () => {
    expect(() =>
      tableSortLabelFromColumns([{ field: 'warehouse', direction: 'asc' }], [
        { key: 'sourceWarehouse', title: '来源仓', sortField: 'warehouse' },
        { key: 'targetWarehouse', title: '目标仓', sortField: 'warehouse' },
      ]),
    ).toThrow('每个可排序列必须使用独立 sortField: warehouse')
  })
})
