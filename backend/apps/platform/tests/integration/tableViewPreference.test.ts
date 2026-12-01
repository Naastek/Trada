import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../../server/createApp'
import { migratePlatformDatabase } from '../../server/db/migrate'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import {
  TABLE_VIEW_LIMITS,
  TABLE_VIEW_SCHEMA_VERSION,
  type TableViewTableState,
} from '../../server/db/tableViewPreference'
import { createTestServerRegistry } from '../fixtures/testServer'

const baseRoute = '/api/auth/preferences/table-views'
const servers = createTestServerRegistry()
let directory: string
let repository: PlatformRepository
let server: Awaited<ReturnType<typeof servers.listen>>
let accountA: string
let accountB: string
let cookieA: string
let cookieB: string

const expectedHeader = 'X-Trada-Expected-Account'
const revisionHeader = 'X-Trada-Table-View-Revision'

function tableViewList(cookie: string, expectedAccount: string) {
  return request(server).get(baseRoute).set('Cookie', cookie).set(expectedHeader, expectedAccount)
}

function tableViewGet(cookie: string, expectedAccount: string, tableId: string) {
  return request(server).get(`${baseRoute}/${encodeURIComponent(tableId)}`).set('Cookie', cookie).set(expectedHeader, expectedAccount)
}

function tableViewPut(cookie: string, expectedAccount: string, tableId: string, revision = 0) {
  return request(server)
    .put(`${baseRoute}/${encodeURIComponent(tableId)}`)
    .set('Cookie', cookie)
    .set(expectedHeader, expectedAccount)
    .set(revisionHeader, String(revision))
}

function tableViewDelete(cookie: string, expectedAccount: string, tableId: string, revision: number) {
  return request(server)
    .delete(`${baseRoute}/${encodeURIComponent(tableId)}`)
    .set('Cookie', cookie)
    .set(expectedHeader, expectedAccount)
    .set(revisionHeader, String(revision))
}

function sampleState(overrides: Partial<TableViewTableState> = {}): TableViewTableState {
  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    activeViewId: 'view-urgent',
    views: [
      {
        id: 'view-urgent',
        name: '待处理合同',
        config: {
          search: '黄油',
          filterConjunction: 'and',
          filters: [
            { id: 'f1', field: 'status', operator: 'in', value: ['pending', 'review'] },
            { id: 'f2', field: 'amount', operator: 'gte', value: 1000 },
          ],
          sorts: [{ field: 'updatedAt', direction: 'desc' }],
          groupBy: ['customerName'],
          frozenColumns: ['contractNo', 'customerName'],
          frozenCount: 2,
          columnConfig: {
            order: ['contractNo', 'customerName', 'status', 'amount'],
            hidden: ['internalNote'],
            pinned: ['contractNo'],
            widths: { contractNo: 180, customerName: 240 },
            columns: {
              contractNo: { visible: true, pinned: true, pixelWidth: 180 },
              internalNote: { visible: false },
            },
          },
          density: 'compact',
        },
        isDefault: true,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
    ],
    workingConfig: {
      search: '黄油',
      frozenCount: 2,
    },
    ...overrides,
  }
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'platform-table-view-preference-'))
  repository = createRepository({ sqlitePath: join(directory, 'platform.sqlite') })
  accountA = repository.createAccount({ username: 'tv-a', passwordHash: 'unused-fixture', isPlatformAdmin: true }).id
  accountB = repository.createAccount({ username: 'tv-b', passwordHash: 'unused-fixture' }).id
  cookieA = `passauth_session=${repository.createSession(accountA)}`
  cookieB = `passauth_session=${repository.createSession(accountB)}`
  server = await servers.listen(createApp(repository))
})

afterEach(async () => {
  await servers.closeAll()
  repository.close()
  await rm(directory, { recursive: true, force: true })
})

