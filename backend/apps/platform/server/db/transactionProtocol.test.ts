import { describe, expect, it, vi } from 'vitest'

import {
  PlatformCommitOutcomeUnknownError,
  runPlatformTransactionProtocol,
} from './transactionProtocol'

describe('platform SQLite transaction protocol', () => {
  it('does not rollback or poison when BEGIN IMMEDIATE fails', () => {
    const events: string[] = []
    const beginError = new Error('begin failed')

    expect(() => runPlatformTransactionProtocol({
      begin: () => {
        events.push('begin')
        throw beginError
      },
      work: () => {
        events.push('work')
      },
      commit: () => events.push('commit'),
      rollback: () => events.push('rollback'),
      poison: () => events.push('poison'),
    })).toThrow(beginError)
    expect(events).toEqual(['begin'])
  })

  it('rolls back a work failure and preserves the original error', () => {
    const events: string[] = []
    const workError = new Error('work failed')

    expect(() => runPlatformTransactionProtocol({
      begin: () => events.push('begin'),
      work: () => {
        events.push('work')
        throw workError
      },
      commit: () => events.push('commit'),
      rollback: () => events.push('rollback'),
      poison: () => events.push('poison'),
    })).toThrow(workError)
    expect(events).toEqual(['begin', 'work', 'rollback'])
  })

  it('aggregates work and rollback failures and poisons the repository', () => {
    const workError = new Error('work failed')
    const rollbackError = new Error('rollback failed')
    const poison = vi.fn()

    let thrown: unknown
    try {
      runPlatformTransactionProtocol({
        begin: () => undefined,
        work: () => {
          throw workError
        },
        commit: () => undefined,
        rollback: () => {
          throw rollbackError
        },
        poison,
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual([workError, rollbackError])
    expect(poison).toHaveBeenCalledOnce()
  })

  it('does not rollback after a commit error and returns a stable non-retryable outcome-unknown error', () => {
    const events: string[] = []
    const commitError = new Error('commit failed')

    let thrown: unknown
    try {
      runPlatformTransactionProtocol({
        begin: () => events.push('begin'),
        work: () => {
          events.push('work')
          return 'result'
        },
        commit: () => {
          events.push('commit')
          throw commitError
        },
        rollback: () => events.push('rollback'),
        poison: () => events.push('poison'),
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(PlatformCommitOutcomeUnknownError)
    expect(thrown).toMatchObject({ code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN', retryable: false })
    expect((thrown as Error & { cause?: unknown }).cause).toBe(commitError)
    expect(events).toEqual(['begin', 'work', 'commit', 'poison'])
  })

  it('returns work output only after commit succeeds', () => {
    const events: string[] = []
    const result = runPlatformTransactionProtocol({
      begin: () => events.push('begin'),
      work: () => {
        events.push('work')
        return 'result'
      },
      commit: () => events.push('commit'),
      rollback: () => events.push('rollback'),
      poison: () => events.push('poison'),
    })

    expect(result).toBe('result')
    expect(events).toEqual(['begin', 'work', 'commit'])
  })
})
