import { HttpError } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../../shared/types.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'

export const RESTORE_MAINTENANCE_LOCK_KEY = 821074002

export type RestoreBarrierLease = {
  provesNoLiveRestore: boolean
  release: () => Promise<void>
}

export type RestoreMaintenanceBarrier = {
  tryEnterWriter: () => Promise<RestoreBarrierLease | null>
  enterMaintenance: () => Promise<RestoreBarrierLease>
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return isTransactionCapablePool(pool)
}

function postgresBoolean(value: unknown): boolean | null {
  if (value === true || value === 'true' || value === 't') return true
  if (value === false || value === 'false' || value === 'f') return false
  return null
}

function poisonClient(client: TransactionClient, error: unknown, fallbackMessage: string) {
  const failure = error instanceof Error ? error : new Error(fallbackMessage)
  const release = client.release as (error?: Error) => void
  try {
    release(failure)
    return failure
  } catch (releaseError) {
    return new AggregateError(
      [failure, releaseError],
      `${fallbackMessage}; PostgreSQL client poisoning also failed`,
    )
  }
}

function releaseHealthyClient(client: TransactionClient, fallbackMessage: string) {
  try {
    client.release()
  } catch (releaseError) {
    throw poisonClient(client, releaseError, fallbackMessage)
  }
}

function createInProcessBarrier(): RestoreMaintenanceBarrier {
  let maintenance = false
  let activeWriters = 0
  const drainedWaiters = new Set<() => void>()

  function releaseWriter() {
    activeWriters -= 1
    if (activeWriters === 0) {
      for (const resolve of drainedWaiters) resolve()
      drainedWaiters.clear()
    }
  }

  return {
    async tryEnterWriter() {
      if (maintenance) return null
      activeWriters += 1
      let released = false
      const lease: RestoreBarrierLease = {
        provesNoLiveRestore: false,
        async release() {
          if (released) return
          released = true
          releaseWriter()
        },
      }
      return lease
    },

    async enterMaintenance() {
      if (maintenance) {
        throw new HttpError(503, '系统正在恢复备份，请稍后再试')
      }
      maintenance = true
      if (activeWriters > 0) {
        await new Promise<void>((resolve) => drainedWaiters.add(resolve))
      }
      let released = false
      return {
        provesNoLiveRestore: false,
        async release() {
          if (released) return
          released = true
          maintenance = false
        },
      }
    },
  }
}

async function releasePostgresLock(input: {
  client: TransactionClient
  sql: string
  fallbackMessage: string
}) {
  try {
    const result = await input.client.query<{ released: unknown }>(input.sql)
    if (postgresBoolean(result.rows[0]?.released) !== true) {
      throw new Error(input.fallbackMessage)
    }
    input.client.release()
  } catch (error) {
    throw poisonClient(input.client, error, input.fallbackMessage)
  }
}

