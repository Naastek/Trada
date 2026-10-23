// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Queryable, TransactionCapable } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'
import { createSnapshotCapableTestPool, createTestPool } from '../fixtures/testDb'
import { createBackupFixtureProduct, loginAdmin, registerBackupTestFixture } from './backupTestFixture'
import { injectRestoreRunLockBeginFailure, injectRestoreTransactionFailure, nestedErrorMessages } from './backupTestFaultFixtures'

const { createApp } = registerBackupTestFixture()

describe('backup api', () => {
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
})
