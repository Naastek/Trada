import crypto from 'node:crypto'
import type { QueryResult, QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { HttpError } from '../../shared/errors.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../../shared/types.js'
import {
  createBackup,
  createPostgresAutomaticBackupLock,
  runAutomaticBackupCycle,
  type BackupFileIo,
} from './backupService.js'

function result<T extends QueryResultRow>(rows: T[] = [], rowCount = rows.length): QueryResult<T> {
  return { rows, rowCount, command: '', oid: 0, fields: [] } as QueryResult<T>
}

function transactionalDatabase(options: {
  committedReleaseEvidenceError?: Error
  completionBeginError?: Error
  completionCommitError?: Error
  completionReleaseErrors?: Array<Error | undefined>
  snapshotReleaseEvidenceError?: Error
  snapshotReleaseErrors?: Array<Error | undefined>
} = {}) {
  const directQueries: string[] = []
  const connectionEvents: string[][] = []
  const connectionValues: unknown[][][] = []
  const releaseArguments: unknown[][] = []
  let connectionIndex = 0
  const pool: TransactionCapable = {
    async query<T extends QueryResultRow = QueryResultRow>(text: string) {
      directQueries.push(text.replace(/\s+/g, ' ').trim())
      return result<T>()
    },
    async connect() {
      const index = connectionIndex++
      const events: string[] = []
      const valuesSeen: unknown[][] = []
      const releases: unknown[] = []
      const configuredReleaseErrors = index === 0
        ? [...(options.snapshotReleaseErrors ?? [])]
        : index === 1
          ? [...(options.completionReleaseErrors ?? [])]
          : []
      connectionEvents.push(events)
      connectionValues.push(valuesSeen)
      releaseArguments.push(releases)
      const client: TransactionClient = {
        async query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) {
          const normalized = text.replace(/\s+/g, ' ').trim()
          events.push(normalized)
          valuesSeen.push(values ?? [])
          if (index === 1 && normalized === 'begin' && options.completionBeginError) {
            throw options.completionBeginError
          }
          if (index === 1 && normalized === 'commit' && options.completionCommitError) {
            throw options.completionCommitError
          }
          if (
            index === 1 &&
            normalized.startsWith('insert into alerts') &&
            values?.includes('备份快照已完成但数据库连接释放失败') &&
            options.snapshotReleaseEvidenceError
          ) {
            throw options.snapshotReleaseEvidenceError
          }
          if (
            index >= 2 &&
            normalized.startsWith('insert into alerts') &&
            options.committedReleaseEvidenceError
          ) {
            throw options.committedReleaseEvidenceError
          }
          return result<T>()
        },
        release(error?: unknown) {
          releases.push(error)
          const releaseError = configuredReleaseErrors.shift()
          if (releaseError) throw releaseError
        },
      }
      return client
    },
  }
  return { connectionEvents, connectionValues, directQueries, pool, releaseArguments }
}

function queryableClient(queryImpl?: (text: string, values?: unknown[]) => Promise<unknown>) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    if (queryImpl) return queryImpl(text, values)
    return { rows: [], rowCount: text.trimStart().startsWith('update ') ? 1 : 0 }
  })
  const connect = vi.fn(async () => {
    throw new Error('A transaction client must not be treated as a pool')
  })
  const release = vi.fn()
  return {
    client: { query, connect, release } as unknown as Queryable,
    connect,
    query,
    release,
  }
}

function descriptorIo() {
  let publishedBody = ''
  let verifiedInput: Parameters<NonNullable<BackupFileIo['readVerifiedFile']>>[0] | undefined
  const io: BackupFileIo = {
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
    stat: vi.fn(async () => { throw new Error('Production creation must not path-stat a published artifact') }),
    unlink: vi.fn(async () => { throw new Error('Production cleanup must not path-unlink a published artifact') }),
    writePrivateFileAtomic: vi.fn(async (_filePath, contents) => {
      publishedBody = typeof contents === 'string' ? contents : Buffer.from(contents).toString('utf8')
    }),
    readVerifiedFile: vi.fn(async (input) => {
      verifiedInput = input
      return publishedBody
    }),
    deleteVerifiedFile: vi.fn(async () => 'deleted'),
  }
  return {
    io,
    publishedBody: () => publishedBody,
    verifiedInput: () => verifiedInput,
  }
}

