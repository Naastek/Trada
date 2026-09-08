import type { Request } from 'express'
import { HttpError } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { runCalculation } from './calculationService.js'

type AutomaticCalculationResult<T extends Record<string, unknown>> = T & {
  calculation: { calculationRunId: string }
}

type AutomaticCalculationResponseBuilder<T extends Record<string, unknown>, R> = (
  client: Queryable,
  result: AutomaticCalculationResult<T>,
) => Promise<R>

export async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) {
    throw new Error('Automatic calculation requires a transaction-capable database pool')
  }
  const client = await pool.connect()

  try {
    await client.query('begin')
  } catch (beginError) {
    client.release(beginError instanceof Error ? beginError : new Error('Failed to begin transaction'))
    throw beginError
  }

  let result: T
  try {
    result = await work(client)
  } catch (workError) {
    try {
      await client.query('rollback')
    } catch (rollbackError) {
      const aggregate = new AggregateError(
        [workError, rollbackError],
        'Automatic calculation failed and the transaction could not be rolled back',
      )
      client.release(aggregate)
      throw aggregate
    }
    client.release()
    throw workError
  }

  try {
    await client.query('commit')
  } catch (commitError) {
    const releaseError = commitError instanceof Error
      ? commitError
      : new Error('Transaction commit outcome is unknown')
    client.release(releaseError)
    const outcomeUnknown = new HttpError(
      500,
      '提交结果状态不确定，请勿重复提交，请刷新页面确认',
      { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(outcomeUnknown, 'cause', {
      configurable: true,
      value: commitError,
    })
    throw outcomeUnknown
  }

  client.release()
  return result
}

export function withAutomaticCalculation<T extends Record<string, unknown>>(
  request: Request,
  mutation: (client: Queryable) => Promise<T>,
): Promise<AutomaticCalculationResult<T>>
export function withAutomaticCalculation<T extends Record<string, unknown>, R>(
  request: Request,
  mutation: (client: Queryable) => Promise<T>,
  responseBuilder: AutomaticCalculationResponseBuilder<T, R>,
): Promise<R>
export async function withAutomaticCalculation<T extends Record<string, unknown>, R>(
  request: Request,
  mutation: (client: Queryable) => Promise<T>,
  responseBuilder?: AutomaticCalculationResponseBuilder<T, R>,
): Promise<AutomaticCalculationResult<T> | R> {
  return withTransaction(request.pool, async (client) => {
    const payload = await mutation(client)
    const calculation = await runCalculation(client, {
      actorId: request.currentUser?.id ?? null,
      trigger: 'automatic',
    })
    const result = { ...payload, calculation: { calculationRunId: calculation.calculationRunId } }
    return responseBuilder ? responseBuilder(client, result) : result
  })
}
