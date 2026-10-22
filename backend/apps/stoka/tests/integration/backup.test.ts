// @vitest-environment node
import crypto from 'node:crypto'
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { cleanupExpiredAutomaticBackups } from '../../server/modules/backup/backupService'
import type { Queryable, TransactionCapable } from '../../server/shared/types'
import { createSnapshotCapableTestPool, createTestPool } from '../fixtures/testDb'
import { loginAdmin, registerBackupTestFixture } from './backupTestFixture'
import { injectOperationLogFailure, injectPreRestoreBackupReleaseEvidenceFailure, injectRetentionPostCommitFailure, observeRetentionTransaction } from './backupTestFaultFixtures'

let testBackupDirectory = ''
const { createApp, cleanupBackupTestDirectory } = registerBackupTestFixture((directory) => {
  testBackupDirectory = directory
})

describe('backup api', () => {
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
})
