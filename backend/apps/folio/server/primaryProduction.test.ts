import { once } from 'node:events'
import type { Server } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeFields } from './catalog.js'
import { createPrimaryRuntime } from './primaryRuntime.js'
import { prepareProjectionService } from './projectionService.js'
import { createRepository } from './repository.js'
import { primaryBackupFixture } from './tests/fixtures/primary.js'
import { createSyntheticProjectionConsumer } from '../scripts/fixtures/readModel.js'

const owned: Array<{ root: string; runtime: ReturnType<typeof createPrimaryRuntime>; server?: Server; release: () => void }> = []
afterEach(async () => {
  for (const context of owned.splice(0)) {
    context.release()
    if (context.server) await new Promise<void>((resolve, reject) => context.server!.close(error => error ? reject(error) : resolve()))
    await context.runtime.stop()
    rmSync(context.root, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

function setup(pauseFirstFields = false, primaryBackupInitialized = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'folio-primary-production-')))
  const releasePath = join(root, 'release'); mkdirSync(releasePath)
  const startup = { journalPath: join(root, 'journal.json'), releasePath, sqlitePath: join(root, 'primary.sqlite'), commit: 'a'.repeat(40), sourceIdentity: 'b'.repeat(64), runtimeMode: 'primary' as const, probeToken: 'synthetic-primary-probe-'.repeat(3) }
  writeFileSync(join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit: startup.commit, dirty: false } }))
  const journal = { schemaVersion: 1, ...startup, primaryBackupInitialized, backupDigest: 'c'.repeat(64), phase: 'validating', history: [{ phase: 'prepared' }, { phase: 'initializing' }, { phase: 'validating' }] }
  writeFileSync(startup.journalPath, JSON.stringify(journal), { mode: 0o600 })
  const backup = primaryBackupFixture()
  const consumer = createSyntheticProjectionConsumer()
  const initial = createRepository(startup.sqlitePath, { primary: true })
  const group = initial.createRecord({ kind: 'groups', fields: normalizeFields('groups', { 集团名称: '已许可集团', 往来角色: ['客户'], 资料状态: '使用中' }), actorAuthUserId: 'synthetic-admin' })
  initial.registerSourceMapping({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'qa-customer', kind: 'groups', recordId: group.id, externalId: null, actorAuthUserId: 'synthetic-admin' })
  const projection = prepareProjectionService(startup.sqlitePath, initial, consumer.config, consumer.fetcher)
  projection.registerBaseline({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'qa-customer', fields: { name: 'QA 集团' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } } })
  projection.close(); initial.close()
  let release!: () => void; let reached!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const firstFields = new Promise<void>(resolve => { reached = resolve })
  let paused = false; let revoked = false
  const revokedBackupWrites: string[] = []; const revokedConsumerWrites: string[] = []
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input)); const method = init.method ?? 'GET'
    if (url.origin === 'https://open.feishu.cn') {
      if (revoked && method !== 'GET' && !url.pathname.endsWith('tenant_access_token/internal')) revokedBackupWrites.push(`${method} ${url.pathname}`)
      const response = await backup.fetcher(input, init)
      if (pauseFirstFields && !paused && method === 'GET' && url.pathname.endsWith('/fields')) { paused = true; reached(); await waiting }
      return response
    }
    if (revoked && method !== 'GET') revokedConsumerWrites.push(`${method} ${url.pathname}`)
    return consumer.fetcher(input, init)
  }
  vi.stubEnv('NODE_ENV', 'production')
  const runtime = createPrimaryRuntime({ sqlitePath: startup.sqlitePath, startup, config: backup.config, projectionConfig: consumer.config, paused: false, intervalMs: 60_000, fetcher,
    auth: { authOverride: { authUserId: 'synthetic-admin', username: 'synthetic-admin', displayName: 'Synthetic admin', isPlatformAdmin: true, canEdit: true } } })
  const context = { root, runtime, server: undefined as Server | undefined, release }; owned.push(context)
  return { context, runtime, backup, consumer, group, startup, firstFields, release, revokedBackupWrites, revokedConsumerWrites, revoke() {
    journal.phase = 'recovery-required'; journal.history.push({ phase: journal.phase })
    writeFileSync(startup.journalPath, JSON.stringify(journal), { mode: 0o600 }); revoked = true
  } }
}

it('runs a licensed production primary runtime and reports readiness only to the authenticated internal probe', async () => {
  const f = setup()
  f.context.server = f.runtime.app.listen(0, '127.0.0.1'); await once(f.context.server, 'listening')
  await request(f.context.server).get('/internal/read-model/status').expect(401)
  expect((await request(f.context.server).get('/internal/read-model/status').set('x-trada-internal-token', f.startup.probeToken).expect(200)).body.ready).toBe(false)
  await f.runtime.service.run()
  expect(f.consumer.state.fields.name).toBe('已许可集团')
  expect(f.backup.records.get('groups')).toHaveLength(1)
  expect(f.backup.records.get('groups')![0].fields['Folio ID']).toBe(f.group.id)
  expect((await request(f.context.server).get('/internal/read-model/status').set('x-trada-internal-token', f.startup.probeToken).expect(200)).body).toMatchObject({ mode: 'primary', ready: true, deliveries: 2 })
})

it('stops backup and consumer writes after a permit is revoked during an in-flight schema read', async () => {
  const f = setup(true)
  const running = f.runtime.service.run()
  await f.firstFields
  // The first projection already completed; make a new legitimate delta before
  // revocation so the subsequent projection would really write without a guard.
  const current = f.runtime.repository.getRecord('groups', f.group.id)
  f.runtime.repository.updateRecord({ kind: 'groups', id: current.id, expectedVersion: current.version, fields: { ...current.fields, 集团名称: '撤销前保存的新名称' }, actorAuthUserId: 'synthetic-admin' })
  f.revoke(); f.release()
  await running
  await f.runtime.service.project()
  expect(f.revokedBackupWrites).toEqual([])
  expect(f.revokedConsumerWrites).toEqual([])
  expect(f.backup.records.get('groups')).toHaveLength(0)
  expect(f.consumer.state.fields.name).toBe('已许可集团')
})

it.each([false, true])('keeps first backup gating=%s while allowing initialized upgrades during background backup', async initialized => {
  const f = setup(true, initialized)
  f.context.server = f.runtime.app.listen(0, '127.0.0.1'); await once(f.context.server, 'listening')
  const running = f.runtime.service.run()
  await f.firstFields
  expect(f.runtime.service.status().running).toBe(true)
  const probe = () => request(f.context.server!).get('/internal/read-model/status').set('x-trada-internal-token', f.startup.probeToken).expect(200)
  expect((await probe()).body.ready).toBe(initialized)
  // A new unprojected edit must still hold the gate even on an initialized upgrade.
  const current = f.runtime.repository.getRecord('groups', f.group.id)
  f.runtime.repository.updateRecord({ kind: 'groups', id: current.id, expectedVersion: current.version, fields: { ...current.fields, 集团名称: '待投影的新名称' }, actorAuthUserId: 'synthetic-admin' })
  expect((await probe()).body.ready).toBe(false)
  f.release(); await running
  await f.runtime.service.project()
  expect((await probe()).body.ready).toBe(true)
})
