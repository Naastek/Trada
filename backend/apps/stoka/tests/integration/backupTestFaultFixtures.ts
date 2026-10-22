import { vi } from 'vitest'
import type { Queryable, TransactionCapable } from '../../server/shared/types'

export function createSharedAutomaticBackupLockInstances() {
  let held = false
  return {
    create() {
      return {
        async tryAcquire() {
          if (held) return null
          held = true
          let released = false
          return {
            async release() {
              if (released) return
              released = true
              held = false
            },
          }
        },
      }
    },
  }
}

export const missingAdvisoryRow = Symbol('missing-advisory-row')
type AdvisoryQueryOutcome = boolean | string | undefined | Error | typeof missingAdvisoryRow

export function createReusableAdvisoryLockPool(input: {
  firstTryOutcome: AdvisoryQueryOutcome
  firstUnlockOutcome?: AdvisoryQueryOutcome
}) {
  type FakeClient = {
    id: number
    destroyed: boolean
    releaseErrors: Array<Error | undefined>
    tryOutcomes: AdvisoryQueryOutcome[]
    unlockOutcomes: AdvisoryQueryOutcome[]
    query: (text: string) => Promise<unknown>
    release: (error?: Error) => void
  }

  const clients: FakeClient[] = []
  const connectClientIds: number[] = []
  let reusableClient: FakeClient | undefined

  const connect = vi.fn(async () => {
    let client = reusableClient
    reusableClient = undefined
    if (!client || client.destroyed) {
      const id = clients.length + 1
      const createdClient: FakeClient = {
        id,
        destroyed: false,
        releaseErrors: [],
        tryOutcomes: id === 1 ? [input.firstTryOutcome, true] : [true],
        unlockOutcomes: id === 1
          ? ['firstUnlockOutcome' in input ? input.firstUnlockOutcome : true, true]
          : [true],
        async query(text: string) {
          const outcomes = text.includes('pg_try_advisory_lock')
            ? createdClient.tryOutcomes
            : text.includes('pg_advisory_unlock')
              ? createdClient.unlockOutcomes
              : null
          if (!outcomes) throw new Error(`Unexpected advisory-lock query: ${text}`)
          const outcome = outcomes.shift()
          if (outcome instanceof Error) throw outcome
          if (outcome === missingAdvisoryRow) return { rows: [], rowCount: 0 }
          const field = text.includes('pg_try_advisory_lock') ? 'acquired' : 'released'
          return { rows: [{ [field]: outcome }], rowCount: 1 }
        },
        release(error?: Error) {
          createdClient.releaseErrors.push(error)
          if (error) {
            createdClient.destroyed = true
            return
          }
          reusableClient = createdClient
        },
      }
      client = createdClient
      clients.push(createdClient)
    }
    connectClientIds.push(client.id)
    return client
  })

  return {
    clients,
    connectClientIds,
    pool: {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect,
    } as unknown as TransactionCapable,
  }
}

export function observeRetentionTransaction(
  pool: Queryable,
  input: { events?: string[]; failAt?: 'audit' | 'commit' } = {},
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let auditFailureInjected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (
            input.failAt === 'audit' &&
            !auditFailureInjected &&
            normalized.startsWith('insert into operation_logs')
          ) {
            auditFailureInjected = true
            throw new Error('simulated retention audit failure')
          }
          if (normalized === 'commit') {
            input.events?.push('commit')
            if (input.failAt === 'commit') {
              await client.query(text, values)
              throw new Error('simulated retention commit failure')
            }
          }
          return client.query(text, values)
        },
        release: (error?: Error) => client.release(error),
      }
    },
  }
}

export function injectRetentionPostCommitFailure(
  pool: Queryable,
  stage: 'success-audit' | 'metadata-restore',
  failure: Error,
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let injected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      let targetTransaction = false
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (
            stage === 'success-audit' &&
            normalized.startsWith('insert into operation_logs') &&
            values?.includes('retention_cleanup')
          ) {
            targetTransaction = true
          }
          if (
            stage === 'metadata-restore' &&
            normalized.startsWith('insert into backup_files') &&
            normalized.includes('on conflict (id) do nothing')
          ) {
            targetTransaction = true
          }
          if (targetTransaction && normalized === 'commit' && !injected) {
            injected = true
            await client.query(text, values)
            throw failure
          }
          return client.query(text, values)
        },
        release(error?: unknown) {
          const release = client.release as (releaseError?: unknown) => void
          release(error)
        },
      }
    },
  }
}

