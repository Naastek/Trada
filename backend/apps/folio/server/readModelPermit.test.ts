import { DatabaseSync } from 'node:sqlite'
import { createRepository } from './repository.js'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyPrimaryStartup, assertPrimaryPermit, verifyReadModelStartup, assertReadModelPermit, type ReadModelStartupPermit } from './readModelPermit.js'
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
 const root = realpathSync(mkdtempSync(join(tmpdir(), 'folio-permit-'))); roots.push(root)
 const releasePath = join(root, 'release'); mkdirSync(releasePath)
 const input = { journalPath: join(root, 'journal.json'), releasePath, sqlitePath: join(root, 'db.sqlite'), commit: 'a'.repeat(40), sourceIdentity: 'b'.repeat(64) }
 writeFileSync(join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit: input.commit, dirty: false } }))
 const journal = { schemaVersion: 1, ...input, backupDigest: 'c'.repeat(64), phase: 'validating', history: [{ phase: 'prepared' }, { phase: 'initializing' }, { phase: 'validating' }] }
 const save = () => writeFileSync(input.journalPath, JSON.stringify(journal))
 save(); return { input, journal, save }
}
it('binds source and database; rejects manufactured permit', () => {
 const { input } = fixture(); const permit = verifyReadModelStartup(input)
 assertReadModelPermit(permit, input)
 expect(() => assertReadModelPermit({ ...permit } as ReadModelStartupPermit, input)).toThrow('permit required')
 expect(() => assertReadModelPermit(permit, { ...input, sourceIdentity: 'd'.repeat(64) })).toThrow('context mismatch')
 expect(() => assertReadModelPermit(permit, { ...input, sqlitePath: join(input.releasePath, 'other.sqlite') })).toThrow('context mismatch')
})
it('revokes already issued permit when persistent phase changes', () => {
 const { input, journal, save } = fixture(); const permit = verifyReadModelStartup(input)
 journal.phase = 'recovery-required'; save()
 expect(() => assertReadModelPermit(permit, input)).toThrow('not permitted')
})
it('rejects forged release identity and prepared state', () => {
 const { input, journal, save } = fixture()
 expect(() => verifyReadModelStartup({ ...input, commit: 'd'.repeat(40) })).toThrow('identity mismatch')
 journal.phase = 'prepared'; save(); expect(() => verifyReadModelStartup(input)).toThrow('not permitted')
})

it('accepts a validated failed-commit recovery history only after initialization', () => {
 const { input, journal, save } = fixture()
 journal.history = [{ phase: 'prepared' }, { phase: 'initializing' }, { phase: 'recovery-required' }, { phase: 'prepared' }]
 journal.phase = 'prepared'; save()
 expect(() => verifyReadModelStartup(input)).toThrow('not permitted')
 journal.history.push({ phase: 'initializing' }, { phase: 'validating' }); journal.phase = 'validating'; save()
 expect(() => verifyReadModelStartup(input)).not.toThrow()
})
it.each(['read-model-first-table', 'repository-index'])('preserves records and history after %s initialization failure and guarded recovery', (boundary) => {
 const { input, journal, save } = fixture()
 const initial = createRepository(input.sqlitePath)
 const created = initial.createRecord({ kind: 'groups', fields: { 集团名称: '合成历史集团', 集团类型: null, 简称: null, 资料状态: null }, actorAuthUserId: 'synthetic-admin' })
 initial.updateRecord({ kind: 'groups', id: created.id, expectedVersion: created.version, fields: { ...created.fields, 简称: '保留修订' }, actorAuthUserId: 'synthetic-admin' })
 const expected = { record: initial.getRecord('groups', created.id), revisions: initial.listRecordRevisions('groups', created.id), changes: initial.listRecordChanges('groups', created.id) }
 initial.close()
 const permit = verifyReadModelStartup(input)
 const original = DatabaseSync.prototype.exec
 const failedConnections = new Set<DatabaseSync>()
 let injected = false
 const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
   const marker = boundary === 'read-model-first-table' ? 'create table if not exists folio_read_model_source' : 'create index if not exists idx_folio_contacts_entity'
   const position = sql.indexOf(marker)
   if (!injected && position !== -1) {
     injected = true; failedConnections.add(this)
     original.call(this, sql.slice(0, sql.indexOf(';', position) + 1))
     throw new Error('synthetic initialization interruption')
   }
   return original.call(this, sql)
 })
 try { expect(() => createRepository(input.sqlitePath, { readModel: 'production', permit })).toThrow('synthetic initialization interruption') }
 finally { spy.mockRestore(); for (const connection of failedConnections) connection.close() }
 expect(injected).toBe(true)
 journal.phase = 'recovery-required'; journal.history.push({ phase: journal.phase }); save()
 expect(() => createRepository(input.sqlitePath, { readModel: 'production', permit })).toThrow('not permitted')
 const check = new DatabaseSync(input.sqlitePath)
 try {
   expect(check.prepare('select count(*) as count from folio_records').get()?.count).toBe(1)
   expect(check.prepare('select count(*) as count from folio_record_revisions where record_id=?').get(created.id)?.count).toBe(expected.revisions.length)
 } finally { check.close() }
 journal.phase = 'validating'; journal.history.push({ phase: journal.phase }); save()
 const renewed = verifyReadModelStartup(input)
 for (let attempt = 0; attempt < 2; attempt++) {
   const resumed = createRepository(input.sqlitePath, { readModel: 'production', permit: renewed })
   try {
     expect(resumed.getRecord('groups', created.id)).toEqual(expected.record)
     expect(resumed.listRecordRevisions('groups', created.id)).toEqual(expected.revisions)
     expect(resumed.listRecordChanges('groups', created.id)).toEqual(expected.changes)
     expect(resumed.readModel?.latest()).toBeNull()
   } finally { resumed.close() }
 }
})

it('opens retained read-model history only with a primary permit and preserves existing identities', () => {
 const { input, journal, save } = fixture()
 const initial = createRepository(input.sqlitePath)
 const record = initial.createRecord({ kind: 'groups', code: 'FG-OLD', fields: { 集团名称: '保留集团', 集团类型: null, 简称: null, 资料状态: '使用中' }, actorAuthUserId: 'admin' })
 initial.close()
 const db = new DatabaseSync(input.sqlitePath); db.exec('create table folio_read_model_batches(id text primary key)'); db.close()
 Object.assign(journal, { runtimeMode: 'primary' }); save()
 expect(() => verifyReadModelStartup(input)).toThrow('runtime mode mismatch')
 expect(() => createRepository(input.sqlitePath, { primary: true })).toThrow('许可')
 const permit = verifyPrimaryStartup(input)
 expect(() => assertReadModelPermit(permit, input)).toThrow('permit required')
 const primary = createRepository(input.sqlitePath, { primary: true, primaryPermit: permit })
 expect(primary.getRecord('groups', record.id)).toMatchObject({ id: record.id, code: record.code, version: record.version, fields: record.fields })
 primary.close()
 journal.phase = 'recovery-required'; save()
 expect(() => assertPrimaryPermit(permit, input)).toThrow('not permitted')
})
