import { installCurrentFeishuTestSource, createCurrentFeishuPlanFixture } from '../fixtures/feishuSource'
// @vitest-environment node
import crypto from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp as createStokaApp } from '../../server/createApp'
import {
  cleanupExpiredAutomaticBackups,
  createPostgresAutomaticBackupLock,
  recoverStaleRunningBackups,
  runAutomaticBackupCycle,
  STALE_RUNNING_BACKUP_FAILURE_MESSAGE,
  backupTables,
} from '../../server/modules/backup/backupService'
import { addDays, today } from '../../server/shared/dates'
import type { Queryable, TransactionCapable } from '../../server/shared/types'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createSnapshotCapableTestPool, createTestPool } from '../fixtures/testDb'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createProduct, updateProduct } from '../../server/modules/masterData/masterDataService'

type CreateAppOptions = Parameters<typeof createStokaApp>[0]

let testBackupDirectory = ''

beforeEach(async () => {
  testBackupDirectory = await mkdtemp(path.join(os.tmpdir(), 'trada-stoka-backup-test-'))
})

async function cleanupBackupTestDirectory() {
  const directory = testBackupDirectory
  if (!directory) return
  try {
    await rm(directory, { force: true, recursive: true })
    testBackupDirectory = ''
  } catch (error) {
    throw new Error(`Failed to remove Stoka backup test directory: ${directory}`, { cause: error })
  }
}

afterEach(async () => {
  await cleanupBackupTestDirectory()
})

function createApp(options: CreateAppOptions = {}) {
  return createStokaApp({
    ...options,
    ...(options.backupDirectory ? {} : { backupDirectory: testBackupDirectory }),
  })
}

async function createBackupFixtureProduct(pool: Queryable, input: Record<string, unknown>) {
  return createProduct(pool, 'USER-ADMIN', input)
}

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const server = typeof app === 'function'
    ? await createListeningTestServer(app as ReturnType<typeof createApp>)
    : app
  const agent = request.agent(server)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

