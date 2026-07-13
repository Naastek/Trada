// @vitest-environment node
import type { QueryResult, QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import type { Queryable } from './types'
import { isTransactionCapablePool, isTransactionClient } from './transactions'

function queryable(): Queryable {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>() => ({
      rows: [],
      rowCount: 0,
      command: '',
      oid: 0,
      fields: [],
    }) as QueryResult<T>,
  }
}

describe('transaction identity guards', () => {
  it('recognizes a pool only when connect exists without release', () => {
    const pool = { ...queryable(), connect: vi.fn() }

    expect(isTransactionCapablePool(pool)).toBe(true)
    expect(isTransactionClient(pool)).toBe(false)
  })

  it('recognizes a real pg-style PoolClient even when it also exposes connect', () => {
    const client = { ...queryable(), connect: vi.fn(), release: vi.fn() }

    expect(isTransactionCapablePool(client)).toBe(false)
    expect(isTransactionClient(client)).toBe(true)
  })

  it('does not misclassify a query-only adapter as either pool or client', () => {
    const adapter = queryable()

    expect(isTransactionCapablePool(adapter)).toBe(false)
    expect(isTransactionClient(adapter)).toBe(false)
  })
})
