import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeFields } from './catalog.js'
import { promotePrimaryDatabase } from './primaryCutover.js'
import { createPrimaryRuntime } from './primaryRuntime.js'
import { verifyPrimaryStartup, type ReadModelStartupInput } from './readModelPermit.js'
import { createRepository } from './repository.js'

const fault = vi.hoisted(() => ({ renameFrom: '' }))
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    if (String(args[0]) === fault.renameFrom) { fault.renameFrom = ''; throw new Error('injected stage rename interruption') }
    return actual.renameSync(...args)
  } }
})
const roots: string[] = []
afterEach(() => {
  fault.renameFrom = ''
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function legacyRows(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const tables = db.prepare("select name from sqlite_master where type='table' and name like 'folio_%' and name not like 'folio_primary_%' order by name").all() as Array<{ name: string }>
    return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`select * from ${name}`).all().map(row => JSON.stringify(row)).sort()]))
  } finally { db.close() }
}
function query(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'folio-primary-cutover-'))); roots.push(root)
  const releasePath = join(root, 'release'); mkdirSync(releasePath)
  const input: ReadModelStartupInput = { journalPath: join(root, 'journal.json'), releasePath, sqlitePath: join(root, 'folio.sqlite'), commit: 'a'.repeat(40), sourceIdentity: 'b'.repeat(64), runtimeMode: 'primary' }
  writeFileSync(join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit: input.commit, dirty: false } }))
  writeFileSync(input.journalPath, JSON.stringify({ schemaVersion: 1, ...input, backupDigest: 'c'.repeat(64), phase: 'initializing', history: [{ phase: 'prepared' }, { phase: 'initializing' }] }), { mode: 0o600 })
  const initial = createRepository(input.sqlitePath)
  const group = initial.createRecord({ kind: 'groups', code: 'FG-ORIGINAL', fields: normalizeFields('groups', { 集团名称: '保留原集团', 往来角色: ['客户'], 资料状态: '使用中' }), actorAuthUserId: 'synthetic-admin' })
  initial.updateRecord({ kind: 'groups', id: group.id, expectedVersion: group.version, fields: { ...group.fields, 简称: '原有修订' }, actorAuthUserId: 'synthetic-admin' })
  const entity = initial.createRecord({ kind: 'entities', code: 'FE-ORIGINAL', fields: normalizeFields('entities', { 全名: '保留原主体', 主体用途: ['往来主体'], 所属集团: [group.id], 资料状态: '使用中' }), actorAuthUserId: 'synthetic-admin' })
  initial.createRecord({ kind: 'memberships', code: 'FM-HISTORY', fields: normalizeFields('memberships', { 客户集团: [group.id], 主体: [entity.id], 关系类型: '历史关系', 资料状态: '使用中' }), actorAuthUserId: 'synthetic-admin' })
  initial.registerSourceMapping({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'retained-customer', kind: 'groups', recordId: group.id, externalId: 'rec_retained_group', actorAuthUserId: 'synthetic-admin' })
  initial.close()
  const readModel = createRepository(input.sqlitePath, { readModel: 'isolated' }); readModel.close()
  const db = new DatabaseSync(input.sqlitePath)
  db.prepare('insert into folio_read_model_source(singleton,source_key) values(1,?)').run(input.sourceIdentity)
  db.prepare("insert into folio_read_model_batches(id,status,snapshot_json,baseline_json,created_at,published_at) values(?,'published',?,?,?,?)").run('retained-batch', '{"historical":"preserve verbatim"}', '[]', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
  db.prepare("insert into folio_read_model_states(record_id,status,batch_id,version,updated_at) values(?,'available','retained-batch',2,?)").run(group.id, '2026-11-01T00:00:00Z')
  const scope = db.prepare('select id,kind,code from folio_records order by id').all() as Array<{ id: string; kind: string; code: string | null }>
  db.close()
  return { input, scope, groupId: group.id, retained: join(root, 'retained'), before: legacyRows(input.sqlitePath), originalInode: statSync(input.sqlitePath).ino }
}