export function createRestoreMaintenanceBarrier(pool: Queryable): RestoreMaintenanceBarrier {
  const fallback = createInProcessBarrier()
  if (!canConnect(pool)) return fallback

  let advisoryLocksUnsupported = false
  let activeWriterLeases = 0
  let maintenancePendingOrActive = false
  let postgresLeaseEstablished = false
  let sharedWriterClient: TransactionClient | null = null
  let writerQueue = Promise.resolve()

  function serializeWriterState<T>(work: () => Promise<T>): Promise<T> {
    const result = writerQueue.then(work, work)
    writerQueue = result.then(() => undefined, () => undefined)
    return result
  }

  function createSharedWriterLease(): RestoreBarrierLease {
    let released = false
    return {
      provesNoLiveRestore: true,
      release: () => serializeWriterState(async () => {
        if (released) return
        released = true
        activeWriterLeases -= 1
        if (activeWriterLeases > 0) return
        const client = sharedWriterClient
        sharedWriterClient = null
        if (!client) {
          throw new Error('Restore writer advisory lock client is missing')
        }
        await releasePostgresLock({
          client,
          sql: `select pg_advisory_unlock_shared(${RESTORE_MAINTENANCE_LOCK_KEY}) as released`,
          fallbackMessage: 'Restore writer advisory lock was not released',
        })
      }),
    }
  }

  return {
    async tryEnterWriter() {
      if (maintenancePendingOrActive) return null
      if (advisoryLocksUnsupported) return fallback.tryEnterWriter()
      return serializeWriterState(async () => {
        if (maintenancePendingOrActive) return null
        if (advisoryLocksUnsupported) return fallback.tryEnterWriter()

        if (!sharedWriterClient) {
          const client = await pool.connect()
          let acquiredResult
          try {
            acquiredResult = await client.query<{ acquired: unknown }>(
              `select pg_try_advisory_lock_shared(${RESTORE_MAINTENANCE_LOCK_KEY}) as acquired`,
            )
          } catch (error) {
            if (isExplicitUnsupportedAdvisoryLockError(error) && !postgresLeaseEstablished) {
              advisoryLocksUnsupported = true
              releaseHealthyClient(client, 'Unsupported restore writer advisory-lock client release failed')
              return fallback.tryEnterWriter()
            }
            throw poisonClient(client, error, 'Restore writer advisory lock acquisition failed')
          }

          const acquired = postgresBoolean(acquiredResult.rows[0]?.acquired)
          if (acquired === false) {
            releaseHealthyClient(client, 'Unacquired restore writer advisory-lock client release failed')
            return null
          }
          if (acquired !== true) {
            throw poisonClient(
              client,
              new Error('Restore writer advisory lock acquisition result is indeterminate'),
              'Restore writer advisory lock acquisition result is indeterminate',
            )
          }
          postgresLeaseEstablished = true
          sharedWriterClient = client
        }

        activeWriterLeases += 1
        return createSharedWriterLease()
      })
    },

    async enterMaintenance() {
      if (advisoryLocksUnsupported) return fallback.enterMaintenance()
      if (maintenancePendingOrActive) {
        throw new HttpError(503, '系统正在恢复备份，请稍后再试')
      }
      maintenancePendingOrActive = true
      try {
        // A first writer may already be negotiating PostgreSQL advisory-lock
        // support while its query is still in flight. Wait for that serialized
        // state transition before maintenance decides whether fallback mode is
        // allowed, otherwise maintenance could enter the in-process barrier
        // just before the writer establishes a PostgreSQL shared lease.
        await writerQueue
        if (advisoryLocksUnsupported) {
          maintenancePendingOrActive = false
          return fallback.enterMaintenance()
        }

        const client = await pool.connect()
        let acquiredResult
        try {
          acquiredResult = await client.query<{ acquired: unknown }>(
            `select pg_advisory_lock(${RESTORE_MAINTENANCE_LOCK_KEY}), true as acquired`,
          )
        } catch (error) {
          if (isExplicitUnsupportedAdvisoryLockError(error) && !postgresLeaseEstablished) {
            advisoryLocksUnsupported = true
            releaseHealthyClient(client, 'Unsupported restore maintenance advisory-lock client release failed')
            maintenancePendingOrActive = false
            return fallback.enterMaintenance()
          }
          throw poisonClient(client, error, 'Restore maintenance advisory lock acquisition failed')
        }

        if (postgresBoolean(acquiredResult.rows[0]?.acquired) !== true) {
          throw poisonClient(
            client,
            new Error('Restore maintenance advisory lock acquisition result is indeterminate'),
            'Restore maintenance advisory lock acquisition result is indeterminate',
          )
        }
        postgresLeaseEstablished = true

        let releasePromise: Promise<void> | null = null
        return {
          provesNoLiveRestore: true,
          release() {
            releasePromise ??= releasePostgresLock({
              client,
              sql: `select pg_advisory_unlock(${RESTORE_MAINTENANCE_LOCK_KEY}) as released`,
              fallbackMessage: 'Restore maintenance advisory lock was not released',
            }).finally(() => {
              maintenancePendingOrActive = false
            })
            return releasePromise
          },
        }
      } catch (error) {
        maintenancePendingOrActive = false
        throw error
      }
    },
  }
}
