import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { verifyFolioProductionProjection } from './folio-production-preflight.mjs'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'folio-release-gate-'))
  const sqlitePath = join(dir, 'folio.sqlite')
  const projectionConfigPath = join(dir, 'projections.json')
  const appConfig = {}
  const tokens = {}
  for (const app of ['formdesk', 'stoka', 'richer']) {
    const token = `${app}-` + 'x'.repeat(48)
    const managedPath = join(dir, `${app}-managed.json`)
    const table = app === 'richer' ? 'parties' : 'customers'
    const field = app === 'stoka' ? 'customerName' : 'name'
    writeFileSync(managedPath, JSON.stringify({ [table]: { [`${app}-source`]: { [field]: `${app}-record` } } }))
    appConfig[app] = { token, managedPath }
    tokens[app] = { baseUrl: 'http://127.0.0.1:1', token }
  }
  writeFileSync(projectionConfigPath, JSON.stringify(tokens))
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    create table folio_records(id text primary key,kind text not null);
    create table folio_source_mappings(source_system text,source_table text,source_record_id text,record_id text,kind text);
    create table folio_projection_baselines(source_system text,source_table text,source_record_id text,bindings_json text);
  `)
  for (const app of ['formdesk', 'stoka', 'richer']) {
    const table = app === 'richer' ? 'parties' : 'customers'
    const field = app === 'stoka' ? 'customerName' : 'name'
    const kind = app === 'richer' ? 'companies' : 'customers'
    db.prepare('insert into folio_records values (?,?)').run(`${app}-record`, kind)
    db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run(app, table, `${app}-source`, `${app}-record`, kind)
    db.prepare('insert into folio_projection_baselines values (?,?,?,?)').run(app, table, `${app}-source`, JSON.stringify({ [field]: { recordId: `${app}-record`, fieldName: 'name' } }))
  }
  db.close()
  return { dir, sqlitePath, projectionConfigPath, appConfig }
}

test('accepts a prepared SQLite identity exactly matching three source guards and tokens', () => {
  const input = fixture()
  try { assert.deepEqual(verifyFolioProductionProjection(input), { sources: 3, bindings: 3, mappings: 3 }) }
  finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('rejects empty and unmapped Folio databases before source guards can be activated', () => {
  const input = fixture()
  try {
    const db = new DatabaseSync(input.sqlitePath)
    db.exec('delete from folio_source_mappings')
    db.close()
    assert.throws(() => verifyFolioProductionProjection(input), /source mappings or projection baselines are empty/)
    const db2 = new DatabaseSync(input.sqlitePath)
    db2.exec('delete from folio_projection_baselines')
    db2.close()
    assert.throws(() => verifyFolioProductionProjection(input), /source mappings or projection baselines are empty/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('rejects mismatched field UUID, missing managed field, and wrong source token', () => {
  const input = fixture()
  try {
    const managedPath = input.appConfig.formdesk.managedPath
    const original = JSON.parse(readFileSync(managedPath, 'utf8'))
    writeFileSync(managedPath, JSON.stringify({ customers: { 'formdesk-source': { name: 'other-record' } } }))
    assert.throws(() => verifyFolioProductionProjection(input), /managed field UUIDs differ/)
    writeFileSync(managedPath, JSON.stringify({ customers: { 'formdesk-source': {} } }))
    assert.throws(() => verifyFolioProductionProjection(input), /managed source is invalid/)
    writeFileSync(managedPath, JSON.stringify(original))
    input.appConfig.formdesk.token = 'different-' + 'y'.repeat(48)
    assert.throws(() => verifyFolioProductionProjection(input), /projection token differs/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})
