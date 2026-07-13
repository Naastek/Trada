// @vitest-environment node
import type { Request } from 'express'
import type { QueryResult, QueryResultRow } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../../shared/errors'
import type { Queryable, TransactionCapable, TransactionClient } from '../../shared/types'

const { runCalculationMock } = vi.hoisted(() => ({
  runCalculationMock: vi.fn(),
}))

vi.mock('./calculationService.js', () => ({
  runCalculation: runCalculationMock,
}))

import { withAutomaticCalculation } from './autoCalculation'

function queryResult<T extends QueryResultRow>(): QueryResult<T> {
  return {
    rows: [],
    rowCount: 0,
    command: '',
    oid: 0,
    fields: [],
  } as QueryResult<T>
}

function requestWithPool(pool: Queryable): Request {
  return {
    pool,
    currentUser: { id: 'USER-AUTO-TXN' },
  } as Request
}

function transactionPool(options: {
  beginError?: Error
  rollbackError?: Error
  commitError?: Error
} = {}) {
  const events: string[] = []
  const releaseArguments: unknown[] = []
  const client: TransactionClient = {
    async query<T extends QueryResultRow = QueryResultRow>(text: string) {
      const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
      events.push(normalized)
      if (normalized === 'begin' && options.beginError) throw options.beginError
      if (normalized === 'rollback' && options.rollbackError) throw options.rollbackError
      if (normalized === 'commit' && options.commitError) throw options.commitError
      return queryResult<T>()
    },
    release(error?: unknown) {
      releaseArguments.push(error)
    },
  }
  const pool: TransactionCapable = {
    query: async () => {
      throw new Error('query must use the transaction client')
    },
    async connect() {
      events.push('connect')
      return client
    },
  }
  return { client, events, pool, releaseArguments }
}

describe('automatic calculation transaction protocol', () => {
  beforeEach(() => {
    runCalculationMock.mockReset()
    runCalculationMock.mockResolvedValue({ calculationRunId: 'RUN-AUTO-TXN' })
  })

  it('fails closed before executing the mutation when the pool cannot connect', async () => {
    const mutation = vi.fn(async () => ({ row: { id: 'ROW-1' } }))
    const pool: Queryable = { query: async () => queryResult() }

    await expect(withAutomaticCalculation(requestWithPool(pool), mutation))
      .rejects.toThrow('transaction-capable')
    expect(mutation).not.toHaveBeenCalled()
    expect(runCalculationMock).not.toHaveBeenCalled()
  })

  it('does not issue rollback when begin fails and poisons the client', async () => {
    const beginError = new Error('begin failed')
    const fixture = transactionPool({ beginError })
    const mutation = vi.fn(async () => ({ row: { id: 'ROW-1' } }))

    await expect(withAutomaticCalculation(requestWithPool(fixture.pool), mutation)).rejects.toBe(beginError)
    expect(fixture.events).toEqual(['connect', 'begin'])
    expect(fixture.releaseArguments).toEqual([beginError])
    expect(mutation).not.toHaveBeenCalled()
  })

  it('rolls back work failures and releases a healthy client after rollback succeeds', async () => {
    const workError = new Error('mutation failed')
    const fixture = transactionPool()

    await expect(withAutomaticCalculation(requestWithPool(fixture.pool), async () => {
      throw workError
    })).rejects.toBe(workError)
    expect(fixture.events).toEqual(['connect', 'begin', 'rollback'])
    expect(fixture.releaseArguments).toEqual([undefined])
  })

  it('preserves both the work and rollback errors and poisons the client', async () => {
    const workError = new Error('mutation failed')
    const rollbackError = new Error('rollback failed')
    const fixture = transactionPool({ rollbackError })

    const caught = await withAutomaticCalculation(requestWithPool(fixture.pool), async () => {
      throw workError
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as AggregateError).errors).toEqual([workError, rollbackError])
    expect(fixture.events).toEqual(['connect', 'begin', 'rollback'])
    expect(fixture.releaseArguments).toHaveLength(1)
    expect(fixture.releaseArguments[0]).toBeInstanceOf(AggregateError)
  })

  it('treats commit failure as outcome unknown, never rolls back, and poisons the client', async () => {
    const commitError = new Error('connection lost during commit')
    const fixture = transactionPool({ commitError })

    const caught = await withAutomaticCalculation(
      requestWithPool(fixture.pool),
      async () => ({ row: { id: 'ROW-1' } }),
    ).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(HttpError)
    expect(caught).toMatchObject({
      status: 500,
      message: '提交结果状态不确定，请勿重复提交，请刷新页面确认',
      details: { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
      cause: commitError,
    })
    expect(fixture.events).toEqual(['connect', 'begin', 'commit'])
    expect(fixture.releaseArguments).toEqual([commitError])
  })

  it('runs the response builder after calculation but before commit on the same client', async () => {
    const fixture = transactionPool()
    const responseBuilder = vi.fn(async (client: Queryable, payload: {
      row: { id: string }
      calculation: { calculationRunId: string }
    }) => ({ ...payload, finalized: client === fixture.client }))

    const result = await withAutomaticCalculation(
      requestWithPool(fixture.pool),
      async (client) => ({ row: { id: client === fixture.client ? 'ROW-CLIENT' : 'ROW-POOL' } }),
      responseBuilder,
    )

    expect(result).toEqual({
      row: { id: 'ROW-CLIENT' },
      calculation: { calculationRunId: 'RUN-AUTO-TXN' },
      finalized: true,
    })
    expect(runCalculationMock).toHaveBeenCalledWith(fixture.client, {
      actorId: 'USER-AUTO-TXN',
      trigger: 'automatic',
    })
    expect(responseBuilder).toHaveBeenCalledOnce()
    expect(fixture.events).toEqual(['connect', 'begin', 'commit'])
    expect(fixture.releaseArguments).toEqual([undefined])
  })
})
