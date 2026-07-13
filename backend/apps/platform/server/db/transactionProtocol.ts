export class PlatformCommitOutcomeUnknownError extends Error {
  readonly code = 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN'
  readonly retryable = false
  declare readonly poisonCloseError?: unknown

  constructor(cause: unknown) {
    super('PassAuth transaction commit outcome is unknown', { cause })
    this.name = 'PlatformCommitOutcomeUnknownError'
  }

  attachPoisonCloseError(error: unknown) {
    Object.defineProperty(this, 'poisonCloseError', {
      value: error,
      configurable: false,
      enumerable: false,
      writable: false,
    })
  }
}

interface PlatformTransactionOperations<T> {
  begin: () => void
  work: () => T
  commit: () => void
  rollback: () => void
  poison: (error: unknown) => void
}

function poisonSafely(poison: (error: unknown) => void, error: unknown) {
  try {
    poison(error)
  } catch {
    // A poisoned repository must never mask the transaction outcome reported to the caller.
  }
}

export function runPlatformTransactionProtocol<T>(operations: PlatformTransactionOperations<T>): T {
  operations.begin()

  let result: T
  try {
    result = operations.work()
  } catch (workError) {
    try {
      operations.rollback()
    } catch (rollbackError) {
      const aggregate = new AggregateError(
        [workError, rollbackError],
        'Platform transaction work and rollback both failed',
      )
      poisonSafely(operations.poison, aggregate)
      throw aggregate
    }
    throw workError
  }

  try {
    operations.commit()
  } catch (commitError) {
    const outcomeUnknown = new PlatformCommitOutcomeUnknownError(commitError)
    poisonSafely(operations.poison, outcomeUnknown)
    throw outcomeUnknown
  }

  return result
}
