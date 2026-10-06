import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createFeishuChangeInbox } from './feishuChangeInbox.js'
import type { FeishuClient, FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuRecordChange } from './feishuDeletionEvents.js'
import type { Repository } from './repository.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const config = { tables: { groups: { fields: {} } } } as unknown as FeishuConfig
const client = { resolveUserName: async () => null } as unknown as FeishuClient
function event(id: string, recordId = id): VerifiedFeishuRecordChange {
  return { eventId: id, actionIndex: 0, appToken: 'synthetic', tableId: 'groups', kind: 'groups', recordId, action: 'record_edited', operator: null, updateTime: null, beforeValue: [], afterValue: [] }
}

it('backs off failed record heads while other records advance; later events never overtake', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-retry-')); cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const seen: string[] = []
  const record = vi.fn((input: { eventId: string }) => { if (input.eventId.startsWith('bad')) throw new Error('injected failure'); seen.push(input.eventId) })
  const inbox = createFeishuChangeInbox(join(directory, 'queue.sqlite'), { recordExternalChangeEvidence: record } as unknown as Repository, client, config)
  cleanup.push(() => inbox.close())
  for (let i = 0; i < 100; i++) inbox.enqueue(event(`bad-${String(i).padStart(3, '0')}`))
  inbox.enqueue(event('later-same-record', 'bad-000'))
  inbox.enqueue(event('healthy'))
  await inbox.process(); await inbox.process()
  expect(seen).toEqual(['healthy'])
  expect(record).toHaveBeenCalledTimes(101)
})

it('persists backoff and quarantine across restart and recovers in record order without replaying success', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-retry-')); cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'queue.sqlite')
  let clock = Date.parse('2026-10-06T00:00:00Z'), failing = true
  const seen: string[] = []
  const repository = { recordExternalChangeEvidence(input: { eventId: string }) { if (failing && input.eventId === 'first') throw new Error('injected'); seen.push(input.eventId) } } as unknown as Repository
  const open = () => createFeishuChangeInbox(path, repository, client, config, { now: () => new Date(clock) })
  let inbox = open(); cleanup.push(() => inbox.close())
  inbox.enqueue(event('first', 'same')); clock++; inbox.enqueue(event('second', 'same'))
  await inbox.process(); await inbox.close(); inbox = open()
  await inbox.process()
  expect(inbox.failures()[0]).toMatchObject({ eventId: 'first', attempts: 1, quarantinedAt: null })
  for (let attempt = 1; attempt < 8; attempt++) { clock += 3_600_000; await inbox.process() }
  expect(inbox.failures()[0]).toMatchObject({ attempts: 8, quarantinedAt: expect.any(String) })
  clock += 86_400_000; await inbox.process()
  expect(seen).toEqual([])
  expect(inbox.failures()[0].attempts).toBe(8)
  await inbox.close(); inbox = open(); failing = false
  expect(inbox.retry('first', 0, 'test-admin')).toEqual({ retried: true })
  expect(inbox.retry('first', 0, 'test-admin')).toEqual({ retried: false })
  await inbox.process()
  expect(seen).toEqual(['first', 'second'])
  inbox.enqueue(event('first', 'same')); await inbox.process()
  expect(seen).toEqual(['first', 'second'])
  expect(inbox.failures()).toEqual([])
  expect(() => inbox.retry('first', 0, 'test-admin')).toThrow()
})


it('adds retry metadata idempotently without rewriting existing payloads, attempts or completed evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-retry-upgrade-')); cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'queue.sqlite'), payload = JSON.stringify(event('old'))
  const old = new DatabaseSync(path)
  old.exec(`create table folio_feishu_change_inbox(event_id text not null,action_index integer not null,payload_json text not null,
    received_at text not null,processed_at text,attempts integer not null default 0,error text,primary key(event_id,action_index));`)
  old.prepare('insert into folio_feishu_change_inbox values(?,?,?,?,?,?,?)').run('old', 0, payload, '2026-01-01', '2026-01-02', 5, null)
  old.close()
  const repository = { recordExternalChangeEvidence: vi.fn() } as unknown as Repository
  for (let i = 0; i < 2; i++) {
    const inbox = createFeishuChangeInbox(path, repository, client, config)
    await inbox.process(); await inbox.close()
  }
  const db = new DatabaseSync(path)
  try {
    expect(db.prepare('select payload_json,processed_at,attempts from folio_feishu_change_inbox').get()).toEqual({ payload_json: payload, processed_at: '2026-01-02', attempts: 5 })
    expect(db.prepare("select count(*) count from pragma_table_info('folio_feishu_change_inbox') where name in ('next_attempt_at','quarantined_at')").get()).toEqual({ count: 2 })
  } finally { db.close() }
  expect(repository.recordExternalChangeEvidence).not.toHaveBeenCalled()
})

it('audits one recovery and rolls back the reset if its audit write fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-retry-audit-')); cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'queue.sqlite'), timestamp = '2026-10-06T00:00:00.000Z'
  const inbox = createFeishuChangeInbox(path, { recordExternalChangeEvidence() { throw new Error('injected') } } as unknown as Repository, client, config, { now: () => new Date(timestamp) })
  cleanup.push(() => inbox.close())
  inbox.enqueue(event('audit-event')); await inbox.process()
  const db = new DatabaseSync(path)
  try {
    const before = inbox.failures()
    db.exec("create trigger reject_retry before insert on folio_feishu_change_retries begin select raise(abort,'injected audit failure'); end")
    expect(() => inbox.retry('audit-event', 0, 'test-admin')).toThrow('injected audit failure')
    expect(inbox.failures()).toEqual(before)
    expect(db.prepare('select count(*) count from folio_feishu_change_retries').get()).toEqual({ count: 0 })
    db.exec('drop trigger reject_retry')
    expect(inbox.retry('audit-event', 0, 'test-admin')).toEqual({ retried: true })
    expect(inbox.retry('audit-event', 0, 'test-admin')).toEqual({ retried: false })
    expect(db.prepare('select event_id,action_index,actor_auth_user_id,retried_at from folio_feishu_change_retries').all()).toEqual([
      { event_id: 'audit-event', action_index: 0, actor_auth_user_id: 'test-admin', retried_at: timestamp },
    ])
  } finally { db.close() }
})

it('rejects recovery while processing without changing retry metadata or audit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'folio-retry-running-')); cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'queue.sqlite')
  let resolve!: (value: null) => void
  const pending = new Promise<null>(done => { resolve = done })
  const inbox = createFeishuChangeInbox(path, { recordExternalChangeEvidence() { throw new Error('injected') } } as unknown as Repository, { resolveUserName: () => pending } as unknown as FeishuClient, config)
  cleanup.push(() => inbox.close())
  inbox.enqueue(event('failed')); await inbox.process()
  inbox.enqueue({ ...event('running'), operator: { openId: 'synthetic-operator' } } as VerifiedFeishuRecordChange)
  const processing = inbox.process(), before = inbox.failures()
  try {
    expect(() => inbox.retry('failed', 0, 'test-admin')).toThrow(expect.objectContaining({ status: 409 }))
    expect(inbox.failures()).toEqual(before)
    const db = new DatabaseSync(path)
    try { expect(db.prepare('select count(*) count from folio_feishu_change_retries').get()).toEqual({ count: 0 }) } finally { db.close() }
  } finally { resolve(null); await processing }
})