export function injectOperationLogFailure(
  pool: Queryable,
  actionType: string,
  failure: Error,
  createSnapshot: () => { restore: () => void },
): TransactionCapable {
  const connectable = pool as TransactionCapable
  const shouldFail = (text: string, values?: unknown[]) => (
    text.replace(/\s+/g, ' ').trim().startsWith('insert into operation_logs') &&
    values?.includes(actionType)
  )
  return {
    query: (async (text: string, values?: unknown[]) => {
      if (shouldFail(text, values)) throw failure
      return pool.query(text, values)
    }) as Queryable['query'],
    connect: async () => {
      const client = await connectable.connect()
      let snapshot: ReturnType<typeof createSnapshot> | null = null
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (normalized.startsWith('begin')) snapshot = createSnapshot()
          if (shouldFail(text, values)) throw failure
          const result = await client.query(text, values)
          if (normalized === 'rollback') {
            snapshot?.restore()
            snapshot = null
          }
          if (normalized === 'commit') snapshot = null
          return result
        },
        release(error?: unknown) {
          const release = client.release as (releaseError?: unknown) => void
          release(error)
        },
      }
    },
  }
}

type RestoreFailureStage = 'restore' | 'calculation' | 'audit' | 'job'

export function injectRestoreTransactionFailure(
  pool: Queryable,
  stage: RestoreFailureStage,
  createSnapshot: () => { restore: () => void },
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let injected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      let transactionSnapshot: ReturnType<typeof createSnapshot> | null = null
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (normalized.startsWith('begin')) {
            transactionSnapshot = createSnapshot()
          }
          const shouldFail = !injected && (
            (stage === 'restore' && normalized === 'delete from products') ||
            (stage === 'calculation' && normalized.startsWith('insert into calculation_runs')) ||
            (stage === 'audit' && normalized.startsWith('insert into operation_logs') && values?.[2] === 'restore') ||
            (stage === 'job' && normalized.startsWith("update restore_jobs set status = 'completed'"))
          )
          if (shouldFail) {
            injected = true
            throw new Error(`simulated ${stage} failure at /private/restore-source.json`)
          }
          const result = await client.query(text, values)
          if (normalized === 'rollback') {
            transactionSnapshot?.restore()
            transactionSnapshot = null
          }
          if (normalized === 'commit') {
            transactionSnapshot = null
          }
          return result
        },
        release: () => client.release(),
      }
    },
  }
}

export function injectRestoreAndFailureEvidenceFailures(
  pool: Queryable,
  createSnapshot: () => { restore: () => void },
  restoreFailure: Error,
  evidenceFailure: Error,
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let restoreInjected = false
  let evidenceInjected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      let transactionSnapshot: ReturnType<typeof createSnapshot> | null = null
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (normalized.startsWith('begin')) transactionSnapshot = createSnapshot()
          if (!restoreInjected && normalized === 'delete from products') {
            restoreInjected = true
            throw restoreFailure
          }
          if (!evidenceInjected && normalized.startsWith("update restore_jobs set status = 'failed'")) {
            evidenceInjected = true
            throw evidenceFailure
          }
          const result = await client.query(text, values)
          if (normalized === 'rollback') {
            transactionSnapshot?.restore()
            transactionSnapshot = null
          }
          if (normalized === 'commit') transactionSnapshot = null
          return result
        },
        release: (error?: Error) => {
          const release = client.release as (releaseError?: Error) => void
          release(error)
        },
      }
    },
  }
}