describe('own table view preferences', () => {
  it('defaults to empty state, isolates per account and per table, lists summaries, and supports reset delete', async () => {
    const emptyA = await tableViewGet(cookieA, accountA, 'pacta.contracts_orders').expect(200)
    expect(emptyA.headers['cache-control']).toBe('no-store')
    expect(emptyA.body).toEqual({
      tableId: 'pacta.contracts_orders',
      schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
      state: { schemaVersion: TABLE_VIEW_SCHEMA_VERSION, activeViewId: null, views: [] },
      revision: 0,
      updatedAt: null,
    })

    const stateB = sampleState()
    const savedB = await tableViewPut(cookieB, accountB, 'pacta.contracts_orders', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: stateB })
      .expect(200)
    expect(savedB.headers['cache-control']).toBe('no-store')
    expect(savedB.body.revision).toBe(1)
    expect(savedB.body.tableId).toBe('pacta.contracts_orders')
    expect(savedB.body.state).toEqual(stateB)
    expect(typeof savedB.body.updatedAt).toBe('string')

    // Account A remains completely unaffected
    expect((await tableViewGet(cookieA, accountA, 'pacta.contracts_orders').expect(200)).body.revision).toBe(0)

    // Account B saves a second table independently
    const secondState: TableViewTableState = {
      schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
      activeViewId: null,
      views: [],
      workingConfig: { sorts: [{ field: 'sku', direction: 'asc' }] },
    }
    const savedSecond = await tableViewPut(cookieB, accountB, 'stoka.supply_demand', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: secondState })
      .expect(200)
    expect(savedSecond.body.revision).toBe(1)

    const listedB = await tableViewList(cookieB, accountB).expect(200)
    expect(listedB.headers['cache-control']).toBe('no-store')
    expect(listedB.body.items).toHaveLength(2)
    expect(listedB.body.items.map((item: { tableId: string }) => item.tableId).sort()).toEqual([
      'pacta.contracts_orders',
      'stoka.supply_demand',
    ])

    // Delete/reset with matching revision advances revision monotonically (tombstone) and clears state
    const deleted = await tableViewDelete(cookieB, accountB, 'pacta.contracts_orders', 1).expect(200)
    expect(deleted.body).toMatchObject({
      tableId: 'pacta.contracts_orders',
      schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
      state: { schemaVersion: TABLE_VIEW_SCHEMA_VERSION, activeViewId: null, views: [] },
      revision: 2,
    })
    expect(typeof deleted.body.updatedAt).toBe('string')
    expect((await tableViewList(cookieB, accountB).expect(200)).body.items).toHaveLength(1)
  })

  it('never reuses old revision numbers across delete and recreate (blocks stale tab PUT and DELETE with 409)', async () => {
    const initial = await tableViewPut(cookieA, accountA, 'pacta.contracts_orders', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'v1' } }) })
      .expect(200)
    expect(initial.body.revision).toBe(1)

    // Both Tab A and Tab B observed revision 1.
    // Tab A deletes (revision -> 2) and recreates (revision -> 3).
    const deleted = await tableViewDelete(cookieA, accountA, 'pacta.contracts_orders', 1).expect(200)
    expect(deleted.body.revision).toBe(2)

    const recreated = await tableViewPut(cookieA, accountA, 'pacta.contracts_orders', 2)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'recreated' } }) })
      .expect(200)
    expect(recreated.body.revision).toBe(3)

    // Stale Tab B still holding revision 1 must be rejected for BOTH PUT and DELETE
    const stalePut = await tableViewPut(cookieA, accountA, 'pacta.contracts_orders', 1)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'stale-overwrite' } }) })
      .expect(409)
    expect(stalePut.body.code).toBe('TABLE_VIEW_REVISION_CONFLICT')

    const staleDelete = await tableViewDelete(cookieA, accountA, 'pacta.contracts_orders', 1).expect(409)
    expect(staleDelete.body.code).toBe('TABLE_VIEW_REVISION_CONFLICT')

    // Recreated state remains intact at revision 3
    const latest = await tableViewGet(cookieA, accountA, 'pacta.contracts_orders').expect(200)
    expect(latest.body.revision).toBe(3)
    expect(latest.body.state.workingConfig?.search).toBe('recreated')
  })

  it('enforces optimistic concurrency per table and allows concurrent writes to different tables', async () => {
    const state1 = sampleState({ workingConfig: { search: 'v1' } })
    const state2 = sampleState({ workingConfig: { search: 'v2' } })

    const responses = await Promise.all([
      tableViewPut(cookieA, accountA, 'richer.deals', 0).send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: state1 }),
      tableViewPut(cookieA, accountA, 'richer.deals', 0).send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: state2 }),
    ])
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
    const conflict = responses.find(({ status }) => status === 409)!
    expect(conflict.body).toEqual({
      message: '表格视图已变化，请重新读取后再试',
      code: 'TABLE_VIEW_REVISION_CONFLICT',
    })
    expect(conflict.headers['cache-control']).toBe('no-store')

    // Stale delete also conflicts
    await tableViewDelete(cookieA, accountA, 'richer.deals', 0).expect(409)

    // Writing to a different table succeeds independently
    await tableViewPut(cookieA, accountA, 'folio.catalog.products', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: state2 })
      .expect(200)
  })

  it('rejects invalid payloads, oversized payloads, invalid headers/tableIds, anonymous and untrusted origins', async () => {
    const validBody = { schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState() }

    // Anonymous
    await request(server).get(`${baseRoute}/pacta.contracts`).expect(401)
    await request(server).put(`${baseRoute}/pacta.contracts`).send(validBody).expect(401)

    // Untrusted origin
    await tableViewPut(cookieA, accountA, 'pacta.contracts', 0)
      .set('Origin', 'https://untrusted.invalid')
      .send(validBody)
      .expect(403)

    // Missing / malformed expected account header
    await request(server).get(`${baseRoute}/pacta.contracts`).set('Cookie', cookieA).expect(400)
    await request(server).get(`${baseRoute}/pacta.contracts`).set('Cookie', cookieA).set(expectedHeader, [accountA, accountA]).expect(400)

    // Missing / malformed revision header
    await request(server).put(`${baseRoute}/pacta.contracts`).set('Cookie', cookieA).set(expectedHeader, accountA).send(validBody).expect(400)
    for (const badRevision of ['-1', '01', '1.5', 'abc', '9007199254740992']) {
      await request(server)
        .put(`${baseRoute}/pacta.contracts`)
        .set('Cookie', cookieA)
        .set(expectedHeader, accountA)
        .set(revisionHeader, badRevision)
        .send(validBody)
        .expect(400)
    }

    // Invalid tableId
    await tableViewGet(cookieA, accountA, 'bad table id!').expect(400)
    await tableViewGet(cookieA, accountA, 'x'.repeat(129)).expect(400)

    // Invalid bodies: wrong schemaVersion, extra top-level keys, dangling activeViewId, too many views
    for (const badBody of [
      { schemaVersion: 99, state: sampleState() },
      { schemaVersion: 1, state: sampleState(), accountId: accountB },
      { schemaVersion: 1, state: { schemaVersion: 1, activeViewId: 'missing', views: [] } },
      {
        schemaVersion: 1,
        state: {
          schemaVersion: 1,
          activeViewId: null,
          views: Array.from({ length: TABLE_VIEW_LIMITS.maxViewsPerTable + 1 }, (_, i) => ({
            id: `v-${i}`,
            name: `视图 ${i}`,
            config: {},
          })),
        },
      },
    ]) {
      await tableViewPut(cookieA, accountA, 'pacta.contracts', 0).send(badBody).expect(400)
    }

    // Oversized state payload (> 64KB) -> 413
    const hugeViews = Array.from({ length: 25 }, (_, viewIndex) => ({
      id: `v-${viewIndex}`,
      name: `超大视图-${viewIndex}`,
      config: {
        filters: Array.from({ length: 25 }, (_, filterIndex) => ({
          id: `f-${filterIndex}`,
          field: `col_${filterIndex}`,
          operator: 'in' as const,
          value: Array.from({ length: 10 }, (_, itemIndex) => `${'x'.repeat(100)}-${itemIndex}`),
        })),
      },
    }))
    const tooLarge = await tableViewPut(cookieA, accountA, 'pacta.contracts', 0)
      .send({
        schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
        state: { schemaVersion: TABLE_VIEW_SCHEMA_VERSION, activeViewId: null, views: hugeViews },
      })
      .expect(413)
    expect(tooLarge.body.code).toBe('TABLE_VIEW_PAYLOAD_TOO_LARGE')
  })

  it('rejects session identity mismatch without exposing or mutating the other account', async () => {
    await tableViewPut(cookieA, accountA, 'pacta.contracts', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'A-only' } }) })
      .expect(200)
    await tableViewPut(cookieB, accountB, 'pacta.contracts', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'B-secret' } }) })
      .expect(200)

    const staleGet = await tableViewGet(cookieB, accountA, 'pacta.contracts').expect(401)
    const stalePut = await tableViewPut(cookieB, accountA, 'pacta.contracts', 1)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'hijack' } }) })
      .expect(401)
    const staleDelete = await tableViewDelete(cookieB, accountA, 'pacta.contracts', 1).expect(401)

    for (const res of [staleGet, stalePut, staleDelete]) {
      expect(res.body).toEqual({ message: '登录身份已变化，请重新登录', code: 'SESSION_IDENTITY_CHANGED' })
      expect(res.headers['cache-control']).toBe('no-store')
      expect(JSON.stringify(res.body)).not.toContain('B-secret')
    }

    expect(repository.getTableViewPreference(accountB, 'pacta.contracts').state.workingConfig?.search).toBe('B-secret')
  })

  it('blocks readonly preview reads and writes even when preview header is supplied, and enforces account gates', async () => {
    await tableViewPut(cookieB, accountB, 'pacta.contracts', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'target-view' } }) })
      .expect(200)

    const started = await request(server)
      .post('/api/passauth/readonly-preview')
      .set('Cookie', cookieA)
      .send({ targetAccountId: accountB })
      .expect(200)
    const previewCookie = (started.headers['set-cookie'] as unknown as string[])
      .find((value) => value.startsWith('passauth_readonly_preview='))!
      .split(';')[0]
    const previewSession = `${cookieA}; ${previewCookie}`
    const previewInfo = await request(server)
      .get('/api/passauth/readonly-preview')
      .set('Cookie', previewSession)
      .expect(200)
    const previewId = previewInfo.body.context.id as string

    // Without preview header -> 403
    await tableViewGet(previewSession, accountA, 'pacta.contracts').expect(403)
    await tableViewList(previewSession, accountA).expect(403)
    await tableViewPut(previewSession, accountA, 'pacta.contracts', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState() })
      .expect(403)

    // Even WITH valid preview header and target account id -> still 403!
    await tableViewGet(previewSession, accountB, 'pacta.contracts')
      .set('X-Trada-Preview-Id', previewId)
      .expect(403)
    await tableViewList(previewSession, accountB)
      .set('X-Trada-Preview-Id', previewId)
      .expect(403)
    await tableViewPut(previewSession, accountB, 'pacta.contracts', 1)
      .set('X-Trada-Preview-Id', previewId)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState({ workingConfig: { search: 'overwrite' } }) })
      .expect(403)
    await tableViewDelete(previewSession, accountB, 'pacta.contracts', 1)
      .set('X-Trada-Preview-Id', previewId)
      .expect(403)

    // Target account's views remain completely intact
    expect(repository.getTableViewPreference(accountB, 'pacta.contracts').state.workingConfig?.search).toBe('target-view')

    // Forced password change account -> 401
    const forced = repository.createAccount({
      username: 'tv-forced',
      passwordHash: 'unused-fixture',
      mustChangePassword: true,
    })
    const forcedCookie = `passauth_session=${repository.createSession(forced.id)}`
    await tableViewGet(forcedCookie, forced.id, 'pacta.contracts').expect(401)
    await tableViewPut(forcedCookie, forced.id, 'pacta.contracts', 0)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState() })
      .expect(401)

    // Disabled account -> 401
    repository.setAccountStatus(accountB, 'disabled')
    await tableViewGet(cookieB, accountB, 'pacta.contracts').expect(401)
    await tableViewPut(cookieB, accountB, 'pacta.contracts', 1)
      .send({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state: sampleState() })
      .expect(401)
  })
})

