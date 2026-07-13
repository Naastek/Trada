import { describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { addBusinessDays } from './businessCalendarService.js'

describe('addBusinessDays', () => {
  it('returns immediately for zero days without querying overrides', async () => {
    const pool = { query: vi.fn() } as unknown as Queryable
    await expect(addBusinessDays(pool, '2026-07-10', 0)).resolves.toBe('2026-07-10')
    expect(pool.query).not.toHaveBeenCalled()
  })

  it('supports the 365-day boundary with at most one override query', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0, command: '', oid: 0, fields: [] }))
    const pool = { query } as unknown as Queryable
    await expect(addBusinessDays(pool, '2026-01-01', 365)).resolves.toMatch(/^2027-/)
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('fails within the bounded scan when a long holiday range exhausts all candidate dates', async () => {
    const rows = Array.from({ length: 1095 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 0, 2 + index)).toISOString().slice(0, 10)
      return { date, kind: 'holiday', name: '连续假期' }
    })
    const query = vi.fn(async () => ({ rows, rowCount: rows.length, command: '', oid: 0, fields: [] }))
    const pool = { query } as unknown as Queryable
    await expect(addBusinessDays(pool, '2026-01-01', 1)).rejects.toThrow('工作日日历覆盖过长')
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('loads calendar overrides in one bounded query instead of querying once per date', async () => {
    const query = vi.fn(async () => ({
      rows: [
        { date: '2026-07-13', kind: 'holiday', name: '测试假日' },
        { date: '2026-07-18', kind: 'makeup_workday', name: '测试调休' },
      ],
      rowCount: 2,
      command: '',
      oid: 0,
      fields: [],
    }))
    const pool = { query } as unknown as Queryable

    await expect(addBusinessDays(pool, '2026-07-10', 5)).resolves.toBe('2026-07-18')
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[1]?.[0]).toBe('2026-07-11')
    expect(query.mock.calls[0]?.[1]?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each([-1, 1.5, 366, Number.POSITIVE_INFINITY])('rejects out-of-range day count %j', async (days) => {
    const pool = { query: vi.fn() } as unknown as Queryable
    await expect(addBusinessDays(pool, '2026-07-10', days)).rejects.toThrow('工作日天数必须是 0-365 的整数')
    expect(pool.query).not.toHaveBeenCalled()
  })
})
