// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../server/shared/types'
import { createSnapshotCapableTestPool, createTestPool } from '../fixtures/testDb'
import { loginAdmin, registerBackupTestFixture } from './backupTestFixture'
import { injectAlertEvidenceFailures, injectCommittedRestoreRunLockFailure, injectFailedRestoreRunLockTeardown, injectRestoreAndFailureEvidenceFailures, injectRestoreBusinessCommitFailure, injectRestoreBusinessReleaseFailure, nestedErrorMessages } from './backupTestFaultFixtures'

const { createApp } = registerBackupTestFixture()

describe('backup api', () => {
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
})