it('promotes a real SQLite online backup at the same path without rewriting identities, fields, history or retained read-model tables', async () => {
  const f = fixture()
  expect(() => verifyPrimaryStartup(f.input, true)).not.toThrow()
  vi.stubEnv('NODE_ENV', 'production')
  expect(() => createPrimaryRuntime({ sqlitePath: f.input.sqlitePath, startup: { ...f.input, probeToken: 'synthetic-probe-token'.repeat(3) }, config: null, projectionConfig: null, paused: true, intervalMs: 60_000, auth: {} })).toThrow('initialization is not complete')
  vi.unstubAllEnvs()
  await expect(promotePrimaryDatabase(f.input, f.retained, f.scope)).resolves.toEqual({ retained: f.retained, records: 3, recovered: false })
  expect(legacyRows(f.input.sqlitePath)).toEqual(f.before)
  const original = join(f.retained, 'read-model.sqlite')
  expect(statSync(original).ino).toBe(f.originalInode)
  expect(statSync(f.input.sqlitePath).ino).not.toBe(f.originalInode)
  expect(legacyRows(original)).toEqual(f.before)
  expect(query(original, "select name from sqlite_master where name='folio_primary_settings'")).toEqual([])
  expect(query(f.input.sqlitePath, 'select kind,target,state from folio_primary_deliveries order by kind,target')).toEqual([
    { kind: 'entities', target: 'backup', state: 'pending' }, { kind: 'entities', target: 'projection', state: 'pending' },
    { kind: 'groups', target: 'backup', state: 'pending' }, { kind: 'groups', target: 'projection', state: 'pending' },
  ])
  expect(JSON.parse(readFileSync(join(f.retained, 'promotion.json'), 'utf8')).complete).toBe(true)
})

it('does not overwrite new edits when a completed promotion is invoked again', async () => {
  const f = fixture()
  await promotePrimaryDatabase(f.input, f.retained, f.scope)
  const active = createRepository(f.input.sqlitePath, { primary: true, primaryPermit: verifyPrimaryStartup(f.input, true) })
  const original = active.getRecord('groups', f.groupId)
  const edited = active.updateRecord({ kind: 'groups', id: original.id, expectedVersion: original.version, fields: { ...original.fields, 集团名称: '切换后新增编辑' }, actorAuthUserId: 'synthetic-admin' })
  active.close()
  const editedRows = legacyRows(f.input.sqlitePath)
  await expect(promotePrimaryDatabase(f.input, f.retained, f.scope)).resolves.toMatchObject({ recovered: true, records: 3 })
  expect(legacyRows(f.input.sqlitePath)).toEqual(editedRows)
  expect(query(f.input.sqlitePath, `select code,version,fields_json from folio_records where id='${f.groupId}'`)).toEqual([{ code: 'FG-ORIGINAL', version: edited.version, fields_json: JSON.stringify(edited.fields) }])
  expect(legacyRows(join(f.retained, 'read-model.sqlite'))).toEqual(f.before)
})

it('retains the original database and keeps the formal database path readable when atomic replacement is interrupted', async () => {
  const f = fixture()
  const stage = `${f.input.sqlitePath}.primary-${f.input.commit}`
  fault.renameFrom = stage
  await expect(promotePrimaryDatabase(f.input, f.retained, f.scope)).rejects.toThrow('injected stage rename interruption')
  expect(existsSync(f.input.sqlitePath)).toBe(true)
  expect(legacyRows(f.input.sqlitePath)).toEqual(f.before)
  expect(statSync(f.input.sqlitePath).ino).toBe(f.originalInode)
  expect(existsSync(stage)).toBe(true)
  expect(legacyRows(join(f.retained, 'read-model.sqlite'))).toEqual(f.before)
  expect(JSON.parse(readFileSync(join(f.retained, 'promotion.json'), 'utf8')).complete).toBe(false)
  await expect(promotePrimaryDatabase(f.input, f.retained, f.scope)).resolves.toEqual({ retained: f.retained, records: 3, recovered: false })
  expect(legacyRows(f.input.sqlitePath)).toEqual(f.before)
  expect(legacyRows(join(f.retained, 'read-model.sqlite'))).toEqual(f.before)
  expect(query(f.input.sqlitePath, 'select count(*) as total from folio_primary_deliveries')).toEqual([{ total: 4 }])
})

it('continues an interrupted promotion for a verified failed candidate without replacing retained data', async () => {
  const f = fixture()
  fault.renameFrom = `${f.input.sqlitePath}.primary-${f.input.commit}`
  await expect(promotePrimaryDatabase(f.input, f.retained, f.scope)).rejects.toThrow('injected')
  const releasePath = join(dirname(f.input.releasePath), 'recovery'); mkdirSync(releasePath)
  const commit = 'd'.repeat(40)
  writeFileSync(join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
  const j = JSON.parse(readFileSync(f.input.journalPath, 'utf8'))
  j.previousBindings = [{ commit: f.input.commit, phase: 'recovery-required' }]; j.primaryRetained = f.retained
  j.commit = commit; j.releasePath = releasePath; j.history.push({ phase: 'recovery-required' }, { phase: 'prepared' }, { phase: 'initializing' })
  writeFileSync(f.input.journalPath, JSON.stringify(j))
  const recovered = { ...f.input, commit, releasePath }
  await promotePrimaryDatabase(recovered, f.retained, f.scope)
  expect(legacyRows(f.input.sqlitePath)).toEqual(f.before)
})
