import type { QueryResult, QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import type { TransactionCapable, TransactionClient } from '../../shared/types.js'
import { runStagedBackupTransaction } from './transactionProtocol.js'

function queryResult<T extends QueryResultRow>(): QueryResult<T> {
  return {
    rows: [],
    rowCount: 0,
    command: '',
    oid: 0,
    fields: [],
  } as QueryResult<T>
}

function transactionFixture(options: {
  beginError?: Error
  commitError?: Error
  rollbackError?: Error
  releaseErrors?: Array<Error | undefined>
} = {}) {
  const events: string[] = []
  const releaseArguments: unknown[] = []
  const releaseErrors = [...(options.releaseErrors ?? [])]
  const client: TransactionClient = {
    async query<T extends QueryResultRow = QueryResultRow>(text: string) {
      const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
      events.push(normalized)
      if (normalized.startsWith('begin') && options.beginError) throw options.beginError
      if (normalized === 'rollback' && options.rollbackError) throw options.rollbackError
      if (normalized === 'commit' && options.commitError) throw options.commitError
      return queryResult<T>()
    },
    release(error?: unknown) {
      releaseArguments.push(error)
      const releaseError = releaseErrors.shift()
      if (releaseError) throw releaseError
    },
  }
  const pool: TransactionCapable = {
    query: async () => {
      throw new Error('transaction work must use the connected client')
    },
    async connect() {
      events.push('connect')
      return client
    },
  }
  return { client, events, pool, releaseArguments }
}

function commitOutcomeUnknown(cause: unknown) {
  const error = new Error('commit outcome unknown')
  Object.defineProperty(error, 'cause', { configurable: true, value: cause })
  return error
}

describe('backup staged transaction protocol', () => {
  it('does not rollback a failed begin and poisons the client with the primary error', async () => {
    const beginError = new Error('begin failed')
    const fixture = transactionFixture({ beginError })
    const work = vi.fn(async () => 'done')

    await expect(runStagedBackupTransaction(fixture.pool, work, {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
    })).rejects.toBe(beginError)

    expect(fixture.events).toEqual(['connect', 'begin'])
    expect(fixture.releaseArguments).toEqual([beginError])
    expect(work).not.toHaveBeenCalled()
  })

  it('aggregates work and rollback failures and poisons the client', async () => {
    const workError = new Error('work failed')
    const rollbackError = new Error('rollback failed')
    const fixture = transactionFixture({ rollbackError })

    const caught = await runStagedBackupTransaction(fixture.pool, async () => {
      throw workError
    }, {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as AggregateError).errors).toEqual([workError, rollbackError])
    expect(fixture.events).toEqual(['connect', 'begin', 'rollback'])
    expect(fixture.releaseArguments).toEqual([caught])
  })

  it('preserves work, healthy-release, and poison-release failures after rollback', async () => {
    const workError = new Error('work failed')
    const releaseError = new Error('healthy release failed')
    const poisonError = new Error('poison release failed')
    const fixture = transactionFixture({ releaseErrors: [releaseError, poisonError] })

    const caught = await runStagedBackupTransaction(fixture.pool, async () => {
      throw workError
    }, {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as AggregateError).errors[0]).toBe(workError)
    expect((caught as AggregateError).errors[1]).toBeInstanceOf(AggregateError)
    expect(((caught as AggregateError).errors[1] as AggregateError).errors).toEqual([
      releaseError,
      poisonError,
    ])
    expect(fixture.events).toEqual(['connect', 'begin', 'rollback'])
    expect(fixture.releaseArguments).toEqual([undefined, releaseError])
  })

  it('never rolls back a failed commit and wraps poison failure in the outcome-unknown cause', async () => {
    const commitError = new Error('commit response lost')
    const poisonError = new Error('poison release failed')
    const fixture = transactionFixture({ commitError, releaseErrors: [poisonError] })

    const caught = await runStagedBackupTransaction(fixture.pool, async () => 'committed?', {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
    }).catch((error: unknown) => error)

    expect(caught).toMatchObject({ message: 'commit outcome unknown' })
    expect(fixture.events).toEqual(['connect', 'begin', 'commit'])
    expect(fixture.releaseArguments).toEqual([commitError])
    expect((caught as Error & { cause?: unknown }).cause).toBeInstanceOf(AggregateError)
    expect(((caught as Error & { cause?: AggregateError }).cause)?.errors).toEqual([
      commitError,
      poisonError,
    ])
  })

  it('returns the committed result after release failure and reports sanitized evidence', async () => {
    const releaseError = Object.assign(new Error('secret /private/committed-client'), { code: 'EIO' })
    const poisonError = new Error('second release failed')
    const fixture = transactionFixture({ releaseErrors: [releaseError, poisonError] })
    const onCommittedReleaseFailure = vi.fn(async () => undefined)

    await expect(runStagedBackupTransaction(fixture.pool, async () => 'committed', {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
      onCommittedReleaseFailure,
    })).resolves.toBe('committed')

    expect(fixture.events).toEqual(['connect', 'begin', 'commit'])
    expect(fixture.releaseArguments).toHaveLength(2)
    expect(fixture.releaseArguments[0]).toBeUndefined()
    expect(fixture.releaseArguments[1]).toBe(releaseError)
    expect(onCommittedReleaseFailure).toHaveBeenCalledWith(
      'committed',
      expect.any(AggregateError),
    )
  })

  it('surfaces a stable non-retryable committed result when release-failure evidence cannot persist', async () => {
    const releaseError = new Error('committed client release failed')
    const evidenceError = new Error('P1 evidence failed')
    const fixture = transactionFixture({ releaseErrors: [releaseError] })

    const caught = await runStagedBackupTransaction(fixture.pool, async () => 'committed', {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
      onCommittedReleaseFailure: async () => { throw evidenceError },
    }).catch((error: unknown) => error)

    expect(caught).toMatchObject({
      status: 500,
      message: '事务已提交，但异常证据记录状态不确定，请勿重复操作，请刷新页面确认',
      details: {
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })
    expect((caught as Error & { cause?: unknown }).cause).toBeInstanceOf(AggregateError)
    expect(((caught as Error & { cause?: AggregateError }).cause)?.errors).toEqual([
      releaseError,
      evidenceError,
    ])
  })

  it('never silently succeeds after a committed client release failure without an evidence callback', async () => {
    const releaseError = new Error('committed client release failed')
    const fixture = transactionFixture({ releaseErrors: [releaseError] })

    await expect(runStagedBackupTransaction(fixture.pool, async () => 'committed', {
      context: 'test transaction',
      commitOutcomeError: commitOutcomeUnknown,
    })).rejects.toMatchObject({
      status: 500,
      details: {
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })
  })
})