export function injectCommittedRestoreRunLockFailure(
  pool: Queryable,
  stage: 'commit' | 'release',
  failure: Error,
  evidenceFailure?: Error,
) {
  const connectable = pool as TransactionCapable
  const restoreLockReleaseErrors: Array<Error | undefined> = []
  let injected = false
  let evidenceInjected = false
  return {
    pool: {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await connectable.connect()
        let restoreLockClient = false
        let restoreLockCommitted = false
        return {
          query: async (text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim()
            if (
              evidenceFailure &&
              !evidenceInjected &&
              normalized.startsWith('insert into alerts') &&
              values?.includes('备份恢复维护锁释放失败')
            ) {
              evidenceInjected = true
              throw evidenceFailure
            }
            if (normalized.startsWith('select pg_try_advisory_xact_lock')) {
              restoreLockClient = true
              return { rows: [{ acquired: true }], rowCount: 1 }
            }
            if (restoreLockClient && normalized === 'commit') {
              if (stage === 'commit' && !injected) {
                injected = true
                throw failure
              }
              const result = await client.query(text, values)
              restoreLockCommitted = true
              return result
            }
            return client.query(text, values)
          },
          release(error?: Error) {
            if (restoreLockClient) {
              restoreLockReleaseErrors.push(error)
              if (stage === 'release' && restoreLockCommitted && !injected && error === undefined) {
                injected = true
                throw failure
              }
            }
            const release = client.release as (releaseError?: Error) => void
            release(error)
          },
        }
      },
    } as TransactionCapable,
    restoreLockReleaseErrors,
  }
}

export function injectFailedRestoreRunLockTeardown(
  pool: Queryable,
  stage: 'rollback' | 'release',
  failure: Error,
) {
  const connectable = pool as TransactionCapable
  const releaseErrors: unknown[] = []
  let injected = false
  return {
    pool: {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await connectable.connect()
        let restoreRunLockClient = false
        return {
          query: async (text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim()
            if (normalized.startsWith('select pg_try_advisory_xact_lock')) {
              restoreRunLockClient = true
              return { rows: [{ acquired: true }], rowCount: 1 }
            }
            if (
              restoreRunLockClient &&
              stage === 'rollback' &&
              normalized === 'rollback' &&
              !injected
            ) {
              injected = true
              throw failure
            }
            return client.query(text, values)
          },
          release(error?: unknown) {
            if (restoreRunLockClient) {
              releaseErrors.push(error)
              if (stage === 'release' && error === undefined && !injected) {
                injected = true
                throw failure
              }
            }
            const release = client.release as (releaseError?: unknown) => void
            release(error)
          },
        }
      },
    } as TransactionCapable,
    releaseErrors,
  }
}

export function injectRestoreBusinessCommitFailure(
  pool: Queryable,
  createSnapshot: () => { restore: () => void },
  commitError: Error,
) {
  const connectable = pool as TransactionCapable
  const releaseErrors: unknown[] = []
  let injected = false
  return {
    pool: {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await connectable.connect()
        let transactionSnapshot: ReturnType<typeof createSnapshot> | null = null
        let restoreBusinessTransaction = false
        return {
          query: async (text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim()
            if (normalized === 'delete from products' && !restoreBusinessTransaction) {
              transactionSnapshot = createSnapshot()
              restoreBusinessTransaction = true
            }
            if (restoreBusinessTransaction && normalized === 'commit' && !injected) {
              injected = true
              await client.query(text, values)
              transactionSnapshot = null
              throw commitError
            }
            const result = await client.query(text, values)
            if (normalized === 'rollback') {
              transactionSnapshot?.restore()
              transactionSnapshot = null
            }
            if (normalized === 'commit') transactionSnapshot = null
            return result
          },
          release(error?: unknown) {
            if (restoreBusinessTransaction) releaseErrors.push(error)
            const release = client.release as (releaseError?: unknown) => void
            release(error)
          },
        }
      },
    } as TransactionCapable,
    releaseErrors,
  }
}

export function injectRestoreBusinessReleaseFailure(pool: Queryable, releaseFailure: Error) {
  const connectable = pool as TransactionCapable
  const releaseErrors: unknown[] = []
  let injected = false
  return {
    pool: {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await connectable.connect()
        let restoreBusinessTransaction = false
        let committed = false
        return {
          query: async (text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim()
            if (normalized === 'delete from products') restoreBusinessTransaction = true
            const result = await client.query(text, values)
            if (restoreBusinessTransaction && normalized === 'commit') committed = true
            return result
          },
          release(error?: unknown) {
            if (restoreBusinessTransaction) {
              releaseErrors.push(error)
              if (committed && !injected && error === undefined) {
                injected = true
                throw releaseFailure
              }
            }
            const release = client.release as (releaseError?: unknown) => void
            release(error)
          },
        }
      },
    } as TransactionCapable,
    releaseErrors,
  }
}

