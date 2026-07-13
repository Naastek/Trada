import { isTransactionCapablePool } from '../../shared/transactions.js'
import { HttpError } from '../../shared/errors.js'
import type { Queryable, TransactionClient } from '../../shared/types.js'

type StagedTransactionOptions<T> = {
  beginSql?: string
  commitOutcomeError: (cause: unknown) => unknown
  context: string
  onCommittedReleaseFailure?: (result: T, error: unknown) => Promise<void>
}

export class CommittedReleaseEvidenceUncertainError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '事务已提交，但异常证据记录状态不确定，请勿重复操作，请刷新页面确认',
      {
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

function releaseClient(client: TransactionClient, error?: unknown): unknown | null {
  try {
    const release = client.release as (releaseError?: Error) => void
    release(error instanceof Error
      ? error
      : error === undefined
        ? undefined
        : new Error('Transaction client state is uncertain'))
    return null
  } catch (releaseError) {
    return releaseError
  }
}

function poisonClient(client: TransactionClient, primary: unknown, context: string) {
  const releaseError = releaseClient(client, primary)
  if (releaseError === null) return primary
  return new AggregateError(
    [primary, releaseError],
    `${context} failed and the database client could not be poisoned`,
  )
}

function sanitizedErrorMetadata(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined,
  }
}

async function reportCommittedReleaseFailure<T>(
  result: T,
  failure: unknown,
  options: StagedTransactionOptions<T>,
) {
  if (!options.onCommittedReleaseFailure) {
    console.error(
      `${options.context} committed but its database client release failed`,
      sanitizedErrorMetadata(failure),
    )
    throw new CommittedReleaseEvidenceUncertainError(failure)
  }
  try {
    await options.onCommittedReleaseFailure(result, failure)
  } catch (evidenceError) {
    console.error(
      `${options.context} committed but release-failure evidence could not be persisted`,
      sanitizedErrorMetadata(evidenceError),
    )
    throw new CommittedReleaseEvidenceUncertainError(new AggregateError(
      [failure, evidenceError],
      `${options.context} committed but release-failure evidence is uncertain`,
    ))
  }
}

export async function runStagedBackupTransaction<T>(
  pool: Queryable,
  work: (client: Queryable) => Promise<T>,
  options: StagedTransactionOptions<T>,
): Promise<T> {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()

  try {
    await client.query(options.beginSql ?? 'begin')
  } catch (beginError) {
    throw poisonClient(client, beginError, `${options.context} begin`)
  }

  let result: T
  try {
    result = await work(client)
  } catch (workError) {
    try {
      await client.query('rollback')
    } catch (rollbackError) {
      const failure = new AggregateError(
        [workError, rollbackError],
        `${options.context} work and rollback both failed`,
      )
      throw poisonClient(client, failure, `${options.context} rollback`)
    }

    const releaseError = releaseClient(client)
    if (releaseError === null) throw workError
    const releaseFailure = poisonClient(client, releaseError, `${options.context} client release`)
    throw new AggregateError(
      [workError, releaseFailure],
      `${options.context} work failed and the rolled-back client could not be released`,
    )
  }

  try {
    await client.query('commit')
  } catch (commitError) {
    const cause = poisonClient(client, commitError, `${options.context} commit`)
    throw options.commitOutcomeError(cause)
  }

  const releaseError = releaseClient(client)
  if (releaseError !== null) {
    const failure = poisonClient(client, releaseError, `${options.context} committed client release`)
    await reportCommittedReleaseFailure(result, failure, options)
  }
  return result
}