function createSharedAutomaticBackupLockInstances() {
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

const missingAdvisoryRow = Symbol('missing-advisory-row')
type AdvisoryQueryOutcome = boolean | string | undefined | Error | typeof missingAdvisoryRow

function createReusableAdvisoryLockPool(input: {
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

function observeRetentionTransaction(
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

function injectRetentionPostCommitFailure(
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

function injectOperationLogFailure(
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

function injectRestoreTransactionFailure(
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

function injectRestoreAndFailureEvidenceFailures(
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

function injectCommittedRestoreRunLockFailure(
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

function injectFailedRestoreRunLockTeardown(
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

function injectRestoreBusinessCommitFailure(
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

function injectRestoreBusinessReleaseFailure(pool: Queryable, releaseFailure: Error) {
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

function injectPreRestoreBackupReleaseEvidenceFailure(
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

function injectRestoreRunLockBeginFailure(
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

function injectImportedBackupInsertFailure(pool: Queryable, failure: Error): TransactionCapable {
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

function injectImportedBackupReleaseEvidenceFailure(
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

function injectAlertEvidenceFailures(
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

function nestedErrorMessages(error: unknown): string[] {
  if (error instanceof AggregateError) {
    return [error.message, ...error.errors.flatMap(nestedErrorMessages)]
  }
  return [error instanceof Error ? error.message : String(error)]
}

describe('backup api', () => {
  const businessBackupTables = [
    'product_units',
    'pending_product_specifications',
    'folio_source_bindings',
    'folio_source_availability',
    'folio_business_snapshots',
    'products',
    'customers',
    'product_customer_bindings',
    'product_customer_substitutions',
    'warehouses',
    'parameters',
    'customer_plan_split_templates',
    'customer_plan_split_template_lines',
    'customer_plans',
    'customer_plan_splits',
    'plan_analysis_month_baselines',
    'plan_amplification_publications',
    'actual_pickups',
    'feishu_inventory_settings',
    'feishu_bitable_settings',
    'feishu_bitable_sync_runs',
    'business_calendar_days',
    'inventories',
    'inventory_snapshots',
    'shipments',
    'shipment_schedule_snapshots',
    'shipment_schedule_lines',
    'shipment_import_mapping_revisions',
    'shipment_import_mappings',
    'calculation_runs',
    'coverage_period_cells',
    'allocations',
    'shortages',
    'alerts',
    'warehouse_replenishment_requirements',
  ].sort()

  it('keeps real backup artifacts in an isolated temporary directory and removes it during cleanup', async () => {
    const pool = await createTestPool(true)
    const agent = await loginAdmin(createApp({ pool, useMemorySession: true }))

    const backup = await agent.post('/api/backups').send({}).expect(201)

    expect(path.dirname(backup.body.row.filePath)).toBe(testBackupDirectory)
    expect(backup.body.row.filePath).not.toContain(`${path.sep}backend${path.sep}apps${path.sep}stoka${path.sep}backups`)

    const directory = testBackupDirectory
    await cleanupBackupTestDirectory()

    await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('registers exactly one daily automatic backup job at app startup', async () => {
    const pool = await createTestPool(true)
    const scheduler = {
      schedule: vi.fn(() => ({ stop: vi.fn() })),
    }

    createApp({
      pool,
      useMemorySession: true,
      backupScheduler: scheduler,
    } as Parameters<typeof createApp>[0])

    expect(scheduler.schedule).toHaveBeenCalledTimes(1)
    expect(scheduler.schedule).toHaveBeenCalledWith('0 2 * * *', expect.any(Function))
  })

  it('keeps expired automatic backups that are referenced by restore history', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-REFERENCED', 'referenced.json', '/virtual/referenced.json', 10, 'checksum', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )
    await pool.query(
      `insert into restore_jobs (id, backup_file_id, status, started_at, completed_at, message)
       values ('RESTORE-REFERENCED', 'BACKUP-REFERENCED', 'completed',
               '2026-05-02T02:00:00.000Z', '2026-05-02T02:01:00.000Z', '恢复完成')`,
    )
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
    }

    await expect(cleanupExpiredAutomaticBackups(pool, {
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).resolves.toEqual({ deletedCount: 0, failedCount: 0, skippedReferencedCount: 1 })

    expect(backupFileIo.unlink).not.toHaveBeenCalled()
    const retained = await pool.query("select id from backup_files where id = 'BACKUP-REFERENCED'")
    expect(retained.rows).toEqual([{ id: 'BACKUP-REFERENCED' }])
  })

  it('treats an already-missing expired backup file as idempotently deleted', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-MISSING', 'missing.json', '/virtual/missing.json', 10, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )
    const missing = Object.assign(new Error('file is already gone'), { code: 'ENOENT' })
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => { throw missing }),
    }

    await expect(cleanupExpiredAutomaticBackups(pool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).resolves.toEqual({ deletedCount: 1, failedCount: 0, skippedReferencedCount: 0 })

    const retained = await pool.query("select id from backup_files where id = 'BACKUP-MISSING'")
    expect(retained.rows).toEqual([])
    const logs = await pool.query(
      "select action_type, object_id from operation_logs where action_type = 'retention_cleanup'",
    )
    expect(logs.rows).toEqual([{ action_type: 'retention_cleanup', object_id: 'BACKUP-MISSING' }])
  })

  it('records sanitized P1 evidence when automatic retention cleanup fails', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-UNLINK-DENIED', 'denied.json', '/private/secret/denied.json', 10, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )
    const denied = Object.assign(new Error('permission denied: /private/secret/denied.json'), { code: 'EACCES' })
    const events: string[] = []
    const observedPool = observeRetentionTransaction(pool, { events })
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn()
        .mockImplementationOnce(async () => {
          events.push('unlink')
          throw denied
        })
        .mockImplementationOnce(async () => {
          events.push('unlink')
        }),
    }

    await expect(cleanupExpiredAutomaticBackups(observedPool, {
      directory: '/private/secret',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).resolves.toEqual({ deletedCount: 0, failedCount: 1, skippedReferencedCount: 0 })

    expect(events.slice(0, 2)).toEqual(['commit', 'unlink'])
    const retainedAfterFailure = await pool.query("select id from backup_files where id = 'BACKUP-UNLINK-DENIED'")
    expect(retainedAfterFailure.rows).toEqual([{ id: 'BACKUP-UNLINK-DENIED' }])

    const alerts = await pool.query(
      "select alert_type, risk_level, reason from alerts where alert_type = 'backup_failure' order by created_at",
    )
    expect(alerts.rows).toEqual([{
      alert_type: 'backup_failure',
      risk_level: 'P1',
      reason: '自动备份保留清理失败',
    }])
    const logs = await pool.query(
      `select action_type, object_id, new_value
       from operation_logs
       where action_type = 'automatic_backup_retention_failed'`,
    )
    expect(logs.rows).toHaveLength(1)
    expect(logs.rows[0]).toMatchObject({
      action_type: 'automatic_backup_retention_failed',
      object_id: 'BACKUP-UNLINK-DENIED',
      new_value: { backupType: 'automatic', phase: 'retention_cleanup', status: 'failed' },
    })
    expect(JSON.stringify(logs.rows[0])).not.toContain('/private/secret')

    await expect(cleanupExpiredAutomaticBackups(observedPool, {
      directory: '/private/secret',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).resolves.toEqual({ deletedCount: 1, failedCount: 0, skippedReferencedCount: 0 })
    const retainedAfterRetry = await pool.query("select id from backup_files where id = 'BACKUP-UNLINK-DENIED'")
    expect(retainedAfterRetry.rows).toEqual([])
  })

  it.each(['outside directory', 'basename mismatch', 'symlink', 'checksum mismatch'] as const)(
    'retains metadata and records failure evidence instead of deleting an untrusted %s artifact',
    async (scenario) => {
      const pool = await createTestPool(true)
      const root = await mkdtemp(path.join(os.tmpdir(), 'trada-retention-safety-'))
      try {
        const directory = path.join(root, 'backups')
        const outsidePath = path.join(root, 'outside.json')
        const ordinaryPath = path.join(directory, 'automatic.json')
        const body = '{"safe":true}'
        await mkdir(directory, { recursive: true })
        await writeFile(outsidePath, body)
        let fileName = 'automatic.json'
        let filePath = ordinaryPath
        let checksum = crypto.createHash('sha256').update(body).digest('hex')
        if (scenario === 'outside directory') {
          fileName = 'outside.json'
          filePath = outsidePath
        } else if (scenario === 'basename mismatch') {
          await writeFile(ordinaryPath, body)
          fileName = 'different.json'
        } else if (scenario === 'symlink') {
          await symlink(outsidePath, ordinaryPath)
        } else {
          await writeFile(ordinaryPath, body)
          checksum = crypto.createHash('sha256').update('{"safe":false}').digest('hex')
        }
        await pool.query(
          `insert into backup_files
            (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
           values
            ('BACKUP-UNTRUSTED', $1, $2, $3, $4, 'automatic',
             'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
          [fileName, filePath, Buffer.byteLength(body), checksum],
        )

        await expect(cleanupExpiredAutomaticBackups(pool, {
          directory,
          now: () => new Date('2026-07-10T02:00:00.000Z'),
          retentionDays: 30,
        })).resolves.toEqual({ deletedCount: 0, failedCount: 1, skippedReferencedCount: 0 })

        expect(await pool.query("select id from backup_files where id = 'BACKUP-UNTRUSTED'"))
          .toMatchObject({ rows: [{ id: 'BACKUP-UNTRUSTED' }] })
        await expect(access(outsidePath)).resolves.toBeUndefined()
        const evidence = await pool.query(
          "select risk_level from alerts where alert_type = 'backup_failure' and reason = '自动备份保留清理失败'",
        )
        expect(evidence.rows).toEqual([{ risk_level: 'P1' }])
      } finally {
        await rm(root, { force: true, recursive: true })
      }
    },
  )

  it('keeps deleted metadata deleted and records a durability warning after post-delete fsync failure', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-DURABILITY-WARNING', 'warning.json', '/virtual/warning.json', 10,
         'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
      deleteVerifiedFile: vi.fn(async () => 'deleted_with_durability_warning' as const),
    }

    await expect(cleanupExpiredAutomaticBackups(pool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).resolves.toEqual({ deletedCount: 1, failedCount: 0, skippedReferencedCount: 0 })

    expect(await pool.query("select id from backup_files where id = 'BACKUP-DURABILITY-WARNING'"))
      .toMatchObject({ rows: [] })
    expect(await pool.query(
      `select risk_level, reason
       from alerts
       where alert_type = 'backup_failure' and reason = '自动备份保留清理持久化确认失败'`,
    )).toMatchObject({
      rows: [{ risk_level: 'P1', reason: '自动备份保留清理持久化确认失败' }],
    })
    expect(await pool.query(
      `select action_type, object_id, new_value
       from operation_logs
       where action_type = 'automatic_backup_retention_durability_warning'`,
    )).toMatchObject({
      rows: [expect.objectContaining({
        object_id: 'BACKUP-DURABILITY-WARNING',
        new_value: expect.objectContaining({ status: 'warning' }),
      })],
    })
  })

  it('surfaces committed identity uncertainty and P1 evidence when the deleted artifact path is replaced', async () => {
    const pool = await createTestPool(true)
    const id = 'BACKUP-POST-DELETE-IDENTITY'
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values ($1, 'identity.json', '/virtual/identity.json', 10,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
        'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
      [id],
    )
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
      deleteVerifiedFile: vi.fn(async () => 'post_delete_identity_uncertain' as const),
    }

    await expect(cleanupExpiredAutomaticBackups(pool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).rejects.toMatchObject({
      status: 500,
      message: '自动备份原文件已删除，但原路径身份状态不确定，请勿重试',
      details: {
        code: 'STOKA_RETENTION_POST_DELETE_IDENTITY_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })

    expect(backupFileIo.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(backupFileIo.unlink).not.toHaveBeenCalled()
    expect(await pool.query('select id from backup_files where id = $1', [id]))
      .toMatchObject({ rows: [] })
    expect(await pool.query(
      `select action_type, new_value from operation_logs
       where object_id = $1
         and action_type in (
           'retention_cleanup',
           'automatic_backup_retention_failed',
           'automatic_backup_retention_post_delete_identity_uncertain'
         )
       order by action_type`,
      [id],
    )).toMatchObject({
      rows: [{
        action_type: 'automatic_backup_retention_post_delete_identity_uncertain',
        new_value: expect.objectContaining({
          fileDeleted: true,
          metadataDeleted: true,
          pathIdentityUncertain: true,
          status: 'unknown',
        }),
      }],
    })
    expect(await pool.query(
      `select reason from alerts
       where alert_type = 'backup_failure'
         and reason = '自动备份原文件已删除但原路径身份状态不确定'`,
    )).toMatchObject({
      rows: [{ reason: '自动备份原文件已删除但原路径身份状态不确定' }],
    })
  })

  it('preserves committed post-delete semantics when durability-warning evidence fails', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-DURABILITY-EVIDENCE-FAIL', 'warning-evidence.json', '/virtual/warning-evidence.json', 10,
         'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )
    const warningEvidenceError = new Error('simulated durability warning evidence failure')
    const connectable = pool as TransactionCapable
    const shouldFailWarningEvidence = (text: string, values?: unknown[]) => (
      text.includes('insert into alerts') &&
      values?.includes('自动备份保留清理持久化确认失败')
    )
    const evidenceFailingPool: TransactionCapable = {
      query: (async (text: string, values?: unknown[]) => {
        if (shouldFailWarningEvidence(text, values)) throw warningEvidenceError
        return pool.query(text, values)
      }) as Queryable['query'],
      connect: async () => {
        const client = await connectable.connect()
        return {
          query: async (text: string, values?: unknown[]) => {
            if (shouldFailWarningEvidence(text, values)) throw warningEvidenceError
            return client.query(text, values)
          },
          release(error?: unknown) {
            const release = client.release as (releaseError?: unknown) => void
            release(error)
          },
        }
      },
    }
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
      deleteVerifiedFile: vi.fn(async () => 'deleted_with_durability_warning' as const),
    }

    await expect(cleanupExpiredAutomaticBackups(evidenceFailingPool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).rejects.toMatchObject({
      status: 500,
      message: '自动备份文件和元数据已删除，但后续证据状态不确定，请勿重试',
      details: {
        code: 'STOKA_RETENTION_POST_DELETE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })

    expect(await pool.query("select id from backup_files where id = 'BACKUP-DURABILITY-EVIDENCE-FAIL'"))
      .toMatchObject({ rows: [] })
    expect(backupFileIo.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(backupFileIo.unlink).not.toHaveBeenCalled()
    expect(await pool.query(
      `select action_type, new_value from operation_logs
       where object_id = 'BACKUP-DURABILITY-EVIDENCE-FAIL'
         and action_type in (
           'automatic_backup_retention_failed',
           'automatic_backup_retention_post_delete_evidence_uncertain'
         )`,
    )).toMatchObject({
      rows: [{
        action_type: 'automatic_backup_retention_post_delete_evidence_uncertain',
        new_value: expect.objectContaining({
          evidencePhase: 'durability_warning',
          fileDeleted: true,
          metadataDeleted: true,
          status: 'unknown',
        }),
      }],
    })
  })

  it('does not report target restore committed when pre-restore backup release evidence is uncertain', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, box_conversion_rate, status)
       values ('SKU-PRE-RESTORE-EVIDENCE', 'SKU-PRE-RESTORE-EVIDENCE',
         '恢复前证据失败保留产品', '恢复前测试系列', 10, 'active')`,
    )
    const wrappedPool = injectPreRestoreBackupReleaseEvidenceFailure(
      pool,
      new Error('pre-restore backup client release failed'),
      new Error('pre-restore backup release P1 evidence failed'),
    )
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(response.body).toEqual({
        message: '恢复准备阶段异常证据状态不确定，业务数据尚未恢复，请联系管理员核对',
        code: 'STOKA_RESTORE_PREPARATION_EVIDENCE_UNCERTAIN',
        committed: false,
        retryable: false,
      })
      expect(await pool.query(
        "select id from products where id = 'SKU-PRE-RESTORE-EVIDENCE'",
      )).toMatchObject({ rows: [{ id: 'SKU-PRE-RESTORE-EVIDENCE' }] })
      expect(await pool.query(
        `select status from restore_jobs
         where backup_file_id = $1 order by created_at desc limit 1`,
        [backup.body.row.id],
      )).toMatchObject({ rows: [{ status: 'failed' }] })
      expect(await pool.query(
        `select action_type, new_value from operation_logs
         where action_type = 'restore_failed' and object_id = $1`,
        [backup.body.row.id],
      )).toMatchObject({
        rows: [expect.objectContaining({
          new_value: expect.objectContaining({ phase: 'pre_restore_backup', status: 'failed' }),
        })],
      })
    } finally {
      consoleError.mockRestore()
    }
  })

  it.each([
    [
      'failure',
      'automatic_backup_retention_failed',
      '自动备份保留清理失败',
    ],
    [
      'durability',
      'automatic_backup_retention_durability_warning',
      '自动备份保留清理持久化确认失败',
    ],
  ] as const)(
    'rolls back both retention %s alert and audit when the audit insert fails',
    async (scenario, actionType, reason) => {
      const testDatabase = await createSnapshotCapableTestPool(true)
      const pool = testDatabase.pool
      const id = `BACKUP-ATOMIC-${scenario.toUpperCase()}`
      await pool.query(
        `insert into backup_files
          (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
         values ($1, $2, $3, 10,
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
          'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
        [id, `${scenario}.json`, `/virtual/${scenario}.json`],
      )
      const auditFailure = new Error(`${scenario} retention audit insert failed`)
      const wrappedPool = injectOperationLogFailure(
        pool,
        actionType,
        auditFailure,
        testDatabase.snapshot,
      )
      const backupFileIo = {
        mkdir: vi.fn(async () => undefined),
        writeFile: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ size: 10 })),
        unlink: vi.fn(async () => {
          if (scenario === 'failure') throw new Error('retention file delete failed')
        }),
        ...(scenario === 'durability'
          ? { deleteVerifiedFile: vi.fn(async () => 'deleted_with_durability_warning' as const) }
          : {}),
      }

      await cleanupExpiredAutomaticBackups(wrappedPool, {
        directory: '/virtual',
        io: backupFileIo,
        now: () => new Date('2026-07-10T02:00:00.000Z'),
        retentionDays: 30,
      }).catch(() => undefined)

      expect(await pool.query(
        `select id from alerts where alert_type = 'backup_failure' and reason = $1`,
        [reason],
      )).toMatchObject({ rows: [] })
      expect(await pool.query(
        'select id from operation_logs where action_type = $1 and object_id = $2',
        [actionType, id],
      )).toMatchObject({ rows: [] })
    },
  )

  it('returns stable post-delete evidence uncertainty when the success audit insert fails', async () => {
      const pool = await createTestPool(true)
      const id = 'BACKUP-AUDIT-FAILURE'
      const filePath = '/virtual/audit-failure.json'
      await pool.query(
        `insert into backup_files
          (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
         values ($1, $2, $3, 10, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
          'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
        [id, 'audit-failure.json', filePath],
      )
      const backupFileIo = {
        mkdir: vi.fn(async () => undefined),
        writeFile: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ size: 10 })),
        unlink: vi.fn(async () => undefined),
      }

      await expect(cleanupExpiredAutomaticBackups(
        observeRetentionTransaction(pool, { failAt: 'audit' }),
        {
          directory: '/virtual',
          io: backupFileIo,
          now: () => new Date('2026-07-10T02:00:00.000Z'),
          retentionDays: 30,
        },
      )).rejects.toMatchObject({
        status: 500,
        details: {
          code: 'STOKA_RETENTION_POST_DELETE_EVIDENCE_UNCERTAIN',
          committed: true,
          retryable: false,
        },
      })

      expect(backupFileIo.unlink).toHaveBeenCalledTimes(1)
      expect(await pool.query('select id from backup_files where id = $1', [id]))
        .toMatchObject({ rows: [] })
      expect(await pool.query(
        "select id from operation_logs where action_type = 'retention_cleanup' and object_id = $1",
        [id],
      )).toMatchObject({ rows: [] })
      expect(await pool.query(
        `select action_type, new_value from operation_logs
         where object_id = $1
           and action_type in (
             'automatic_backup_retention_failed',
             'automatic_backup_retention_post_delete_evidence_uncertain'
           )`,
        [id],
      )).toMatchObject({
        rows: [{
          action_type: 'automatic_backup_retention_post_delete_evidence_uncertain',
          new_value: expect.objectContaining({ evidencePhase: 'success_audit' }),
        }],
      })
  })

  it('surfaces retention metadata commit uncertainty with queryable P1 evidence and keeps the file', async () => {
    const pool = await createTestPool(true)
    const id = 'BACKUP-COMMIT-FAILURE'
    const filePath = '/virtual/commit-failure.json'
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values ($1, 'commit-failure.json', $2, 10,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
        'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
      [id, filePath],
    )
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
    }

    await expect(cleanupExpiredAutomaticBackups(
      observeRetentionTransaction(pool, { failAt: 'commit' }),
      {
        directory: '/virtual',
        io: backupFileIo,
        now: () => new Date('2026-07-10T02:00:00.000Z'),
        retentionDays: 30,
      },
    )).rejects.toMatchObject({
      status: 500,
      message: '自动备份保留元数据提交结果状态不确定，请勿重试，请检查告警和备份文件',
      details: {
        code: 'STOKA_RETENTION_METADATA_COMMIT_OUTCOME_UNKNOWN',
        retryable: false,
      },
    })

    expect(backupFileIo.unlink).not.toHaveBeenCalled()
    expect(await pool.query('select id from backup_files where id = $1', [id]))
      .toMatchObject({ rows: [] })
    expect(await pool.query(
      `select risk_level, reason from alerts
       where alert_type = 'backup_failure' and reason = '自动备份保留元数据提交结果状态不确定'`,
    )).toMatchObject({
      rows: [{ risk_level: 'P1', reason: '自动备份保留元数据提交结果状态不确定' }],
    })
    expect(await pool.query(
      `select action_type, object_id, new_value from operation_logs
       where action_type = 'automatic_backup_retention_commit_outcome_unknown'`,
    )).toMatchObject({
      rows: [expect.objectContaining({
        object_id: id,
        new_value: expect.objectContaining({ fileRetained: true, status: 'unknown' }),
      })],
    })
    expect(await pool.query(
      "select id from operation_logs where action_type = 'retention_cleanup' and object_id = $1",
      [id],
    )).toMatchObject({ rows: [] })
  })

  it('surfaces a stable committed cleanup outcome when the post-delete success audit commit is unknown', async () => {
    const pool = await createTestPool(true)
    const id = 'BACKUP-SUCCESS-AUDIT-COMMIT-UNKNOWN'
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values ($1, 'success-audit.json', '/virtual/success-audit.json', 10,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
        'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
      [id],
    )
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => undefined),
    }

    await expect(cleanupExpiredAutomaticBackups(
      injectRetentionPostCommitFailure(
        pool,
        'success-audit',
        new Error('retention success audit commit response lost'),
      ),
      {
        directory: '/virtual',
        io: backupFileIo,
        now: () => new Date('2026-07-10T02:00:00.000Z'),
        retentionDays: 30,
      },
    )).rejects.toMatchObject({
      status: 500,
      details: {
        code: 'STOKA_RETENTION_POST_DELETE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })

    expect(backupFileIo.unlink).toHaveBeenCalledTimes(1)
    expect(await pool.query('select id from backup_files where id = $1', [id]))
      .toMatchObject({ rows: [] })
    expect(await pool.query(
      `select risk_level from alerts
       where alert_type = 'backup_failure'
         and reason = '自动备份文件和元数据已删除但后续证据状态不确定'`,
    )).toMatchObject({ rows: [{ risk_level: 'P1' }] })
    expect(await pool.query(
      `select id from alerts
       where alert_type = 'backup_failure' and reason = '自动备份保留清理失败'`,
    )).toMatchObject({ rows: [] })
  })

  it('uses stable commit-unknown semantics when metadata restoration after delete failure is uncertain', async () => {
    const pool = await createTestPool(true)
    const id = 'BACKUP-METADATA-RESTORE-COMMIT-UNKNOWN'
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values ($1, 'restore-metadata.json', '/virtual/restore-metadata.json', 10,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
        'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
      [id],
    )
    const deleteFailure = new Error('retention file delete failed')
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 10 })),
      unlink: vi.fn(async () => { throw deleteFailure }),
    }

    await expect(cleanupExpiredAutomaticBackups(
      injectRetentionPostCommitFailure(
        pool,
        'metadata-restore',
        new Error('retention metadata restore commit response lost'),
      ),
      {
        directory: '/virtual',
        io: backupFileIo,
        now: () => new Date('2026-07-10T02:00:00.000Z'),
        retentionDays: 30,
      },
    )).rejects.toMatchObject({
      status: 500,
      details: {
        code: 'STOKA_RETENTION_METADATA_RESTORE_COMMIT_OUTCOME_UNKNOWN',
        retryable: false,
      },
    })

    expect(backupFileIo.unlink).toHaveBeenCalledTimes(1)
    expect(await pool.query('select id from backup_files where id = $1', [id]))
      .toMatchObject({ rows: [{ id }] })
    expect(await pool.query(
      `select risk_level from alerts
       where alert_type = 'backup_failure'
         and reason = '自动备份保留元数据补偿提交结果状态不确定'`,
    )).toMatchObject({ rows: [{ risk_level: 'P1' }] })
    expect(await pool.query(
      `select id from alerts
       where alert_type = 'backup_failure' and reason = '自动备份保留清理失败'`,
    )).toMatchObject({ rows: [] })
  })

  it('fails closed when the default PostgreSQL advisory-lock query fails', async () => {
    const pool = await createTestPool(true)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }

    await expect(runAutomaticBackupCycle(pool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).rejects.toThrow(/pg_try_advisory_lock/)
    expect(backupFileIo.writeFile).not.toHaveBeenCalled()
  })

  it.each([
    ['query error', new Error('simulated acquisition result loss')],
    ['missing row', missingAdvisoryRow],
    ['undefined result', undefined],
    ['unknown result', 'unexpected'],
  ] as const)(
    'poisons the advisory-lock client after an acquisition %s and uses a fresh connection next',
    async (_label, firstTryOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)

      await expect(lock.tryAcquire()).rejects.toThrow()
      expect(fake.clients[0]?.releaseErrors).toEqual([expect.any(Error)])
      expect(fake.clients[0]?.destroyed).toBe(true)
      if (firstTryOutcome instanceof Error) {
        expect(fake.clients[0]?.releaseErrors[0]).toBe(firstTryOutcome)
      }

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 2])
      await nextLease?.release()
    },
  )

  it.each([false, 'false', 'f'] as const)(
    'normally returns the advisory-lock client only after the explicit false acquisition result %s',
    async (firstTryOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)

      await expect(lock.tryAcquire()).resolves.toBeNull()
      expect(fake.clients[0]?.releaseErrors).toEqual([undefined])
      expect(fake.clients[0]?.destroyed).toBe(false)

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 1])
      await nextLease?.release()
    },
  )

  it.each([
    ['query error', new Error('simulated unlock result loss')],
    ['explicit false result', false],
    ['missing row', missingAdvisoryRow],
    ['undefined result', undefined],
    ['unknown result', 'unexpected'],
  ] as const)(
    'poisons the advisory-lock client after an unlock %s and uses a fresh connection next',
    async (_label, firstUnlockOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome: true, firstUnlockOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)
      const lease = await lock.tryAcquire()

      await expect(lease?.release()).rejects.toThrow()
      expect(fake.clients[0]?.releaseErrors).toEqual([expect.any(Error)])
      expect(fake.clients[0]?.destroyed).toBe(true)
      if (firstUnlockOutcome instanceof Error) {
        expect(fake.clients[0]?.releaseErrors[0]).toBe(firstUnlockOutcome)
      }

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 2])
      await nextLease?.release()
    },
  )

  it('runs only one protected automatic cycle across independent service instances and releases for the next cycle', async () => {
    const pool = await createTestPool(true)
    vi.resetModules()
    const firstService = await import('../../server/modules/backup/backupService')
    vi.resetModules()
    const secondService = await import('../../server/modules/backup/backupService')
    const lockInstances = createSharedAutomaticBackupLockInstances()
    let releaseFirstWrite!: () => void
    const firstWriteReleased = new Promise<void>((resolve) => { releaseFirstWrite = resolve })
    let markFirstWriteStarted!: () => void
    const firstWriteStarted = new Promise<void>((resolve) => { markFirstWriteStarted = resolve })
    let markSecondWriteStarted!: () => void
    const secondWriteStarted = new Promise<void>((resolve) => { markSecondWriteStarted = resolve })
    let writeCount = 0
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => {
        writeCount += 1
        if (writeCount === 1) {
          markFirstWriteStarted()
          await firstWriteReleased
        }
        if (writeCount === 2) markSecondWriteStarted()
      }),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }
    const firstOptions = {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
      lock: lockInstances.create(),
    }
    const secondOptions = { ...firstOptions, lock: lockInstances.create() }

    const first = firstService.runAutomaticBackupCycle(pool, firstOptions)
    await firstWriteStarted
    const second = secondService.runAutomaticBackupCycle(pool, secondOptions)
    await Promise.race([secondWriteStarted, second.then(() => undefined)])
    releaseFirstWrite()
    const results = await Promise.all([first, second])
    const third = await firstService.runAutomaticBackupCycle(pool, {
      ...firstOptions,
      lock: lockInstances.create(),
    })

    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(2)
    expect(results.filter((result) => result.skipped === true)).toHaveLength(1)
    expect(third.skipped).toBe(false)
    const rows = await pool.query(
      "select id, file_path, status from backup_files where backup_type = 'automatic' order by created_at, id",
    )
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows).toEqual([
      expect.objectContaining({ status: 'completed' }),
      expect.objectContaining({ status: 'completed' }),
    ])
  })

  it('releases the automatic-cycle lock after an unlocked cycle error so a later cycle can run', async () => {
    const pool = await createTestPool(true)
    const connectable = pool as Queryable & TransactionCapable
    const cleanupFailure = new Error('simulated automatic cleanup query failure')
    const throwingPool: Queryable & TransactionCapable = {
      query: (async (text: string, values?: unknown[]) => {
        const normalized = text.replace(/\s+/g, ' ').trim()
        if (
          normalized.includes('from backup_files') &&
          normalized.includes("where backup_type = 'automatic'")
        ) {
          throw cleanupFailure
        }
        return pool.query(text, values)
      }) as Queryable['query'],
      connect: connectable.connect.bind(connectable),
    }
    const lockInstances = createSharedAutomaticBackupLockInstances()
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }
    const options = {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    }

    await expect(runAutomaticBackupCycle(throwingPool, {
      ...options,
      lock: lockInstances.create(),
    })).rejects.toBe(cleanupFailure)

    await expect(runAutomaticBackupCycle(pool, {
      ...options,
      lock: lockInstances.create(),
    })).resolves.toMatchObject({ skipped: false })
    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(2)
  })

  it('runs the scheduled backup once and removes expired automatic backup files', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-EXPIRED', 'expired.json', '/virtual/expired.json', 321, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )

    let scheduledRun: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledRun = task
        return { stop: vi.fn() }
      }),
    }
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-10T02:00:00.000Z'))
    try {
      createApp({
        pool,
        useMemorySession: true,
        backupScheduler: scheduler,
        backupAutomaticLock: createSharedAutomaticBackupLockInstances().create(),
        backupFileIo,
        backupDirectory: '/virtual',
        backupRetentionDays: 30,
        backupNow: () => new Date(),
      } as Parameters<typeof createApp>[0])

      expect(scheduledRun).toEqual(expect.any(Function))
      await scheduledRun?.()
    } finally {
      vi.useRealTimers()
    }

    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(1)
    expect(backupFileIo.unlink).toHaveBeenCalledWith('/virtual/expired.json')
    const automaticBackups = await pool.query(
      `select id, file_path, file_size_bytes, checksum, backup_type, status
       from backup_files
       where backup_type = 'automatic'
       order by created_at`,
    )
    expect(automaticBackups.rows).toHaveLength(1)
    expect(automaticBackups.rows[0]).toMatchObject({
      file_path: expect.stringMatching(/^\/virtual\/automatic-stoka-20260710-020000-[0-9a-f-]{36}\.json$/),
      file_size_bytes: 321,
      checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      backup_type: 'automatic',
      status: 'completed',
    })
    expect(automaticBackups.rows[0].id).not.toBe('BACKUP-EXPIRED')
  })

  it('persists a failed automatic backup with a P1 alert and audit record', async () => {
    const pool = await createTestPool(true)
    let scheduledRun: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledRun = task
        return { stop: vi.fn() }
      }),
    }
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => {
        throw new Error('simulated disk failure')
      }),
      stat: vi.fn(async () => ({ size: 0 })),
      unlink: vi.fn(async () => undefined),
    }

    let runError: unknown
    let app!: ReturnType<typeof createApp>
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-10T02:00:00.000Z'))
    try {
      app = createApp({
        pool,
        useMemorySession: true,
        backupScheduler: scheduler,
        backupAutomaticLock: createSharedAutomaticBackupLockInstances().create(),
        backupFileIo,
        backupDirectory: '/virtual',
        backupNow: () => new Date(),
      } as Parameters<typeof createApp>[0])

      try {
        await scheduledRun?.()
      } catch (error) {
        runError = error
      }
    } finally {
      vi.useRealTimers()
    }

    const failures = await pool.query(
      `select id, backup_type, status, message
       from backup_files
       where backup_type = 'automatic'`,
    )
    expect(failures.rows).toHaveLength(1)
    expect(failures.rows[0]).toMatchObject({
      backup_type: 'automatic',
      status: 'failed',
      message: '自动备份失败',
    })

    const alerts = await pool.query(
      `select alert_type, risk_level, reason, suggested_action
       from alerts
       where alert_type = 'backup_failure'`,
    )
    expect(alerts.rows).toEqual([
      {
        alert_type: 'backup_failure',
        risk_level: 'P1',
        reason: '自动备份失败',
        suggested_action: '检查备份目录和数据库状态后重试',
      },
    ])

    const logs = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'automatic_backup_failed'`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'automatic_backup_failed',
      object_type: 'backup',
      object_id: failures.rows[0].id,
      new_value: { backupType: 'automatic', status: 'failed' },
    })
    expect(runError).toBeUndefined()

    const server = await createListeningTestServer(app)
    const admin = await loginAdmin(server)
    const visibleAlerts = await admin.get('/api/backups/alerts').expect(200)
    expect(visibleAlerts.body.rows).toEqual([
      expect.objectContaining({
        alert_type: 'backup_failure',
        risk_level: 'P1',
        reason: '自动备份失败',
      }),
    ])

    const nonAdmin = request.agent(server)
    await nonAdmin
      .post('/api/auth/login')
      .send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser })
      .expect(200)
    await nonAdmin.get('/api/backups/alerts').expect(403)
  })

  it('creates and restores a business data backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const adapterFileSha256 = crypto.createHash('sha256').update('test-only XLSX adapter bytes').digest('hex')

    await pool.query(
      `insert into shipment_schedule_snapshots
        (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
         file_sha256, sheet_sources, source_document, is_current, confirmed_by)
       values ('SHIP-SNAPSHOT-SHEETS-BACKUP', '2026-09-07', 2026, 'INV-IMPORT-TPL-BACKUP',
         '备份内模板', $1, $4, $2, $3, false, 'USER-ADMIN')`,
      [
        JSON.stringify({ dataStartRow: 3 }),
        JSON.stringify([
          { sheetId: 'sheet-inventory', sheetName: '库存', sourceType: 'inventory', dataDate: '2026-09-06' },
          { sheetId: 'sheet-transit', sheetName: '在途', sourceType: 'transit', dataDate: '2026-09-07' },
        ]),
        JSON.stringify({ type: 'feishu_sheets', documentTitle: '库存与在途测试表', sourceRevision: 12 }),
        adapterFileSha256,
      ],
    )
    await pool.query(
      `insert into feishu_inventory_settings
        (id, source_url, source_rules, revision, document_title, last_read_status,
         last_sync_status, last_snapshot_id, updated_by)
       values ('singleton', 'https://example.feishu.cn/sheets/test-token', $1,
         'settings-revision-1', '库存与在途测试表', 'success', 'success',
         'SHIP-SNAPSHOT-SHEETS-BACKUP', 'USER-ADMIN')`,
      [JSON.stringify({
        sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
        warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
        ignoredSheetNames: ['说明'],
      })],
    )

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<Record<string, unknown>>>
    }
    expect(backupPayload.tables.feishu_inventory_settings).toEqual([
      expect.objectContaining({
        id: 'singleton',
        revision: 'settings-revision-1',
        source_rules: {
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
          ignoredSheetNames: ['说明'],
        },
      }),
    ])
    expect(backupPayload.tables.inventory_import_templates).toBeUndefined()
    expect(backupPayload.tables.feishu_inventory_previews).toBeUndefined()
    expect(backupPayload.tables.feishu_inventory_source_previews).toBeUndefined()
    expect(backupPayload.tables.shipment_schedule_snapshots).toContainEqual(
      expect.objectContaining({
        id: 'SHIP-SNAPSHOT-SHEETS-BACKUP',
        file_sha256: adapterFileSha256,
        sheet_sources: [
          expect.objectContaining({ sheetName: '库存', dataDate: '2026-09-06' }),
          expect.objectContaining({ sheetName: '在途', dataDate: '2026-09-07' }),
        ],
        source_document: expect.objectContaining({ type: 'feishu_sheets', sourceRevision: 12 }),
      }),
    )
    await createBackupFixtureProduct(pool, { id: 'SKU-TEMP', productCode: 'SKU-TEMP', productName: '临时产品', boxConversionRate: 10 })
    await pool.query(
      `insert into feishu_inventory_source_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, source_rules_digest, current_snapshot_id, inventory_digest, expires_at)
       values ('source-preview-after-backup', 'USER-ADMIN', 'settings-revision-1',
         'credentials-digest', 'source-sha', 12, 'source-rules-digest',
         'SHIP-SNAPSHOT-SHEETS-BACKUP', 'inventory-digest', now() + interval '10 minutes')`,
    )
    await pool.query(
      `update feishu_inventory_settings
       set revision = 'settings-revision-after-backup', document_title = '已修改',
           source_rules = '{"sheetProductMappings":{"已修改":"SKU-002"}}'::jsonb
       where id = 'singleton'`,
    )
    await pool.query(
      `update shipment_schedule_snapshots
       set sheet_sources = '[]'::jsonb, source_document = null
       where id = 'SHIP-SNAPSHOT-SHEETS-BACKUP'`,
    )

    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const result = await pool.query("select 1 from products where id = 'SKU-TEMP'")
    expect(result.rowCount).toBe(0)
    const restoredSeedProduct = await pool.query("select 1 from products where id = 'SKU-001'")
    expect(restoredSeedProduct.rowCount).toBe(1)
    expect((await pool.query("select revision, document_title, source_rules from feishu_inventory_settings where id = 'singleton'")).rows)
      .toEqual([{
        revision: 'settings-revision-1',
        document_title: '库存与在途测试表',
        source_rules: {
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
          ignoredSheetNames: ['说明'],
        },
      }])
    expect((await pool.query(
      "select file_sha256, sheet_sources, source_document from shipment_schedule_snapshots where id = 'SHIP-SNAPSHOT-SHEETS-BACKUP'",
    )).rows).toEqual([{
      file_sha256: adapterFileSha256,
      sheet_sources: [
        { sheetId: 'sheet-inventory', sheetName: '库存', sourceType: 'inventory', dataDate: '2026-09-06' },
        { sheetId: 'sheet-transit', sheetName: '在途', sourceType: 'transit', dataDate: '2026-09-07' },
      ],
      source_document: { type: 'feishu_sheets', documentTitle: '库存与在途测试表', sourceRevision: 12 },
    }])
    expect((await pool.query(
      "select token_hash from feishu_inventory_source_previews where token_hash = 'source-preview-after-backup'",
    )).rowCount).toBe(0)
  })

  it('materializes source rules when restoring a backup from the retired template model', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into feishu_inventory_settings
        (id, source_url, source_rules, revision, updated_by)
       values ('singleton', 'https://example.feishu.cn/sheets/legacy-token',
         '{"sheetProductMappings":{"土维艺":"SKU-001"}}'::jsonb,
         'legacy-settings-revision', 'USER-ADMIN')`,
    )
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const legacyPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<Record<string, unknown>>>
    }
    delete legacyPayload.tables.feishu_inventory_settings[0].source_rules
    legacyPayload.tables.feishu_inventory_settings[0].template_id = 'INV-IMPORT-TPL-AASTAR'
    legacyPayload.tables.inventory_import_templates = [{
      id: 'INV-IMPORT-TPL-AASTAR',
      total_row_policy: 'ignore',
      sheet_product_mappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
      ignored_sheet_names: ['说明'],
      warehouse_column: 'B',
      quantity_column: 'C',
      data_start_row: 3,
      quantity_unit: 'ton',
      warehouse_mappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
    }]
    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(legacyPayload)), 'before-embedded-source-rules.json')
      .expect(201)
    await pool.query(
      `update feishu_inventory_settings
       set source_rules = '{"sheetProductMappings":{"紫维艺":"SKU-002"}}'::jsonb
       where id = 'singleton'`,
    )

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select revision, source_rules from feishu_inventory_settings where id = 'singleton'")).rows)
      .toEqual([{
        revision: 'legacy-settings-revision',
        source_rules: {
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          ignoredSheetNames: ['说明'],
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
        },
      }])
  })

  it('rejects a backup missing weekly arrival facts instead of silently clearing them', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    delete payload.tables.shipment_schedule_snapshots
    delete payload.tables.shipment_schedule_lines
    const response = await agent.post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'before-weekly-arrivals.json').expect(400)
    expect(response.body.message).toContain('备份不包含周度到货快照')
  })

  it('preserves current catalog rows and ignores retired templates from an older backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const legacyPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    legacyPayload.tables.inventory_import_templates = [{
      id: 'INV-IMPORT-TPL-IGNORED',
      name: '已退役模板',
    }]
    delete legacyPayload.tables.product_units
    delete legacyPayload.tables.pending_product_specifications
    await agent.post('/api/product-units').send({ kind: 'package', name: '提' }).expect(201)
    await createBackupFixtureProduct(pool, { id: 'PENDING-LEGACY-RESTORE', productName: '旧备份后维护的待配置产品', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    await createBackupFixtureProduct(pool, { id: 'SKU-LEGACY-TEMP', productCode: 'SKU-LEGACY-TEMP', productName: '待恢复删除产品', boxConversionRate: 10 })

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(legacyPayload)), 'schema-v3-before-template-retirement.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select id from products where id = 'SKU-LEGACY-TEMP'")).rowCount).toBe(0)
    expect((await pool.query("select name from product_units where kind = 'package' and name = '提'")).rows).toEqual([{ name: '提' }])
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'PENDING-LEGACY-RESTORE'")).rows).toEqual([{ lifecycle: 'pending' }])
  })

  it('backs up and restores pending product specifications independently of operational products', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await createBackupFixtureProduct(pool, { id: 'PENDING-BACKUP', productName: '备份待配置产品', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as { tables: Record<string, Array<Record<string, unknown>>> }
    expect(payload.tables.pending_product_specifications.find((p) => p.id === 'PENDING-BACKUP')).toMatchObject({ lifecycle: 'pending', measure_unit: 'L' })
    expect(payload.tables.products.some((p) => p.id === 'PENDING-BACKUP')).toBe(false)
    await updateProduct(pool, 'USER-ADMIN', 'PENDING-BACKUP', { packageQuantity: 9 })
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query("select package_quantity, lifecycle from pending_product_specifications where id = 'PENDING-BACKUP'")).rows[0]).toMatchObject({ package_quantity: 2, lifecycle: 'pending' })
    expect((await pool.query("select id from products where id = 'PENDING-BACKUP'")).rows).toEqual([])
    const visible = (await agent.get('/api/products').expect(200)).body.rows.filter((p: { id: string }) => p.id === 'PENDING-BACKUP')
    expect(visible).toHaveLength(1)
    expect(visible[0].storage_state).toBe('pending')
  })

  it('keeps existing optional-table restore semantics when the optional table is absent', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    delete payload.tables.actual_pickups
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
       values ('PICKUP-OPTIONAL-STALE', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-01', 1, 10, 'posted', 'manual')`,
    )

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'schema-v3-without-optional-pickups.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select id from actual_pickups where id = 'PICKUP-OPTIONAL-STALE'")).rowCount).toBe(0)
  })

  it.each(['restore', 'calculation', 'audit', 'job'] as const)(
    'rolls back business data and records sanitized failed restore evidence when the %s stage fails',
    async (stage) => {
      const testDatabase = await createSnapshotCapableTestPool(true)
      const pool = testDatabase.pool
      const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
      const backup = await setupAgent.post('/api/backups').send({}).expect(201)
      await createBackupFixtureProduct(pool, { id: `SKU-ATOMIC-${stage.toUpperCase()}`, productCode: `SKU-ATOMIC-${stage.toUpperCase()}`, productName: '恢复事务回滚验证', boxConversionRate: 10 })

      const app = createApp({
        pool: injectRestoreTransactionFailure(pool, stage, testDatabase.snapshot),
        useMemorySession: true,
      })
      const agent = await loginAdmin(app)

      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)
      consoleError.mockRestore()

      const retained = await pool.query('select id from products where id = $1', [
        `SKU-ATOMIC-${stage.toUpperCase()}`,
      ])
      expect(retained.rows).toEqual([{ id: `SKU-ATOMIC-${stage.toUpperCase()}` }])

      const jobs = await pool.query(
        `select id, status, message
         from restore_jobs
         where backup_file_id = $1
         order by started_at desc`,
        [backup.body.row.id],
      )
      expect(jobs.rows).toHaveLength(1)
      expect(jobs.rows[0]).toMatchObject({ status: 'failed', message: '恢复失败' })

      const logs = await pool.query(
        `select action_type, object_type, object_id, new_value
         from operation_logs
         where object_type = 'backup'
           and object_id = $1
           and action_type in ('restore', 'restore_failed')
         order by created_at`,
        [backup.body.row.id],
      )
      expect(logs.rows).toEqual([
        expect.objectContaining({
          action_type: 'restore_failed',
          object_type: 'backup',
          object_id: backup.body.row.id,
          new_value: expect.objectContaining({ status: 'failed', restoreJobId: jobs.rows[0]?.id }),
        }),
      ])
      expect(JSON.stringify({ jobs: jobs.rows, logs: logs.rows })).not.toContain('/private/restore-source.json')
    },
  )

  it('commits restored data, recalculation, success audit, and completed job as one successful outcome', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    await createBackupFixtureProduct(pool, { id: 'SKU-SUCCESS-ATOMIC', productCode: 'SKU-SUCCESS-ATOMIC', productName: '待覆盖产品', boxConversionRate: 10 })

    const response = await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(200)

    expect(response.body.row).toMatchObject({
      backupFileId: backup.body.row.id,
      status: 'completed',
      calculationRunId: expect.stringMatching(/^RUN-/),
    })
    const job = await pool.query(
      'select id, status, message from restore_jobs where id = $1',
      [response.body.row.id],
    )
    expect(job.rows).toEqual([expect.objectContaining({ status: 'completed', message: '恢复完成' })])
    const audit = await pool.query(
      `select action_type, new_value
       from operation_logs
       where action_type = 'restore' and object_id = $1`,
      [backup.body.row.id],
    )
    expect(audit.rows).toEqual([
      expect.objectContaining({
        action_type: 'restore',
        new_value: expect.objectContaining({ restoreJobId: response.body.row.id }),
      }),
    ])
    expect(await pool.query("select id from products where id = 'SKU-SUCCESS-ATOMIC'")).toMatchObject({ rows: [] })
    expect(await pool.query('select id from calculation_runs where id = $1', [response.body.row.calculationRunId]))
      .toMatchObject({ rows: [{ id: response.body.row.calculationRunId }] })
  })

  it('owns the exclusive maintenance lease before publishing a running restore job', async () => {
    const pool = await createTestPool(true)
    const connectable = pool as TransactionCapable
    const events: string[] = []
    const observedPool = {
      query: (async (text: string, values?: unknown[]) => {
        if (text.replace(/\s+/g, ' ').trim().startsWith('insert into restore_jobs')) {
          events.push('job:running')
        }
        return pool.query(text, values)
      }) as Queryable['query'],
      connect: connectable.connect.bind(connectable),
    }
    const restoreMaintenanceBarrier = {
      async tryEnterWriter() {
        return { provesNoLiveRestore: true, release: async () => undefined }
      },
      async enterMaintenance() {
        events.push('maintenance:exclusive')
        return {
          provesNoLiveRestore: true,
          release: async () => events.push('maintenance:released'),
        }
      },
    }
    const app = createApp({
      pool: observedPool,
      useMemorySession: true,
      restoreMaintenanceBarrier,
    } as Parameters<typeof createApp>[0])
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)

    await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(200)

    expect(events.indexOf('maintenance:exclusive')).toBeGreaterThanOrEqual(0)
    expect(events.indexOf('job:running')).toBeGreaterThan(events.indexOf('maintenance:exclusive'))
    expect(events.at(-1)).toBe('maintenance:released')
  })

  it('does not publish a running restore job when exclusive maintenance acquisition fails', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const app = createApp({
      pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          throw new Error('simulated exclusive lock failure')
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(500)
    consoleError.mockRestore()

    const jobs = await pool.query(
      `select id
       from restore_jobs
       where backup_file_id = $1`,
      [backup.body.row.id],
    )
    expect(jobs.rows).toEqual([])
  })

  it('does not roll back a failed restore-run-lock begin and preserves poisoning failure evidence', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const beginFailure = Object.assign(new Error('secret restore run-lock begin failure'), { code: 'EIO' })
    const poisonFailure = new Error('restore run-lock poison failure')
    const injected = injectRestoreRunLockBeginFailure(pool, beginFailure, poisonFailure)
    const enterMaintenance = vi.fn(async () => {
      throw new Error('maintenance must not start after begin failure')
    })
    const app = createApp({
      pool: injected.pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        enterMaintenance,
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(enterMaintenance).not.toHaveBeenCalled()
      expect(injected.queries).toEqual(['begin'])
      expect(injected.releaseErrors).toEqual([beginFailure])
      const reported = consoleError.mock.calls.flat().find((value) => value instanceof AggregateError)
      expect(reported).toBeInstanceOf(AggregateError)
      expect(nestedErrorMessages(reported)).toEqual(expect.arrayContaining([
        beginFailure.message,
        poisonFailure.message,
      ]))
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret restore run-lock')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('fails closed and poisons the restore-lock connection when unsupported-lock rollback fails', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const unsupported = Object.assign(new Error('undefined advisory function'), { code: '42883' })
    const rollbackFailure = new Error('simulated restore-lock rollback failure')
    const releaseErrors: Array<Error | undefined> = []
    const lockClient = {
      async query(text: string) {
        const normalized = text.replace(/\s+/g, ' ').trim()
        if (normalized === 'begin') return { rows: [], rowCount: 0 }
        if (normalized.startsWith('select pg_try_advisory_xact_lock')) throw unsupported
        if (normalized === 'rollback') throw rollbackFailure
        throw new Error(`Unexpected restore-lock query: ${normalized}`)
      },
      release(error?: Error) {
        releaseErrors.push(error)
      },
    }
    const wrappedPool = {
      query: pool.query.bind(pool),
      connect: vi.fn(async () => lockClient),
    } as unknown as TransactionCapable
    const enterMaintenance = vi.fn(async () => {
      throw new Error('in-process fallback must not run after rollback failure')
    })
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        enterMaintenance,
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(enterMaintenance).not.toHaveBeenCalled()
      expect(releaseErrors).toHaveLength(1)
      expect(releaseErrors[0]).toBeInstanceOf(AggregateError)
      expect((releaseErrors[0] as AggregateError).errors).toEqual([unsupported, rollbackFailure])
      expect(consoleError.mock.calls.flat()).toContain(releaseErrors[0])
    } finally {
      consoleError.mockRestore()
    }
  })

  it('preserves the restore error, rollback failure, and poisons the lock connection', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const restoreFailure = new Error('simulated exclusive maintenance failure')
    const rollbackFailure = new Error('simulated ordinary rollback failure')
    const releaseErrors: Array<Error | undefined> = []
    const lockClient = {
      async query(text: string) {
        const normalized = text.replace(/\s+/g, ' ').trim()
        if (normalized === 'begin') return { rows: [], rowCount: 0 }
        if (normalized.startsWith('select pg_try_advisory_xact_lock')) {
          return { rows: [{ acquired: true }], rowCount: 1 }
        }
        if (normalized === 'rollback') throw rollbackFailure
        throw new Error(`Unexpected restore-lock query: ${normalized}`)
      },
      release(error?: Error) {
        releaseErrors.push(error)
      },
    }
    const wrappedPool = {
      query: pool.query.bind(pool),
      connect: vi.fn(async () => lockClient),
    } as unknown as TransactionCapable
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          throw restoreFailure
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(releaseErrors).toHaveLength(1)
      expect(releaseErrors[0]).toBeInstanceOf(AggregateError)
      expect((releaseErrors[0] as AggregateError).errors).toEqual([restoreFailure, rollbackFailure])
      expect(consoleError.mock.calls.flat()).toContain(releaseErrors[0])
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns the committed restore result when maintenance release later fails and records sanitized evidence', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    await createBackupFixtureProduct(pool, { id: 'SKU-RELEASE-RESULT', productCode: 'SKU-RELEASE-RESULT', productName: '维护锁释放结果验证', boxConversionRate: 10 })
    const releaseFailure = Object.assign(new Error('secret /private/maintenance-lock state'), { code: 'EIO' })
    const app = createApp({
      pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return {
            provesNoLiveRestore: true,
            async release() {
              throw releaseFailure
            },
          }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(200)

      expect(response.body.row).toMatchObject({
        backupFileId: backup.body.row.id,
        status: 'completed',
      })
      expect(await pool.query("select id from products where id = 'SKU-RELEASE-RESULT'"))
        .toMatchObject({ rows: [] })
      expect(await pool.query(
        `select risk_level, reason
         from alerts
         where alert_type = 'backup_failure' and reason = '备份恢复维护锁释放失败'`,
      )).toMatchObject({
        rows: [{ risk_level: 'P1', reason: '备份恢复维护锁释放失败' }],
      })
      expect(await pool.query(
        `select action_type, object_id, new_value
         from operation_logs
         where action_type = 'restore_maintenance_release_failed'`,
      )).toMatchObject({
        rows: [expect.objectContaining({
          action_type: 'restore_maintenance_release_failed',
          object_id: backup.body.row.id,
          new_value: expect.objectContaining({ status: 'warning' }),
        })],
      })
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/maintenance-lock')
    } finally {
      consoleError.mockRestore()
    }
  })

  it.each(['commit', 'release'] as const)(
    'returns the committed restore result when the outer restore-lock %s fails and poisons the client',
    async (stage) => {
      const pool = await createTestPool(true)
      const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
      const backup = await setupAgent.post('/api/backups').send({}).expect(201)
      await pool.query(
        `insert into products
          (id, product_code, product_name, product_family, box_conversion_rate, status)
         values ($1, $1, '恢复锁提交结果验证', '恢复锁测试系列', 10, 'active')`,
        [`SKU-RESTORE-LOCK-${stage.toUpperCase()}`],
      )

      const failure = Object.assign(
        new Error(`secret /private/restore-run-lock-${stage}`),
        { code: 'EIO' },
      )
      const injected = injectCommittedRestoreRunLockFailure(pool, stage, failure)
      const app = createApp({
        pool: injected.pool,
        useMemorySession: true,
        restoreMaintenanceBarrier: {
          async tryEnterWriter() {
            return { provesNoLiveRestore: true, release: async () => undefined }
          },
          async enterMaintenance() {
            return { provesNoLiveRestore: true, release: async () => undefined }
          },
        },
      })
      const agent = await loginAdmin(app)
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const response = await agent
          .post(`/api/backups/${backup.body.row.id}/restore`)
          .send({ confirmation: '确认恢复' })
          .expect(200)

        expect(response.body.row).toMatchObject({
          backupFileId: backup.body.row.id,
          status: 'completed',
        })
        expect(await pool.query(`select id from products where id = $1`, [
          `SKU-RESTORE-LOCK-${stage.toUpperCase()}`,
        ])).toMatchObject({ rows: [] })
        expect(injected.restoreLockReleaseErrors.some((error) => error instanceof Error)).toBe(true)
        expect(await pool.query(
          `select risk_level, reason
           from alerts
           where alert_type = 'backup_failure' and reason = '备份恢复维护锁释放失败'`,
        )).toMatchObject({
          rows: [{ risk_level: 'P1', reason: '备份恢复维护锁释放失败' }],
        })
        expect(await pool.query(
          `select action_type, new_value
           from operation_logs
           where action_type = 'restore_maintenance_release_failed'`,
        )).toMatchObject({
          rows: [expect.objectContaining({
            new_value: expect.objectContaining({
              phase: 'post_commit_restore_run_lock_release',
              status: 'warning',
            }),
          })],
        })
        expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/restore-run-lock')
      } finally {
        consoleError.mockRestore()
      }
    },
  )

  it('surfaces committed evidence uncertainty when restore-run-lock release P1 persistence fails', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, box_conversion_rate, status)
       values ('SKU-RESTORE-LOCK-EVIDENCE', 'SKU-RESTORE-LOCK-EVIDENCE',
               '恢复锁证据验证', '恢复锁测试系列', 10, 'active')`,
    )
    const releaseFailure = new Error('restore-run-lock committed client release failed')
    const evidenceFailure = new Error('restore-run-lock P1 evidence failed')
    const injected = injectCommittedRestoreRunLockFailure(
      pool,
      'release',
      releaseFailure,
      evidenceFailure,
    )
    const app = createApp({
      pool: injected.pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(response.body).toEqual({
        message: '事务已提交，但异常证据记录状态不确定，请勿重复操作，请刷新页面确认',
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      })
      expect(await pool.query(
        "select id from products where id = 'SKU-RESTORE-LOCK-EVIDENCE'",
      )).toMatchObject({ rows: [] })
      expect(await pool.query(
        `select status from restore_jobs
         where backup_file_id = $1 order by created_at desc limit 1`,
        [backup.body.row.id],
      )).toMatchObject({ rows: [{ status: 'completed' }] })
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns a stable non-retryable error and never marks the restore failed when business commit is unknown', async () => {
    const testDatabase = await createSnapshotCapableTestPool(true)
    const pool = testDatabase.pool
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, box_conversion_rate, status)
       values ('SKU-RESTORE-COMMIT-UNKNOWN', 'SKU-RESTORE-COMMIT-UNKNOWN',
               '恢复提交未知验证', '恢复测试系列', 10, 'active')`,
    )
    const commitError = Object.assign(
      new Error('secret /private/restore-business-commit response lost'),
      { code: 'ECONNRESET' },
    )
    const injected = injectRestoreBusinessCommitFailure(pool, testDatabase.snapshot, commitError)
    const app = createApp({
      pool: injected.pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(response.body).toEqual({
        message: '恢复提交结果状态不确定，请勿重复恢复，请刷新页面确认',
        code: 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN',
        committed: true,
        retryable: false,
      })
      expect(injected.releaseErrors).toEqual([commitError])
      expect(await pool.query(
        `select status, message from restore_jobs where backup_file_id = $1 order by created_at desc limit 1`,
        [backup.body.row.id],
      )).toMatchObject({ rows: [{ status: 'completed', message: '恢复完成' }] })
      expect(await pool.query(
        `select id from products where id = 'SKU-RESTORE-COMMIT-UNKNOWN'`,
      )).toMatchObject({ rows: [] })
      expect(await pool.query(
        `select action_type, new_value
         from operation_logs
         where action_type in ('restore_failed', 'restore_commit_outcome_unknown')
         order by created_at`,
      )).toMatchObject({
        rows: [expect.objectContaining({
          action_type: 'restore_commit_outcome_unknown',
          new_value: expect.objectContaining({ status: 'unknown' }),
        })],
      })
      expect(await pool.query(
        `select risk_level from alerts
         where alert_type = 'backup_failure' and reason = '备份恢复提交结果状态不确定'`,
      )).toMatchObject({ rows: [{ risk_level: 'P1' }] })
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/restore-business-commit')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('returns the committed restore after business-client release fails and records P1 evidence', async () => {
    const pool = await createTestPool(true)
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const releaseFailure = Object.assign(
      new Error('secret /private/restore-business-client release failed'),
      { code: 'EIO' },
    )
    const injected = injectRestoreBusinessReleaseFailure(pool, releaseFailure)
    const app = createApp({
      pool: injected.pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(200)

      expect(response.body.row).toMatchObject({
        backupFileId: backup.body.row.id,
        status: 'completed',
      })
      expect(injected.releaseErrors).toEqual([undefined, releaseFailure])
      expect(await pool.query(
        `select risk_level from alerts
         where alert_type = 'backup_failure'
           and reason = '备份恢复已提交但数据库连接释放失败'`,
      )).toMatchObject({ rows: [{ risk_level: 'P1' }] })
      expect(await pool.query(
        `select action_type, new_value from operation_logs
         where action_type = 'restore_business_client_release_failed'`,
      )).toMatchObject({
        rows: [expect.objectContaining({
          new_value: expect.objectContaining({ status: 'warning' }),
        })],
      })
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/restore-business-client')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('combines the restore, failed-evidence, and maintenance-release errors without masking the primary failure', async () => {
    const testDatabase = await createSnapshotCapableTestPool(true)
    const pool = testDatabase.pool
    const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
    const backup = await setupAgent.post('/api/backups').send({}).expect(201)
    const restoreFailure = new Error('simulated primary data restore failure')
    const evidenceFailure = new Error('simulated failed-status evidence failure')
    const releaseFailure = new Error('simulated maintenance release failure')
    const app = createApp({
      pool: injectRestoreAndFailureEvidenceFailures(
        pool,
        testDatabase.snapshot,
        restoreFailure,
        evidenceFailure,
      ),
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return {
            provesNoLiveRestore: true,
            async release() {
              throw releaseFailure
            },
          }
        },
      },
    })
    const agent = await loginAdmin(app)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      const reported = consoleError.mock.calls.flat().find((value) => value instanceof Error)
      expect(reported).toBeInstanceOf(AggregateError)
      expect(nestedErrorMessages(reported)).toEqual(expect.arrayContaining([
        restoreFailure.message,
        evidenceFailure.message,
        releaseFailure.message,
      ]))
    } finally {
      consoleError.mockRestore()
    }
  })

  it.each([
    ['completed', 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN'],
    ['commit-unknown', 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN'],
    ['evidence-uncertain', 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN'],
  ] as const)(
    'preserves stable committed semantics for %s restore when maintenance release and P1 persistence both fail',
    async (scenario, expectedCode) => {
      const testDatabase = await createSnapshotCapableTestPool(true)
      const pool = testDatabase.pool
      const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
      const backup = await setupAgent.post('/api/backups').send({}).expect(201)
      let operationPool: Queryable = pool
      if (scenario === 'commit-unknown') {
        operationPool = injectRestoreBusinessCommitFailure(
          pool,
          testDatabase.snapshot,
          new Error('restore business commit response lost'),
        ).pool
      } else if (scenario === 'evidence-uncertain') {
        operationPool = injectRestoreBusinessReleaseFailure(
          pool,
          new Error('restore business client release failed'),
        ).pool
      }
      const maintenanceReason = '备份恢复维护锁释放失败'
      const failures = new Map<string, Error>([
        [maintenanceReason, new Error('maintenance release P1 persistence failed')],
      ])
      if (scenario === 'evidence-uncertain') {
        failures.set(
          '备份恢复已提交但数据库连接释放失败',
          new Error('business release P1 persistence failed'),
        )
      }
      const evidence = injectAlertEvidenceFailures(operationPool, failures)
      const app = createApp({
        pool: evidence.pool,
        useMemorySession: true,
        restoreMaintenanceBarrier: {
          async tryEnterWriter() {
            return { provesNoLiveRestore: true, release: async () => undefined }
          },
          async enterMaintenance() {
            return {
              provesNoLiveRestore: true,
              async release() {
                throw new Error('maintenance lease release failed')
              },
            }
          },
        },
      })
      const agent = await loginAdmin(app)
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const response = await agent
          .post(`/api/backups/${backup.body.row.id}/restore`)
          .send({ confirmation: '确认恢复' })
          .expect(500)

        expect(response.body).toMatchObject({
          code: expectedCode,
          committed: true,
          retryable: false,
        })
        expect(response.body.message).not.toBe('服务器错误')
        expect(evidence.attemptedReasons).toContain(maintenanceReason)
        expect(await pool.query(
          `select status from restore_jobs
           where backup_file_id = $1 order by created_at desc limit 1`,
          [backup.body.row.id],
        )).toMatchObject({ rows: [{ status: 'completed' }] })
      } finally {
        consoleError.mockRestore()
      }
    },
  )

  it.each([
    ['commit-unknown', 'rollback', false, 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN'],
    ['commit-unknown', 'release', true, 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN'],
    ['evidence-uncertain', 'rollback', false, 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN'],
    ['evidence-uncertain', 'release', true, 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN'],
  ] as const)(
    'preserves %s after restore-run-lock %s failure even when post-commit P1 failure is %s',
    async (scenario, teardownStage, postCommitEvidenceFails, expectedCode) => {
      const testDatabase = await createSnapshotCapableTestPool(true)
      const pool = testDatabase.pool
      const setupAgent = await loginAdmin(createApp({ pool, useMemorySession: true }))
      const backup = await setupAgent.post('/api/backups').send({}).expect(201)
      const skuId = `SKU-RUN-LOCK-STABLE-${scenario}-${teardownStage}`.toUpperCase()
      await pool.query(
        `insert into products
          (id, product_code, product_name, product_family, box_conversion_rate, status)
         values ($1, $1, '恢复锁稳定错误验证', '恢复锁测试系列', 10, 'active')`,
        [skuId],
      )

      let operationPool: Queryable
      const alertFailures = new Map<string, Error>()
      if (scenario === 'commit-unknown') {
        operationPool = injectRestoreBusinessCommitFailure(
          pool,
          testDatabase.snapshot,
          new Error('restore business commit response lost'),
        ).pool
      } else {
        operationPool = injectRestoreBusinessReleaseFailure(
          pool,
          new Error('restore business committed client release failed'),
        ).pool
        alertFailures.set(
          '备份恢复已提交但数据库连接释放失败',
          new Error('restore business release P1 failed'),
        )
      }
      if (postCommitEvidenceFails) {
        alertFailures.set(
          '备份恢复维护锁释放失败',
          new Error('post-commit restore-run-lock P1 failed'),
        )
      }
      const evidence = injectAlertEvidenceFailures(operationPool, alertFailures)
      const teardown = injectFailedRestoreRunLockTeardown(
        evidence.pool,
        teardownStage,
        new Error(`restore run lock ${teardownStage} failed`),
      )
      const app = createApp({
        pool: teardown.pool,
        useMemorySession: true,
        restoreMaintenanceBarrier: {
          async tryEnterWriter() {
            return { provesNoLiveRestore: true, release: async () => undefined }
          },
          async enterMaintenance() {
            return { provesNoLiveRestore: true, release: async () => undefined }
          },
        },
      })
      const agent = await loginAdmin(app)
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const response = await agent
          .post(`/api/backups/${backup.body.row.id}/restore`)
          .send({ confirmation: '确认恢复' })
          .expect(500)

        expect(response.body).toMatchObject({
          code: expectedCode,
          committed: true,
          retryable: false,
        })
        expect(await pool.query('select id from products where id = $1', [skuId]))
          .toMatchObject({ rows: [] })
        expect(await pool.query(
          `select status from restore_jobs
           where backup_file_id = $1 order by created_at desc limit 1`,
          [backup.body.row.id],
        )).toMatchObject({ rows: [{ status: 'completed' }] })
        expect(await pool.query(
          `select id from operation_logs
           where action_type = 'restore_failed' and object_id = $1`,
          [backup.body.row.id],
        )).toMatchObject({ rows: [] })
        if (postCommitEvidenceFails) {
          expect(evidence.attemptedReasons).toContain('备份恢复维护锁释放失败')
        } else {
          expect(await pool.query(
            `select action_type, new_value from operation_logs
             where action_type = 'restore_maintenance_release_failed'
               and object_id = $1`,
            [backup.body.row.id],
          )).toMatchObject({
            rows: [expect.objectContaining({
              new_value: expect.objectContaining({
                phase: 'post_commit_restore_run_lock_release',
                status: 'warning',
              }),
            })],
          })
        }
      } finally {
        consoleError.mockRestore()
      }
    },
  )

  it('persists a server-side re-login barrier for the restored PassAuth session only', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'AUTH-ADMIN-A' where id = 'USER-ADMIN'")
    await pool.query(
      `insert into users
        (id, username, auth_user_id, display_name, role, password_hash, status)
       values
        ('USER-ADMIN-B', 'admin-b', 'AUTH-ADMIN-B', '管理员 B', 'admin', 'not-used-in-required-mode', 'active')`,
    )

    const accessBySession = new Map([
      ['restore-session-a-old', { accountId: 'AUTH-ADMIN-A', username: 'admin' }],
      ['restore-session-a-new', { accountId: 'AUTH-ADMIN-A', username: 'admin' }],
      ['restore-session-b', { accountId: 'AUTH-ADMIN-B', username: 'admin-b' }],
    ])
    const verifyPlatformAccess = vi.fn(async ({ sessionToken }: { sessionToken: string }) => {
      const access = accessBySession.get(sessionToken)
      if (!access) throw Object.assign(new Error('unknown test session'), { status: 401 })
      return { ...access, moduleKey: 'stoka' as const }
    })
    const createRequiredApp = () => createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess,
    })
    const oldCookie = 'passauth_test=restore-session-a-old'
    const firstApp = await createListeningTestServer(createRequiredApp())

    const backup = await request(firstApp)
      .post('/api/backups')
      .set('Cookie', oldCookie)
      .send({})
      .expect(201)
    await request(firstApp)
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .set('Cookie', oldCookie)
      .send({ confirmation: '确认恢复' })
      .expect(200)

    // A fresh app instance has no browser marker or in-memory state. The old
    // PassAuth cookie must still be unable to mutate restored data.
    const restartedApp = await createListeningTestServer(createRequiredApp())
    const blockedMutations = [
      () => request(restartedApp).post('/api/reauth-probe').set('Cookie', oldCookie).send({}),
      () => request(restartedApp).put('/api/reauth-probe').set('Cookie', oldCookie).send({}),
      () => request(restartedApp).patch('/api/reauth-probe').set('Cookie', oldCookie).send({}),
      () => request(restartedApp).delete('/api/reauth-probe').set('Cookie', oldCookie).send({}),
    ]
    for (const mutation of blockedMutations) {
      const blocked = await mutation().expect(423)
      expect(blocked.body).toMatchObject({
        code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
        reauthRequired: true,
        message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
      })
    }

    // Reads and logout stay available, so the old session cannot deadlock the
    // operator out of the recovery flow.
    await request(restartedApp).get('/api/backups').set('Cookie', oldCookie).expect(200)
    await request(restartedApp).get('/api/health').set('Cookie', oldCookie).expect(200, { ok: true })
    await request(restartedApp).post('/api/auth/logout').set('Cookie', oldCookie).send({}).expect(200)
    await request(restartedApp).delete('/api/auth/permission-debug').set('Cookie', oldCookie).expect(200)

    // A new PassAuth login for the same user and an unrelated user's session
    // both have distinct high-entropy cookies and remain usable.
    await request(restartedApp)
      .post('/api/backups')
      .set('Cookie', 'passauth_test=restore-session-a-new')
      .send({})
      .expect(201)
    await request(restartedApp)
      .post('/api/backups')
      .set('Cookie', 'passauth_test=restore-session-b')
      .send({})
      .expect(201)

    const barriers = await pool.query<{
      session_fingerprint: string
      platform_account_id: string
      stoka_user_id: string
    }>(
      `select session_fingerprint, platform_account_id, stoka_user_id
       from platform_session_reauth_blocks`,
    )
    expect(barriers.rows).toEqual([
      {
        session_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        platform_account_id: 'AUTH-ADMIN-A',
        stoka_user_id: 'USER-ADMIN',
      },
    ])
    expect(JSON.stringify(barriers.rows)).not.toContain('restore-session-a-old')
  })

  it('captures committed rows in a consistent snapshot when exporting a backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createBackupFixtureProduct(pool, { id: 'SKU-SNAP', productCode: 'SKU-SNAP', productName: '快照产品', boxConversionRate: 10 })

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupBody = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<{ id?: string }>>
    }

    // The snapshot transaction must read committed data for every whitelisted
    // table, not an empty or stale view.
    expect(backupBody.tables.products.some((row) => row.id === 'SKU-SNAP')).toBe(true)
    expect(backupBody.tables.products.some((row) => row.id === 'SKU-001')).toBe(true)
    expect(backupBody.tables.warehouses.length).toBeGreaterThan(0)
  })

  it('stores created and imported backup artifacts with private filesystem modes', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(created.body.row.filePath, 'utf8'))
    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'private-import.json')
      .expect(201)

    for (const filePath of [created.body.row.filePath, imported.body.row.filePath]) {
      expect((await stat(filePath)).mode & 0o777).toBe(0o600)
      expect((await stat(path.dirname(filePath))).mode & 0o777).toBe(0o700)
    }
  })

  it('records P1 evidence when failed import cleanup has a durability warning', async () => {
    const pool = await createTestPool(true)
    const persistenceError = new Error('simulated imported metadata failure')
    const wrappedPool = injectImportedBackupInsertFailure(pool, persistenceError)
    const payload = {
      schemaVersion: 3,
      createdAt: '2026-07-10T02:00:00.000Z',
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }
    const body = JSON.stringify(payload, null, 2)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: Buffer.byteLength(body) })),
      unlink: vi.fn(async () => undefined),
      writePrivateFileAtomic: vi.fn(async () => undefined),
      readVerifiedFile: vi.fn(async () => body),
      deleteVerifiedFile: vi.fn(async () => 'deleted_with_durability_warning' as const),
    }
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      backupDirectory: '/virtual',
      backupFileIo,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)

    await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(body), 'durability-warning.json')
      .expect(500)

    expect(backupFileIo.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(await pool.query(
      `select risk_level, reason from alerts
       where alert_type = 'backup_failure' and reason = '导入备份文件删除持久化确认失败'`,
    )).toMatchObject({
      rows: [{ risk_level: 'P1', reason: '导入备份文件删除持久化确认失败' }],
    })
    expect(await pool.query(
      `select action_type, new_value from operation_logs
       where action_type = 'import_backup_artifact_durability_warning'`,
    )).toMatchObject({
      rows: [expect.objectContaining({
        new_value: expect.objectContaining({ status: 'warning' }),
      })],
    })
  })

  it('returns stable P1 evidence when failed import cleanup deletes the original inode but path identity is uncertain', async () => {
    const pool = await createTestPool(true)
    const persistenceError = new Error('simulated imported metadata failure')
    const wrappedPool = injectImportedBackupInsertFailure(pool, persistenceError)
    const payload = {
      schemaVersion: 3,
      createdAt: '2026-07-10T02:00:00.000Z',
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }
    const body = JSON.stringify(payload, null, 2)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: Buffer.byteLength(body) })),
      unlink: vi.fn(async () => undefined),
      writePrivateFileAtomic: vi.fn(async () => undefined),
      readVerifiedFile: vi.fn(async () => body),
      deleteVerifiedFile: vi.fn(async () => 'post_delete_identity_uncertain' as const),
    }
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      backupDirectory: '/virtual',
      backupFileIo,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(body), 'identity-uncertain.json')
      .expect(500)

    expect(response.body).toEqual({
      message: '导入备份原文件已删除，但原路径身份状态不确定，请勿重试',
      code: 'STOKA_BACKUP_IMPORT_ARTIFACT_CLEANUP_IDENTITY_UNCERTAIN',
      committed: false,
      retryable: false,
    })
    expect(backupFileIo.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(backupFileIo.unlink).not.toHaveBeenCalled()
    expect(await pool.query(
      `select risk_level, reason from alerts
       where alert_type = 'backup_failure' and reason = '导入备份原文件已删除但原路径身份状态不确定'`,
    )).toMatchObject({
      rows: [{ risk_level: 'P1', reason: '导入备份原文件已删除但原路径身份状态不确定' }],
    })
    expect(await pool.query(
      `select action_type, new_value from operation_logs
       where action_type = 'import_backup_artifact_cleanup_identity_uncertain'`,
    )).toMatchObject({
      rows: [expect.objectContaining({
        new_value: expect.objectContaining({
          phase: 'artifact_post_delete_path_identity',
          status: 'unknown',
        }),
      })],
    })
  })

  it('does not delete an imported artifact when committed release-failure evidence is uncertain', async () => {
    const pool = await createTestPool(true)
    const releaseFailure = new Error('import metadata client release failed')
    const evidenceFailure = new Error('import release P1 evidence failed')
    const wrappedPool = injectImportedBackupReleaseEvidenceFailure(
      pool,
      releaseFailure,
      evidenceFailure,
    )
    const payload = {
      schemaVersion: 3,
      createdAt: '2026-07-10T02:00:00.000Z',
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }
    const body = JSON.stringify(payload, null, 2)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: Buffer.byteLength(body) })),
      unlink: vi.fn(async () => undefined),
      writePrivateFileAtomic: vi.fn(async () => undefined),
      readVerifiedFile: vi.fn(async () => body),
      deleteVerifiedFile: vi.fn(async () => 'deleted' as const),
    }
    const app = createApp({
      pool: wrappedPool,
      useMemorySession: true,
      backupDirectory: '/virtual',
      backupFileIo,
    })
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(body), 'committed-release-evidence.json')
      .expect(500)

    expect(response.body).toEqual({
      message: '事务已提交，但异常证据记录状态不确定，请勿重复操作，请刷新页面确认',
      code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
      committed: true,
      retryable: false,
    })
    expect(backupFileIo.deleteVerifiedFile).not.toHaveBeenCalled()
    expect(await pool.query(
      "select id, status from backup_files where backup_type = 'imported'",
    )).toMatchObject({ rows: [expect.objectContaining({ status: 'completed' })] })
  })

  it('exports only Stoka business whitelist tables and excludes auth, audit, and backup state', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupBody = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }

    expect(Object.keys(backupBody.tables).sort()).toEqual(businessBackupTables)
    expect(Object.keys(backupBody.tables)).not.toEqual(
      expect.arrayContaining([
        'users',
        'operation_logs',
        'backup_files',
        'restore_jobs',
        'platform_session_reauth_blocks',
      ]),
    )
  })

  it('excludes operational backup alerts from snapshots and preserves current P1 evidence during restore', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into alerts (id, alert_type, risk_level, reason, suggested_action)
       values
        ('ALERT-PRE-RESTORE-P1', 'backup_failure', 'P1', '恢复前运营告警', '人工核对'),
        ('ALERT-CALC-SNAPSHOT', 'master_data_missing', 'P2', '业务计算告警', '补齐资料')`,
    )

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: { alerts: Array<{ id: string; alert_type: string }> }
    }
    expect(payload.tables.alerts.some((row) => row.alert_type === 'backup_failure')).toBe(false)
    expect(payload.tables.alerts).toContainEqual(expect.objectContaining({
      id: 'ALERT-CALC-SNAPSHOT',
      alert_type: 'master_data_missing',
    }))

    await pool.query(
      `insert into alerts (id, alert_type, risk_level, reason, suggested_action)
       values ('ALERT-RELEASE-P1', 'backup_failure', 'P1', '恢复释放运营告警', '检查连接')`,
    )
    await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(200)

    expect(await pool.query(
      `select id from alerts where alert_type = 'backup_failure' order by id`,
    )).toMatchObject({
      rows: [
        { id: 'ALERT-PRE-RESTORE-P1' },
        { id: 'ALERT-RELEASE-P1' },
      ],
    })
    expect(await pool.query(
      `select id from alerts where id = 'ALERT-CALC-SNAPSHOT'`,
    )).toMatchObject({ rows: [] })
    expect(await pool.query(
      `select count(*)::text as count from calculation_runs`,
    )).toMatchObject({ rows: [{ count: expect.not.stringMatching(/^0$/) }] })
  })

  it('rejects backups that still contain retired demand tables', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: {
        ...Object.fromEntries(businessBackupTables.map((table) => [table, []])),
        demand_plans: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'retired-demand-backup.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('requires explicit confirmation text before restoring a backup', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)

    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({}).expect(400)
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: 'restore' }).expect(400)
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
  })

  it('recalculates model outputs after restoring an imported business backup without calculation rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const planStartDate = addDays(today(), 1)
    const planEndDate = addDays(today(), 7)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', await installCurrentFeishuTestSource(pool), {
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate,
        planEndDate,
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    payload.tables.calculation_runs = []
    payload.tables.coverage_period_cells = []
    payload.tables.allocations = []
    payload.tables.shortages = []
    payload.tables.alerts = []
    payload.tables.warehouse_replenishment_requirements = []

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'business-without-calculation.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const runs = await pool.query<{ count: string }>('select count(*)::text as count from calculation_runs')
    const cells = await pool.query<{ count: string }>('select count(*)::text as count from coverage_period_cells')
    expect(Number(runs.rows[0]?.count ?? 0)).toBeGreaterThan(0)
    expect(Number(cells.rows[0]?.count ?? 0)).toBeGreaterThan(0)
  })

  it('preserves shared plan amplification in backups and defaults legacy backups without rewriting original quantities', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', await installCurrentFeishuTestSource(pool), { id: 'PLAN-BACKUP-AMP', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: today(), planEndDate: addDays(today(), 7), totalQtyTon: 16,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }] })
    const tables: Record<string, Record<string, unknown>[]> = {}
    for (const table of backupTables) tables[table] = (await pool.query(`select * from ${table}`)).rows
    const plan = tables.customer_plans.find((row) => row.id === 'PLAN-BACKUP-AMP')!
    const payload = { schemaVersion: 3, createdAt: new Date().toISOString(), tables }
    for (const invalid of [99, 10000, '100.001', null, true]) {
      plan.amplification_pct = invalid
      await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'invalid-amplification.json').expect(400)
    }
    plan.amplification_pct = '150.00'
    plan.amplification_revision = -1
    await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'invalid-revision.json').expect(400)
    plan.amplification_revision = 2_147_483_647
    await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'exhausted-revision.json').expect(400)
    plan.amplification_revision = 2
    const updated = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'shared-amplification.json').expect(201)
    await agent.post(`/api/backups/${updated.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    let restored = (await pool.query("select amplification_pct, amplification_revision, total_qty_ton from customer_plans where id='PLAN-BACKUP-AMP'")).rows[0]
    expect(Number(restored.amplification_pct)).toBe(150)
    expect(restored.amplification_revision).toBe(2)
    expect(Number(restored.total_qty_ton)).toBe(16)
    delete plan.amplification_pct
    delete plan.amplification_revision
    const legacy = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'legacy-amplification.json').expect(201)
    await agent.post(`/api/backups/${legacy.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    restored = (await pool.query("select amplification_pct, amplification_revision, total_qty_ton from customer_plans where id='PLAN-BACKUP-AMP'")).rows[0]
    expect(Number(restored.amplification_pct)).toBe(100)
    expect(restored.amplification_revision).toBe(0)
    expect(Number(restored.total_qty_ton)).toBe(16)
  })

  it('rejects imported backups with missing tables before restore', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      tables: {
        products: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'missing-tables.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('rejects imported backups that contain excluded auth, audit, or backup tables', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }
    payload.tables.users = []

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'with-users-table.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('rejects imported backups with unsafe column names', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: {
        products: [
          {
            'id") values (1); delete from users; --': 'SKU-BAD',
          },
        ],
        customers: [],
        product_customer_bindings: [],
        product_customer_substitutions: [],
        warehouses: [],
        parameters: [],
        customer_plan_split_templates: [],
        customer_plan_split_template_lines: [],
        customer_plans: [],
        customer_plan_splits: [],
        actual_pickups: [],
        business_calendar_days: [],
        inventories: [],
        inventory_snapshots: [],
        shipments: [],
        calculation_runs: [],
        coverage_period_cells: [],
        allocations: [],
        shortages: [],
        alerts: [],
        warehouse_replenishment_requirements: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'unsafe-column.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('removes operational backup alerts while validating an imported payload', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])) as Record<string, unknown[]>,
    }
    payload.tables.alerts = [{
      id: 'ALERT-UNTRUSTED-OPERATIONAL',
      alert_type: 'backup_failure',
      risk_level: 'P1',
      reason: '不应进入业务备份',
      suggested_action: '忽略',
    }]

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'with-operational-alert.json')
      .expect(201)
    const normalized = JSON.parse(await readFile(imported.body.row.filePath, 'utf8')) as {
      tables: { alerts: Array<{ alert_type?: string }> }
    }

    expect(normalized.tables.alerts).toEqual([])
  })

  it('does not create a pre-restore backup when the target backup is missing', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/backups/BACKUP_missing/restore')
      .send({ confirmation: '确认恢复' })
      .expect(404)

    expect(response.body.message).toBe('备份文件不存在')
    const backupFiles = await pool.query('select backup_type from backup_files')
    expect(backupFiles.rows).toEqual([])
  })

  it('stores the checksum for the normalized imported backup file body', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'valid.json')
      .expect(201)
    const fileBody = await readFile(response.body.row.filePath, 'utf8')
    const checksum = crypto.createHash('sha256').update(fileBody).digest('hex')

    expect(response.body.row.checksum).toBe(checksum)
  })

  it('rejects restore when the stored backup checksum no longer matches the file', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: { products: Array<{ id?: string; product_name?: string }> }
    }
    const product = payload.tables.products.find((row) => row.id === 'SKU-001')
    if (product) product.product_name = '被篡改的备份内容'
    await writeFile(backup.body.row.filePath, JSON.stringify(payload, null, 2))

    await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(400)

    const preRestoreBackups = await pool.query<{ count: string }>(
      "select count(*)::text as count from backup_files where backup_type = 'pre_restore'",
    )
    expect(preRestoreBackups.rows[0]?.count).toBe('0')
  })

  it('returns 5xx and persists sanitized P1 evidence for restore storage infrastructure failures', async () => {
    const pool = await createTestPool(true)
    let publishedBody = ''
    const readVerifiedFile = vi.fn(async () => publishedBody)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: Buffer.byteLength(publishedBody) })),
      unlink: vi.fn(async () => undefined),
      writePrivateFileAtomic: vi.fn(async (_filePath: string, contents: string | Uint8Array) => {
        publishedBody = typeof contents === 'string'
          ? contents
          : Buffer.from(contents).toString('utf8')
      }),
      readVerifiedFile,
      deleteVerifiedFile: vi.fn(async () => 'deleted' as const),
    }
    const app = createApp({
      pool,
      useMemorySession: true,
      backupDirectory: '/virtual',
      backupFileIo,
    })
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const storageFailure = Object.assign(
      new Error('permission denied: /private/secret/backup.json'),
      { code: 'EACCES' },
    )
    readVerifiedFile.mockRejectedValueOnce(storageFailure)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(response.body).toEqual({
        message: '备份文件读取失败，请联系管理员检查备份存储',
        code: 'STOKA_RESTORE_VERIFICATION_INFRASTRUCTURE_FAILURE',
        retryable: false,
      })
      expect(await pool.query(
        `select risk_level, reason from alerts
         where alert_type = 'backup_failure' and reason = '备份恢复文件读取或校验基础设施失败'`,
      )).toMatchObject({
        rows: [{ risk_level: 'P1', reason: '备份恢复文件读取或校验基础设施失败' }],
      })
      expect(await pool.query(
        `select action_type, object_id, new_value from operation_logs
         where action_type = 'restore_verification_infrastructure_failed'`,
      )).toMatchObject({
        rows: [expect.objectContaining({
          object_id: backup.body.row.id,
          new_value: expect.objectContaining({ phase: 'artifact_verification', status: 'failed' }),
        })],
      })
      expect(await pool.query(
        'select id from restore_jobs where backup_file_id = $1',
        [backup.body.row.id],
      )).toMatchObject({ rows: [] })
      expect(readVerifiedFile).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/secret')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('rejects a restore whose database path points outside the configured backup directory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-restore-path-safety-'))
    try {
      const outsidePath = path.join(root, backup.body.row.fileName as string)
      await writeFile(outsidePath, await readFile(backup.body.row.filePath as string))
      await pool.query('update backup_files set file_path = $2 where id = $1', [backup.body.row.id, outsidePath])

      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(400)

      await expect(access(outsidePath)).resolves.toBeUndefined()
      const preRestoreBackups = await pool.query<{ count: string }>(
        "select count(*)::text as count from backup_files where backup_type = 'pre_restore'",
      )
      expect(preRestoreBackups.rows[0]?.count).toBe('0')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it('recovers a stale running restore after process restart instead of permanently blocking writes', async () => {
    const pool = await createTestPool(true)
    createApp({ pool, useMemorySession: true })

    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status)
       values ('BACKUP-RUNNING-GATE', 'running.json', '/tmp/running.json', 0, 'checksum', 'manual', 'completed')`,
    )
    await pool.query(
      `insert into restore_jobs
        (id, backup_file_id, status, message, started_at)
       values ('RESTORE-RUNNING-GATE', 'BACKUP-RUNNING-GATE', 'running', '恢复中', now())`,
    )

    // A new app has no in-memory restore owner. Acquiring the writer lock proves
    // that the persisted running row was left by an interrupted process.
    const restartedApp = createApp({
      pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    await loginAdmin(restartedApp)
    await createBackupFixtureProduct(pool, { id: 'SKU-DURING-RESTORE', productCode: 'SKU-DURING-RESTORE', productName: '恢复期间写入', boxConversionRate: 10 })
    expect((await pool.query("select id from products where id='SKU-DURING-RESTORE'")).rows).toHaveLength(1)
    const recoveredJob = await pool.query(
      `select status, message, completed_at
       from restore_jobs
       where id = 'RESTORE-RUNNING-GATE'`,
    )
    expect(recoveredJob.rows).toEqual([expect.objectContaining({
      status: 'failed',
      message: '恢复进程中断，已自动结束',
      completed_at: expect.any(Date),
    })])
    const recoveryAudit = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'restore_interrupted'
         and object_id = 'BACKUP-RUNNING-GATE'`,
    )
    expect(recoveryAudit.rows).toEqual([expect.objectContaining({
      action_type: 'restore_interrupted',
      object_type: 'backup',
      object_id: 'BACKUP-RUNNING-GATE',
      new_value: {
        restoreJobId: 'RESTORE-RUNNING-GATE',
        status: 'failed',
      },
    })])
  })

  it('reconciles stale running backups without touching fresh backups', async () => {
    const pool = await createTestPool(true)
    const recoveryNow = new Date('2026-07-13T12:00:00.000Z')
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at)
       values
        ('BACKUP-STALE-RUNNING', 'stale.json', '/tmp/stale.json', 0, null, 'manual', 'running', $1),
        ('BACKUP-FRESH-RUNNING', 'fresh.json', '/tmp/fresh.json', 0, null, 'automatic', 'running', $2)`,
      [new Date(recoveryNow.getTime() - (61 * 60 * 1000)), new Date(recoveryNow.getTime() - (59 * 60 * 1000))],
    )

    await expect(recoverStaleRunningBackups(pool, { now: recoveryNow })).resolves.toBe(1)
    await expect(recoverStaleRunningBackups(pool, { now: recoveryNow })).resolves.toBe(0)

    const backups = await pool.query(
      `select id, status, message, completed_at
       from backup_files
       where id in ('BACKUP-STALE-RUNNING', 'BACKUP-FRESH-RUNNING')
       order by id`,
    )
    expect(backups.rows).toEqual([
      expect.objectContaining({ id: 'BACKUP-FRESH-RUNNING', status: 'running', message: null, completed_at: null }),
      expect.objectContaining({ id: 'BACKUP-STALE-RUNNING', status: 'failed', message: STALE_RUNNING_BACKUP_FAILURE_MESSAGE, completed_at: expect.any(Date) }),
    ])
    const recoveryAudit = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'backup_interrupted' and object_id = 'BACKUP-STALE-RUNNING'`,
    )
    expect(recoveryAudit.rows).toEqual([expect.objectContaining({
      action_type: 'backup_interrupted',
      object_type: 'backup',
      object_id: 'BACKUP-STALE-RUNNING',
      new_value: { backupType: 'manual', status: 'failed' },
    })])
  })

  it('allows only one concurrent restore start to proceed', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)

    const originalQuery = pool.query.bind(pool)
    const waiters: Array<() => void> = []
    let gateTimer: NodeJS.Timeout | null = null
    const releaseGate = () => {
      if (gateTimer) {
        clearTimeout(gateTimer)
        gateTimer = null
      }
      waiters.splice(0).forEach((resolve) => resolve())
    }
    const waitAtRunningRestoreCheck = () => new Promise<void>((resolve) => {
      waiters.push(resolve)
      if (waiters.length >= 2) {
        releaseGate()
        return
      }
      gateTimer ??= setTimeout(releaseGate, 50)
    })
    pool.query = (async (text: string, values?: unknown[]) => {
      const normalized = text.replace(/\s+/g, ' ').trim()
      if (normalized === "select 1 from restore_jobs where status = 'running' limit 1") {
        await waitAtRunningRestoreCheck()
      }
      return originalQuery(text, values)
    }) as typeof pool.query

    try {
      const responses = await Promise.all([
        agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }),
        agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }),
      ])
      expect(responses.map((response) => response.status).sort()).toEqual([200, 503])
      expect(responses.find((response) => response.status === 503)?.body.message).toBe('系统正在恢复备份，请稍后再试')

      const restoreJobs = await pool.query<{ count: string }>(
        "select count(*)::text as count from restore_jobs where backup_file_id = $1",
        [backup.body.row.id],
      )
      expect(restoreJobs.rows[0]?.count).toBe('1')
    } finally {
      pool.query = originalQuery as typeof pool.query
      releaseGate()
    }
  })

  it('rejects a restore when its Folio identity set differs from the current protected bindings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    await pool.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,status) values('BIND-BACKUP','products','SKU-001','folio-sku-1','{}'::jsonb,'{}'::jsonb,'active')")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '备份中的 Folio 资料身份与当前资料不一致，请先在资料中心核对后再恢复' })
  })

  it('backs up and restores pinned business evidence and refuses older backups that would discard it', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const refs = [{ sourceTable: 'warehouses', sourceRecordId: 'WH-001', revisions: [{ recordId: 'QA-LOCATION', kind: 'locations', version: 1 }] }]
    await pool.query('insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)', ['QA-PIN-BACKUP', 'inventory_snapshots', 'QA-INVENTORY', JSON.stringify(refs), JSON.stringify({ warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' }), 'USER-ADMIN'])
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as { tables: Record<string, unknown[]> }
    expect(payload.tables.folio_business_snapshots).toEqual([expect.objectContaining({ references: refs, fields: { warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' } })])
    await pool.query('update folio_business_snapshots set fields=$1::jsonb where id=$2', [JSON.stringify({ warehouseName: 'QA 后来选用' }), 'QA-PIN-BACKUP'])
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query('select "references",fields from folio_business_snapshots where id=$1', ['QA-PIN-BACKUP'])).rows[0]).toEqual({ references: refs, fields: { warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' } })
    delete payload.tables.folio_business_snapshots
    const legacy = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'before-business-versions.json').expect(201)
    await agent.post(`/api/backups/${legacy.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '此备份没有业务资料版本记录，不能覆盖已有历史引用' })
    expect((await pool.query('select fields from folio_business_snapshots where id=$1', ['QA-PIN-BACKUP'])).rows[0].fields).toMatchObject({ warehouseName: 'QA 当时仓库' })
  })

  it('rejects an orphaned Folio availability source and never re-enables an archived source from a backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query("insert into folio_source_availability(source_table,source_id,availability) values('products','SKU-001','available')")
    const backup = await agent.post('/api/backups').send({}).expect(201)
    await pool.query("update folio_source_availability set availability='archived' where source_table='products' and source_id='SKU-001'")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query("select availability from folio_source_availability where source_table='products' and source_id='SKU-001'")).rows[0]).toMatchObject({ availability: 'archived' })
    await pool.query("insert into folio_source_availability(source_table,source_id,availability) values('products','missing-source','archived')")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '备份缺少当前 Folio 受管来源资料，请先在资料中心核对后再恢复' })
  })
})
