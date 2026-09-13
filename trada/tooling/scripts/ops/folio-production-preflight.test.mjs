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
    pragma user_version = 3;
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

test('rejects otherwise consistent legacy catalogs before the v3 runtime starts', () => {
  const input = fixture()
  try {
    const db = new DatabaseSync(input.sqlitePath)
    db.exec('pragma user_version = 0')
    db.close()
    assert.throws(() => verifyFolioProductionProjection(input), /catalog v3 migration has not been applied/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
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

test('warehouse contacts require exact confirmed warehouse identity and exclude customer ownership', () => {
  const input = fixture()
  try {
    const db = new DatabaseSync(input.sqlitePath)
    db.prepare('insert into folio_records values (?,?)').run('warehouse-record', 'locations')
    db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run('formdesk', 'warehouses', 'warehouse-source', 'warehouse-record', 'locations')
    const bindings = Object.fromEntries(['receiverName', 'receiverPhone'].map((field) => [field, { recordId: 'warehouse-record', fieldName: field === 'receiverName' ? '联系人' : '联系电话' }]))
    db.prepare('insert into folio_projection_baselines values (?,?,?,?)').run('formdesk', 'warehouses', 'warehouse-source', JSON.stringify(bindings))
    db.close()
    const managedPath = input.appConfig.formdesk.managedPath
    const managed = JSON.parse(readFileSync(managedPath, 'utf8'))
    managed.warehouses = { 'warehouse-source': { receiverName: 'warehouse-record', receiverPhone: 'warehouse-record' } }
    writeFileSync(managedPath, JSON.stringify(managed))
    assert.deepEqual(verifyFolioProductionProjection(input), { sources: 4, bindings: 5, mappings: 4 })
    managed.warehouses['warehouse-source'].receiverPhone = 'formdesk-record'
    writeFileSync(managedPath, JSON.stringify(managed))
    assert.throws(() => verifyFolioProductionProjection(input), /managed field UUIDs differ/)
    managed.warehouses['warehouse-source'].receiverPhone = 'warehouse-record'
    managed.warehouses['warehouse-source'].customerId = 'warehouse-record'
    writeFileSync(managedPath, JSON.stringify(managed))
    assert.throws(() => verifyFolioProductionProjection(input), /managed field is invalid/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})
