// @vitest-environment node
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { createBackupFixtureProduct, createBusinessBackupTables, loginAdmin, registerBackupTestFixture } from './backupTestFixture'
import { injectImportedBackupInsertFailure, injectImportedBackupReleaseEvidenceFailure } from './backupTestFaultFixtures'

const { createApp } = registerBackupTestFixture()

describe('backup api', () => {
  const businessBackupTables = createBusinessBackupTables()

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
    await request(restartedApp).get('/api/health').set('Cookie', oldCookie).expect(200, { status: 'ok', app: 'stoka', runtimeEnabled: true, ok: true })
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
})