export function injectPreRestoreBackupReleaseEvidenceFailure(
  pool: Queryable,
  releaseFailure: Error,
  evidenceFailure: Error,
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let releaseInjected = false
  let evidenceInjected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      let preRestoreCompletion = false
      let committed = false
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (normalized.startsWith('update backup_files') && normalized.includes('set file_size_bytes')) {
            preRestoreCompletion = true
          }
          if (
            !evidenceInjected &&
            normalized.startsWith('insert into alerts') &&
            values?.includes('备份完成但数据库连接释放失败')
          ) {
            evidenceInjected = true
            throw evidenceFailure
          }
          const result = await client.query(text, values)
          if (preRestoreCompletion && normalized === 'commit') committed = true
          return result
        },
        release(error?: unknown) {
          if (preRestoreCompletion && committed && !releaseInjected && error === undefined) {
            releaseInjected = true
            throw releaseFailure
          }
          const release = client.release as (releaseError?: unknown) => void
          release(error)
        },
      }
    },
  }
}

export function injectRestoreRunLockBeginFailure(
  pool: Queryable,
  beginFailure: Error,
  poisonFailure?: Error,
) {
  const queries: string[] = []
  const releaseErrors: unknown[] = []
  const client = {
    async query(text: string) {
      const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
      queries.push(normalized)
      if (normalized === 'begin') throw beginFailure
      return { rows: [], rowCount: 0 }
    },
    release(error?: unknown) {
      releaseErrors.push(error)
      if (poisonFailure) throw poisonFailure
    },
  }
  return {
    pool: {
      query: pool.query.bind(pool),
      connect: async () => client,
    } as unknown as TransactionCapable,
    queries,
    releaseErrors,
  }
}

export function injectImportedBackupInsertFailure(pool: Queryable, failure: Error): TransactionCapable {
  const connectable = pool as TransactionCapable
  let injected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (
            !injected &&
            normalized.startsWith('insert into backup_files') &&
            normalized.includes("'imported'")
          ) {
            injected = true
            throw failure
          }
          return client.query(text, values)
        },
        release(error?: unknown) {
          const release = client.release as (releaseError?: unknown) => void
          release(error)
        },
      }
    },
  }
}

export function injectImportedBackupReleaseEvidenceFailure(
  pool: Queryable,
  releaseFailure: Error,
  evidenceFailure: Error,
): TransactionCapable {
  const connectable = pool as TransactionCapable
  let releaseInjected = false
  let evidenceInjected = false
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await connectable.connect()
      let importMetadata = false
      let committed = false
      return {
        query: async (text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          if (normalized.startsWith('insert into backup_files') && normalized.includes("'imported'")) {
            importMetadata = true
          }
          if (
            !evidenceInjected &&
            normalized.startsWith('insert into alerts') &&
            values?.includes('导入备份已完成但数据库连接释放失败')
          ) {
            evidenceInjected = true
            throw evidenceFailure
          }
          const result = await client.query(text, values)
          if (importMetadata && normalized === 'commit') committed = true
          return result
        },
        release(error?: unknown) {
          if (importMetadata && committed && !releaseInjected && error === undefined) {
            releaseInjected = true
            throw releaseFailure
          }
          const release = client.release as (releaseError?: unknown) => void
          release(error)
        },
      }
    },
  }
}

export function injectAlertEvidenceFailures(
  pool: Queryable,
  failuresByReason: Map<string, Error>,
) {
  const connectable = pool as TransactionCapable
  const attemptedReasons: string[] = []
  return {
    attemptedReasons,
    pool: {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await connectable.connect()
        return {
          query: async (text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim()
            if (normalized.startsWith('insert into alerts')) {
              const reason = values?.find((value) => typeof value === 'string' && failuresByReason.has(value))
              if (typeof reason === 'string') {
                attemptedReasons.push(reason)
                throw failuresByReason.get(reason)
              }
            }
            return client.query(text, values)
          },
          release(error?: unknown) {
            const release = client.release as (releaseError?: unknown) => void
            release(error)
          },
        }
      },
    } as TransactionCapable,
  }
}

export function nestedErrorMessages(error: unknown): string[] {
  if (error instanceof AggregateError) {
    return [error.message, ...error.errors.flatMap(nestedErrorMessages)]
  }
  return [error instanceof Error ? error.message : String(error)]
}