describe('additive user_table_views migration', () => {
  it('creates user_table_views idempotently, preserves saved views on rerun, and cascades on account deletion', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('pragma foreign_keys = on;')
      migratePlatformDatabase(db)
      db.prepare(`insert into shared_accounts (id, username, password_hash, status, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?)`).run('acc-1', 'user1', 'hash', 'active', '2026-01-01', '2026-01-01')

      const stateJson = JSON.stringify(sampleState())
      db.prepare(`insert into user_table_views (account_id, table_id, schema_version, state_json, revision, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?, ?)`).run('acc-1', 'stoka.plan', 1, stateJson, 3, '2026-01-01', '2026-01-02')

      // Re-running migration preserves existing data
      migratePlatformDatabase(db)
      const row = db
        .prepare('select table_id, revision, state_json from user_table_views where account_id = ? and table_id = ?')
        .get('acc-1', 'stoka.plan') as { table_id: string; revision: number; state_json: string } | undefined
      expect(row).toEqual({ table_id: 'stoka.plan', revision: 3, state_json: stateJson })

      // Deleting the account cascades to user_table_views
      db.prepare('delete from shared_accounts where id = ?').run('acc-1')
      const afterDelete = db
        .prepare('select count(*) as total from user_table_views where account_id = ?')
        .get('acc-1') as { total: number }
      expect(afterDelete.total).toBe(0)
    } finally {
      db.close()
    }
  })
})