describe('backup creation file safety', () => {
  it('uses known bytes and descriptor verification without treating a PoolClient as a pool', async () => {
    const database = queryableClient()
    const files = descriptorIo()

    const backup = await createBackup(database.client, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    })

    const body = files.publishedBody()
    const expectedSize = Buffer.byteLength(body)
    const expectedChecksum = crypto.createHash('sha256').update(body).digest('hex')
    expect(files.verifiedInput()).toEqual({
      directory: '/private/backups',
      fileName: backup.fileName,
      filePath: backup.filePath,
      expectedChecksum,
      expectedSize,
    })
    expect(backup).toMatchObject({ fileSizeBytes: expectedSize, checksum: expectedChecksum })
    expect(files.io.stat).not.toHaveBeenCalled()
    expect(files.io.unlink).not.toHaveBeenCalled()
    expect(database.connect).not.toHaveBeenCalled()
    expect(database.release).not.toHaveBeenCalled()
  })

  it('records P1 evidence for a committed snapshot client release failure before completing the backup', async () => {
    const releaseError = new Error('snapshot client release failed')
    const poisonError = new Error('snapshot client poison failed')
    const database = transactionalDatabase({ snapshotReleaseErrors: [releaseError, poisonError] })
    const files = descriptorIo()

    await expect(createBackup(database.pool, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    })).resolves.toMatchObject({ status: 'completed' })

    expect(database.releaseArguments[0]).toEqual([undefined, releaseError])
    expect(JSON.stringify(database.connectionValues)).toContain('备份快照已完成但数据库连接释放失败')
    expect(JSON.stringify(database.connectionValues)).toContain('backup_snapshot_client_release_failed')
  })

  it('finalizes a snapshot release-evidence failure as a failed manual backup without overall committed semantics', async () => {
    const releaseError = new Error('snapshot client release failed')
    const evidenceError = new Error('snapshot release P1 evidence failed')
    const database = transactionalDatabase({
      snapshotReleaseErrors: [releaseError],
      snapshotReleaseEvidenceError: evidenceError,
    })
    const files = descriptorIo()

    const caught = await createBackup(database.pool, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(Error)
    expect(caught).not.toMatchObject({
      details: expect.objectContaining({ committed: true }),
    })
    expect(files.io.writePrivateFileAtomic).not.toHaveBeenCalled()
    expect(files.io.deleteVerifiedFile).not.toHaveBeenCalled()
    expect(database.connectionEvents.flat().join('\n')).toContain("set status = 'failed'")
    expect((caught as Error & { cause?: unknown }).cause).toBeInstanceOf(AggregateError)
    expect((caught as Error & { cause: AggregateError }).cause.errors).toEqual([
      releaseError,
      evidenceError,
    ])
  })

  it('marks an automatic backup failed and writes its P1 when snapshot release evidence is incomplete', async () => {
    const releaseError = new Error('automatic snapshot client release failed')
    const evidenceError = new Error('automatic snapshot release P1 failed')
    const database = transactionalDatabase({
      snapshotReleaseErrors: [releaseError],
      snapshotReleaseEvidenceError: evidenceError,
    })
    const files = descriptorIo()

    const caught = await createBackup(database.pool, undefined, 'automatic', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(Error)
    expect(caught).not.toMatchObject({
      details: expect.objectContaining({ committed: true }),
    })
    expect(files.io.writePrivateFileAtomic).not.toHaveBeenCalled()
    expect(database.connectionEvents.flat().join('\n')).toContain("set status = 'failed'")
    expect(JSON.stringify(database.connectionValues)).toContain('自动备份失败')
    expect(JSON.stringify(database.connectionValues)).toContain('automatic_backup_failed')
  })

  it('uses verified deletion and preserves the primary database error when cleanup also fails', async () => {
    const primary = new Error('simulated completed-metadata failure')
    const cleanup = new Error('simulated verified-delete failure')
    const database = queryableClient(async (text) => {
      if (text.includes('set file_size_bytes')) throw primary
      return { rows: [], rowCount: text.trimStart().startsWith('update ') ? 1 : 0 }
    })
    const files = descriptorIo()
    vi.mocked(files.io.deleteVerifiedFile!).mockRejectedValueOnce(cleanup)

    const error = await createBackup(database.client, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors[0]).toBe(primary)
    expect((error as AggregateError).errors).toContain(cleanup)
    expect(files.io.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(files.io.unlink).not.toHaveBeenCalled()
  })

  it('records P1 warning evidence when failed-backup deletion has uncertain durability', async () => {
    const primary = new Error('simulated completion metadata failure')
    const database = queryableClient(async (text) => {
      if (text.includes('set file_size_bytes')) throw primary
      return { rows: [], rowCount: text.trimStart().startsWith('update ') ? 1 : 0 }
    })
    const files = descriptorIo()
    vi.mocked(files.io.deleteVerifiedFile!).mockResolvedValueOnce('deleted_with_durability_warning')

    await expect(createBackup(database.client, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    })).rejects.toBe(primary)

    expect(JSON.stringify(database.query.mock.calls)).toContain('备份文件删除持久化确认失败')
    expect(JSON.stringify(database.query.mock.calls)).toContain('backup_artifact_delete_durability_warning')
  })

  it('returns stable P1 evidence when the original failed-backup inode was deleted but its path identity is uncertain', async () => {
    const primary = new Error('simulated completion metadata failure')
    const database = queryableClient(async (text) => {
      if (text.includes('set file_size_bytes')) throw primary
      return { rows: [], rowCount: text.trimStart().startsWith('update ') ? 1 : 0 }
    })
    const files = descriptorIo()
    vi.mocked(files.io.deleteVerifiedFile!).mockResolvedValueOnce('post_delete_identity_uncertain')

    const caught = await createBackup(database.client, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((error: unknown) => error)

    expect(caught).toMatchObject({
      status: 500,
      message: '备份原文件已删除，但原路径身份状态不确定，请勿重试',
      details: {
        code: 'STOKA_BACKUP_ARTIFACT_CLEANUP_IDENTITY_UNCERTAIN',
        committed: false,
        retryable: false,
      },
    })
    expect(files.io.deleteVerifiedFile).toHaveBeenCalledTimes(1)
    expect(files.io.unlink).not.toHaveBeenCalled()
    expect(JSON.stringify(database.query.mock.calls)).toContain('备份原文件已删除但原路径身份状态不确定')
    expect(JSON.stringify(database.query.mock.calls)).toContain('backup_artifact_cleanup_identity_uncertain')
    expect(JSON.stringify(database.query.mock.calls)).toContain('artifact_post_delete_path_identity')
    expect(JSON.stringify(database.query.mock.calls)).toContain("set status = 'failed'")
  })

  it('does not rollback, delete, or mark failed when completion commit outcome is unknown', async () => {
    const commitError = new Error('completion commit response lost')
    const database = transactionalDatabase({ completionCommitError: commitError })
    const files = descriptorIo()

    const caught = await createBackup(database.pool, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(HttpError)
    expect(caught).toMatchObject({
      status: 500,
      message: '备份提交结果状态不确定，请勿重复创建备份，请刷新页面确认',
      details: { code: 'STOKA_BACKUP_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    })
    expect(database.connectionEvents[1]).toEqual([
      'begin',
      expect.stringContaining('set file_size_bytes'),
      expect.stringContaining('insert into operation_logs'),
      'commit',
    ])
    expect(database.connectionEvents[1]).not.toContain('rollback')
    expect(database.releaseArguments[1]).toEqual([commitError])
    expect(files.io.deleteVerifiedFile).not.toHaveBeenCalled()
    expect(database.directQueries.join('\n')).not.toContain("set status = 'failed'")
    expect(JSON.stringify(database.connectionValues)).toContain('备份提交结果状态不确定')
  })

  it('keeps a completed backup successful after client release failure', async () => {
    const releaseError = new Error('completed client release failed')
    const poisonError = new Error('completed client poison failed')
    const database = transactionalDatabase({ completionReleaseErrors: [releaseError, poisonError] })
    const files = descriptorIo()

    await expect(createBackup(database.pool, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    })).resolves.toMatchObject({ status: 'completed' })

    expect(database.releaseArguments[1]).toEqual([undefined, releaseError])
    expect(files.io.deleteVerifiedFile).not.toHaveBeenCalled()
    expect(database.directQueries.join('\n')).not.toContain("set status = 'failed'")
    expect(JSON.stringify(database.connectionValues)).toContain('备份完成但数据库连接释放失败')
  })

  it('surfaces committed evidence uncertainty without deleting or marking the completed backup failed', async () => {
    const releaseError = new Error('completed client release failed')
    const evidenceError = new Error('completed release P1 evidence failed')
    const database = transactionalDatabase({
      committedReleaseEvidenceError: evidenceError,
      completionReleaseErrors: [releaseError],
    })
    const files = descriptorIo()

    const caught = await createBackup(database.pool, 'USER-1', 'manual', {
      directory: '/private/backups',
      io: files.io,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
    }).catch((error: unknown) => error)

    expect(caught).toMatchObject({
      status: 500,
      details: {
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })
    expect(files.io.deleteVerifiedFile).not.toHaveBeenCalled()
    expect(database.directQueries.join('\n')).not.toContain("set status = 'failed'")
    expect(database.connectionEvents.flat().join('\n')).not.toContain("set status = 'failed'")
  })

  it('propagates a pre-running-row automatic backup failure and aggregates lease release failure', async () => {
    const creationError = new Error('running row insert failed')
    const releaseError = new Error('automatic lease release failed')
    const queries: string[] = []
    const pool: Queryable = {
      async query<T extends QueryResultRow = QueryResultRow>(text: string) {
        const normalized = text.replace(/\s+/g, ' ').trim()
        queries.push(normalized)
        if (normalized.startsWith('insert into backup_files')) throw creationError
        return result<T>()
      },
    }

    const caught = await runAutomaticBackupCycle(pool, {
      directory: '/virtual',
      io: descriptorIo().io,
      retentionDays: 30,
      lock: {
        async tryAcquire() {
          return { async release() { throw releaseError } }
        },
      },
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as AggregateError).errors).toEqual([creationError, releaseError])
    expect(queries.some((query) => query.startsWith('insert into alerts'))).toBe(true)
    expect(queries.some((query) => query.includes("where backup_type = 'automatic'"))).toBe(false)
  })

  it('persists P1 evidence when a completed automatic cycle cannot release its outer lease', async () => {
    const releaseError = new Error('automatic outer lease release failed')
    const database = queryableClient()
    const files = descriptorIo()

    await expect(runAutomaticBackupCycle(database.client, {
      directory: '/private/backups',
      io: files.io,
      retentionDays: 30,
      lock: {
        async tryAcquire() {
          return { async release() { throw releaseError } }
        },
      },
    })).rejects.toBe(releaseError)

    expect(JSON.stringify(database.query.mock.calls)).toContain('自动备份已完成但外层调度锁释放失败')
    expect(JSON.stringify(database.query.mock.calls)).toContain('automatic_backup_outer_lease_release_failed')
  })

  it('surfaces stable committed semantics when automatic outer-lease P1 evidence fails', async () => {
    const releaseError = new Error('automatic outer lease release failed')
    const evidenceError = new Error('automatic outer lease P1 evidence failed')
    const database = queryableClient(async (text, values) => {
      if (
        text.includes('insert into alerts') &&
        values?.includes('自动备份已完成但外层调度锁释放失败')
      ) {
        throw evidenceError
      }
      return { rows: [], rowCount: text.trimStart().startsWith('update ') ? 1 : 0 }
    })

    await expect(runAutomaticBackupCycle(database.client, {
      directory: '/private/backups',
      io: descriptorIo().io,
      retentionDays: 30,
      lock: {
        async tryAcquire() {
          return { async release() { throw releaseError } }
        },
      },
    })).rejects.toMatchObject({
      status: 500,
      details: {
        code: 'STOKA_COMMITTED_RELEASE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    })
  })

  it.each(['acquire', 'unlock'] as const)(
    'preserves the advisory %s error when poisoning the client also fails',
    async (stage) => {
      const primary = new Error(`${stage} query failed`)
      const poison = new Error(`${stage} poison failed`)
      const releaseArguments: unknown[] = []
      const client: TransactionClient = {
        async query<T extends QueryResultRow = QueryResultRow>(text: string) {
          if (text.includes('pg_try_advisory_lock')) {
            if (stage === 'acquire') throw primary
            return result<T>([{ acquired: true } as T], 1)
          }
          if (text.includes('pg_advisory_unlock')) throw primary
          throw new Error(`Unexpected lock query: ${text}`)
        },
        release(error?: unknown) {
          releaseArguments.push(error)
          throw poison
        },
      }
      const pool: TransactionCapable = {
        query: async () => { throw new Error('pool query must not be used') },
        connect: async () => client,
      }
      const lock = createPostgresAutomaticBackupLock(pool)

      const caught = stage === 'acquire'
        ? await lock.tryAcquire().catch((error: unknown) => error)
        : await lock.tryAcquire().then((lease) => lease?.release()).catch((error: unknown) => error)

      expect(caught).toBeInstanceOf(AggregateError)
      expect((caught as AggregateError).errors).toEqual([primary, poison])
      expect(releaseArguments).toEqual([primary])
    },
  )

  it.each(['not-acquired', 'successful-unlock'] as const)(
    'poisons and aggregates the advisory client when %s healthy release also fails',
    async (stage) => {
      const releaseFailure = new Error(`${stage} healthy release failed`)
      const poisonFailure = new Error(`${stage} poison release failed`)
      const releaseArguments: unknown[] = []
      const client: TransactionClient = {
        async query<T extends QueryResultRow = QueryResultRow>(text: string) {
          if (text.includes('pg_try_advisory_lock')) {
            return result<T>([{ acquired: stage === 'successful-unlock' } as T], 1)
          }
          if (text.includes('pg_advisory_unlock')) {
            return result<T>([{ released: true } as T], 1)
          }
          throw new Error(`Unexpected advisory query: ${text}`)
        },
        release(error?: unknown) {
          releaseArguments.push(error)
          if (error === undefined) throw releaseFailure
          throw poisonFailure
        },
      }
      const pool: TransactionCapable = {
        query: async () => { throw new Error('pool query must not be used') },
        connect: async () => client,
      }
      const lock = createPostgresAutomaticBackupLock(pool)

      const caught = stage === 'not-acquired'
        ? await lock.tryAcquire().catch((error: unknown) => error)
        : await lock.tryAcquire().then((lease) => lease?.release()).catch((error: unknown) => error)

      expect(caught).toBeInstanceOf(AggregateError)
      expect((caught as AggregateError).errors).toEqual([releaseFailure, poisonFailure])
      expect(releaseArguments).toEqual([undefined, releaseFailure])
    },
  )

  it('propagates automatic backup cleanup or evidence incompleteness instead of treating it as recorded failure', async () => {
    const creationError = new Error('automatic file write failed')
    const evidenceError = new Error('automatic failed-row evidence failed')
    const queries: string[] = []
    const pool: Queryable = {
      async query<T extends QueryResultRow = QueryResultRow>(text: string) {
        const normalized = text.replace(/\s+/g, ' ').trim()
        queries.push(normalized)
        if (normalized.includes("set status = 'failed'")) throw evidenceError
        return result<T>()
      },
    }
    const files = descriptorIo()
    vi.mocked(files.io.writePrivateFileAtomic!).mockRejectedValueOnce(creationError)

    const caught = await runAutomaticBackupCycle(pool, {
      directory: '/virtual',
      io: files.io,
      retentionDays: 30,
      lock: {
        async tryAcquire() {
          return { async release() {} }
        },
      },
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as AggregateError).errors).toEqual([creationError, evidenceError])
    expect(queries.some((query) => query.includes("where backup_type = 'automatic'"))).toBe(false)
    expect(queries.some((query) => query.startsWith('insert into alerts'))).toBe(true)
  })

  it('propagates automatic backup completion outcome unknown without running retention cleanup', async () => {
    const commitError = new Error('automatic completion commit response lost')
    const database = transactionalDatabase({ completionCommitError: commitError })
    const files = descriptorIo()

    const caught = await runAutomaticBackupCycle(database.pool, {
      directory: '/private/backups',
      io: files.io,
      retentionDays: 30,
      lock: {
        async tryAcquire() {
          return { async release() {} }
        },
      },
    }).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(HttpError)
    expect(caught).toMatchObject({
      details: { code: 'STOKA_BACKUP_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    })
    expect(database.directQueries.join('\n')).not.toContain("where backup_type = 'automatic'")
    expect(files.io.deleteVerifiedFile).not.toHaveBeenCalled()
  })
})
