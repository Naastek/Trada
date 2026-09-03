import { describe, expect, it } from 'vitest'
import {
  matchDateFilter,
  matchNumberFilter,
  matchSelectedIds,
  matchTextQuery,
  parseDateFilter,
  parseIdList,
  parseNumberFilter,
  parseSortStack,
  serializeDateFilter,
  serializeIdList,
  serializeNumberFilter,
  serializeSortStack,
} from './tableColumnFilters'

describe('number column filters', () => {
  it('matches comparison, range, and empty values', () => {
    expect(matchNumberFilter('12.5', { op: 'eq', value: '12.5' })).toBe(true)
    expect(matchNumberFilter('12.5', { op: 'gte', value: '20' })).toBe(false)
    expect(matchNumberFilter('8', { op: 'lte', value: '8' })).toBe(true)
    expect(matchNumberFilter('15', { op: 'between', min: '10', max: '20' })).toBe(true)
    expect(matchNumberFilter('9', { op: 'between', min: '10' })).toBe(false)
    expect(matchNumberFilter('', { op: 'empty' })).toBe(true)
    expect(matchNumberFilter('0', { op: 'empty' })).toBe(false)
    expect(matchNumberFilter(null, { op: 'gte', value: '1' })).toBe(false)
  })

  it('round-trips number filters through the query encoding', () => {
    expect(parseNumberFilter(serializeNumberFilter({ op: 'gte', value: '10' }))).toEqual({ op: 'gte', value: '10' })
    expect(parseNumberFilter(serializeNumberFilter({ op: 'between', min: '1', max: '3' }))).toEqual({
      op: 'between',
      min: '1',
      max: '3',
    })
    expect(parseNumberFilter(serializeNumberFilter({ op: 'empty' }))).toEqual({ op: 'empty' })
    expect(serializeNumberFilter({ op: 'gte', value: '' })).toBeNull()
  })
})

describe('date column filters', () => {
  it('matches a date range or empty values', () => {
    expect(matchDateFilter('2026-09-06', { from: '2026-09-01', to: '2026-09-30' })).toBe(true)
    expect(matchDateFilter('2026-08-31', { from: '2026-09-01' })).toBe(false)
    expect(matchDateFilter('2026-09-06T08:00:00.000Z', { to: '2026-09-06' })).toBe(true)
    expect(matchDateFilter('', { empty: true })).toBe(true)
    expect(matchDateFilter('2026-09-06', { empty: true })).toBe(false)
  })

  it('round-trips date filters through the query encoding', () => {
    expect(parseDateFilter(serializeDateFilter({ from: '2026-09-01', to: '2026-09-30' }))).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    })
    expect(parseDateFilter(serializeDateFilter({ empty: true }))).toEqual({ empty: true })
    expect(serializeDateFilter({ from: '', to: '' })).toBeNull()
  })
})

describe('shared query helpers', () => {
  it('matches selected ids, text contains, and omitted filters', () => {
    expect(matchSelectedIds('WH-1', [])).toBe(true)
    expect(matchSelectedIds('WH-1', ['WH-2', 'WH-1'])).toBe(true)
    expect(matchSelectedIds('WH-1', ['WH-2'])).toBe(false)
    expect(matchTextQuery('土维', ['上海仓', '土维艺起酥油'])).toBe(true)
    expect(matchTextQuery('宁波', ['上海仓'])).toBe(false)
  })

  it('round-trips id lists and sort stacks', () => {
    expect(parseIdList(serializeIdList(['WH-1', 'WH-2']))).toEqual(['WH-1', 'WH-2'])
    expect(serializeIdList([])).toBeNull()
    expect(serializeSortStack(
      [{ field: 'warehouse', direction: 'asc' }],
      [{ field: 'warehouse', direction: 'asc' }],
    )).toBeNull()
    expect(parseSortStack(
      'onHand.desc,product.asc',
      ['warehouse', 'product', 'onHand'] as const,
      [{ field: 'warehouse', direction: 'asc' }],
    )).toEqual([
      { field: 'onHand', direction: 'desc' },
      { field: 'product', direction: 'asc' },
    ])
  })
})
