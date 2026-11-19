import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { fetchDynamicProjectionBindings, verifyFolioProductionProjection } from './folio-production-preflight.mjs'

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
    assert.throws(() => verifyFolioProductionProjection(input), /catalog migration has not been applied/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('accepts unified bindings and rejects any remaining live SKU mapping', () => {
  const input = fixture()
  const db = new DatabaseSync(input.sqlitePath)
  try {
    db.exec('pragma user_version=4')
    assert.deepEqual(verifyFolioProductionProjection(input), { sources: 3, bindings: 3, mappings: 3 })
    db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run('stoka', 'products', 'source', 'sku', 'skus')
    assert.throws(() => verifyFolioProductionProjection(input), /retired SKU has an active source mapping/)
  } finally {
    db.close()
    rmSync(input.dir, { recursive: true, force: true })
  }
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

test('verifies non-static registered fields, names, status, primary identity and SKU links against Folio', async () => {
  const input = fixture()
  try {
    const db = new DatabaseSync(input.sqlitePath)
    for (const [id, kind] of [['dynamic-product', 'products'], ['dynamic-sku', 'skus']]) db.prepare('insert into folio_records values (?,?)').run(id, kind)
    for (const [id, kind] of [['dynamic-product', 'products'], ['dynamic-sku', 'skus']]) db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run('richer', 'products', 'dynamic-source', id, kind)
    db.prepare('insert into folio_projection_baselines values (?,?,?,?)').run('richer', 'products', 'dynamic-source', JSON.stringify({ name: { recordId: 'dynamic-product', fieldName: '产品名称' }, specification: { recordId: 'dynamic-sku', fieldName: '规格名称' } }))
    db.close()
    const binding = { status: 'active', folioRecordId: 'dynamic-sku', fieldRecords: { name: 'dynamic-product', specification: 'dynamic-sku' }, fieldNames: { name: '产品名称', specification: '规格名称' }, recordLinks: [{ recordId: 'dynamic-sku', kind: 'skus' }] }
    const fetcher = async (url, options) => {
      assert.match(url, /\/internal\/folio\/projections\/products\/dynamic-source$/)
      assert.equal(options.headers['x-folio-service-token'], input.appConfig.richer.token)
      return { ok: true, json: async () => ({ app: 'richer', collection: 'products', sourceId: 'dynamic-source', registeredBinding: binding }) }
    }
    const dynamicSourceBindings = await fetchDynamicProjectionBindings(input, fetcher)
    assert.deepEqual(verifyFolioProductionProjection({ ...input, dynamicSourceBindings }), { sources: 4, bindings: 5, mappings: 5 })
    assert.deepEqual(verifyFolioProductionProjection({ ...input, dynamicSourceBindings: [{ ...dynamicSourceBindings[0], binding: { ...binding, status: 'pending' } }] }), { sources: 4, bindings: 5, mappings: 5 })
    assert.throws(() => verifyFolioProductionProjection(input), /managed and dynamic source count differs/)
    for (const changed of [
      { fieldRecords: { ...binding.fieldRecords, name: 'dynamic-sku' } },
      { fieldNames: { ...binding.fieldNames, name: '错误字段' } },
      { folioRecordId: 'dynamic-product' },
      { status: 'invalid' },
      { recordLinks: [{ recordId: 'dynamic-product', kind: 'skus' }] },
    ]) assert.throws(() => verifyFolioProductionProjection({ ...input, dynamicSourceBindings: [{ ...dynamicSourceBindings[0], binding: { ...binding, ...changed } }] }), /dynamic/)
    await assert.rejects(fetchDynamicProjectionBindings(input, async () => ({ ok: false })), /dynamic source readback failed/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('static-only sources require no remote source readback', async () => {
  const input = fixture()
  try { assert.deepEqual(await fetchDynamicProjectionBindings(input, () => { throw new Error('must not fetch') }), []) }
  finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('rejects a FormDesk field-name drift even when UUIDs and status match', () => {
  const input = fixture()
  try {
    const db = new DatabaseSync(input.sqlitePath)
    db.prepare('insert into folio_records values (?,?)').run('dynamic-entity', 'entities')
    db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run('formdesk', 'service_companies', 'dynamic-company', 'dynamic-entity', 'entities')
    db.prepare('insert into folio_projection_baselines values (?,?,?,?)').run('formdesk', 'service_companies', 'dynamic-company', JSON.stringify({ name: { recordId: 'dynamic-entity', fieldName: '全名' } }))
    db.close()
    const source = { app: 'formdesk', collection: 'service_companies', sourceId: 'dynamic-company', binding: { status: 'active', folioRecordId: 'dynamic-entity', fieldRecords: { name: 'dynamic-entity' }, fieldNames: { name: '全名' }, recordLinks: [] } }
    assert.deepEqual(verifyFolioProductionProjection({ ...input, dynamicSourceBindings: [source] }), { sources: 4, bindings: 4, mappings: 4 })
    assert.throws(() => verifyFolioProductionProjection({ ...input, dynamicSourceBindings: [{ ...source, binding: { ...source.binding, fieldNames: { name: '简称' } } }] }), /dynamic field names differ/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})

test('production CLI exits successfully for a static-only prepared catalog', () => {
  const input = fixture()
  try {
    const env = { ...process.env, FOLIO_PREFLIGHT_PROJECTIONS: input.projectionConfigPath }
    for (const [app, config] of Object.entries(input.appConfig)) {
      env[`FOLIO_PREFLIGHT_${app.toUpperCase()}_TOKEN`] = config.token
      env[`FOLIO_PREFLIGHT_${app.toUpperCase()}_MANAGED`] = config.managedPath
    }
    const result = spawnSync(process.execPath, [new URL('./folio-production-preflight.mjs', import.meta.url).pathname, input.sqlitePath], { env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /3 sources, 3 fields, 3 mappings/)
  } finally { rmSync(input.dir, { recursive: true, force: true }) }
})
