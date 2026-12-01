import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { verifyAppSchemaUnchanged } from './app-release-schema.mjs'

const repoRoot = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)))
const script = fileURLToPath(new URL('./app-release-schema.mjs', import.meta.url))

async function roots(previousSource, candidateSource, app = 'expenses') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-app-schema-')))
  const previous = path.join(root, 'previous')
  const candidate = path.join(root, 'candidate')
  const relative = path.join('backend', 'apps', app, 'server', 'feature.ts')
  await mkdir(path.dirname(path.join(previous, relative)), { recursive: true })
  await mkdir(path.dirname(path.join(candidate, relative)), { recursive: true })
  await writeFile(path.join(previous, relative), previousSource)
  await writeFile(path.join(candidate, relative), candidateSource)
  return { root, previous, candidate }
}

async function rootsWithModules(previousSource, candidateSource, previousModules, candidateModules, app = 'expenses') {
  const fixture = await roots(previousSource, candidateSource, app)
  const relativeRoot = path.join('backend', 'apps', app, 'server')
  for (const [root, modules] of [[fixture.previous, previousModules], [fixture.candidate, candidateModules]]) {
    for (const [name, source] of Object.entries(modules)) {
      const target = path.join(root, relativeRoot, name)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, source)
    }
  }
  return fixture
}

test('allows an unrelated business helper change beside inline constructor DDL', async () => {
  const before = `
    const schema = 'create table if not exists records(id text primary key)'
    function business(value) { return value === 'old' }
    export class Integration {
      constructor(db) { db.exec(schema); this.ready = true }
      matches(value) { return business(value) }
    }
  `
  const fixture = await roots(before, before.replace("value === 'old'", "value === 'old' || value === 'other'"))
  try { assert.equal(verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses').app, 'expenses') }
  finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('rejects inline DDL, constructor control flow, and schema dependency changes', async () => {
  const baseline = `
    const table = 'records'
    function schemaSql() { return \`create table if not exists \${table}(id text primary key)\` }
    function install(db, enabled) { if (enabled) db.exec(schemaSql()) }
    export class Integration { constructor(db) { install(db, true) } }
  `
  const changes = [
    baseline.replace('id text primary key', 'id text primary key, note text'),
    baseline.replace('install(db, true)', 'install(db, false)'),
    baseline.replace("const table = 'records'", "const table = 'renamed_records'"),
  ]
  for (const changed of changes) {
    const fixture = await roots(baseline, changed)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/DDL fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('rejects migration helper and seed body changes', async () => {
  const baseline = `
    function migrationStatement(name) { return 'create table ' + name + '(id text)' }
    function migrateDatabase(db) { db.exec(migrationStatement('records')) }
    function seedDefaults(db) { db.prepare('insert or ignore into records(id) values(?)').run('base') }
    export class Integration { constructor(db) { migrateDatabase(db); seedDefaults(db) } }
  `
  for (const changed of [
    baseline.replace("migrationStatement('records')", "migrationStatement('records_v2')"),
    baseline.replace(".run('base')", ".run('updated')"),
  ]) {
    const fixture = await roots(baseline, changed)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/DDL fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('rejects top-level schema bootstrap and static-block DDL changes', async () => {
  const cases = [
    [
      "function applySchema(db, version) { db.exec('create table records(id text)'); return version }\napplySchema(globalThis.database, 1)",
      "function applySchema(db, version) { db.exec('create table records(id text)'); return version }\napplySchema(globalThis.database, 2)",
    ],
    [
      "class Boot { constructor() {} static { globalThis.db.exec('create table records_v1(id text)') } }",
      "class Boot { constructor() {} static { globalThis.db.exec('create table records_v2(id text)') } }",
    ],
  ]
  for (const [before, after] of cases) {
    const fixture = await roots(before, after)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/DDL fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('admits new business runtime modules and dynamic non-DDL SQL queries without false positives', async () => {
  const before = "import express from 'express'; export function createApp() { const app = express(); return app }"
  const after = `
    import express from 'express'
    import { queryCustomerPlanMatrix } from './customerPlanMatrixService.js'
    export function createApp(db: any) {
      const app = express()
      app.get('/api/plan-matrix', async (req, res) => { res.json(await queryCustomerPlanMatrix(db, req.query)) })
      return app
    }
  `
  const newService = `
    import path from 'node:path'
    export const MATRIX_DEFAULT_LIMIT = path.sep ? 100 : 50
    export async function queryCustomerPlanMatrix(db: any, filter: { status?: string }) {
      const clauses = filter.status ? ['status = $1'] : []
      const sql = \`SELECT id, name FROM plan_matrix \${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} LIMIT \${MATRIX_DEFAULT_LIMIT}\`
      return db.query(sql, filter.status ? [filter.status] : [])
    }
  `
  const fixture = await rootsWithModules(before, after, {}, { 'customerPlanMatrixService.ts': newService }, 'stoka')
  try {
    assert.equal(verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'stoka').app, 'stoka')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rejects newly added runtime modules that introduce DDL or migration/seed definitions', async () => {
  const hazards = [
    "export function setup(db: any) { db.exec('CREATE TABLE IF NOT EXISTS hidden(id text)') }",
    "export function migrateLegacy(db: any) { db.query('UPDATE records SET status = 1') }",
    "export function seedInitialRows(db: any) { db.query('INSERT INTO records VALUES (1)') }",
    "globalThis.db.exec('ALTER TABLE records ADD COLUMN extra text')",
  ]
  for (const source of hazards) {
    const fixture = await rootsWithModules(
      'export function run(v: number) { return v }',
      "import './newModule.js'\nexport function run(v: number) { return v }",
      {},
      { 'newModule.ts': source },
      'stoka',
    )
    try {
      assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'stoka'), /schema\/DDL fingerprint changed/)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('shared backend packages admit non-DDL business query changes (including calling ensure*Schema) while catching DDL changes', async () => {
  const fixture = await roots('export function appHandler() { return 1 }', 'export function appHandler() { return 1 }', 'pacta')
  try {
    const writeShared = async (root, rel, content) => {
      const target = path.join(root, rel)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content)
    }
    const barrel = "export * from './folioFields.js'\nexport * from './pacta.js'\nexport * from './sequences.js'\n"
    const fieldsBefore = 'export function normalizeField(value: string) { return value.trim() }\n'
    const fieldsAfter = 'export function normalizeField(value: string) { return value.trim().toLowerCase() }\n'
    const pactaBefore = "import { ensurePactaCoreSchema } from './sequences.js'\nexport async function listOrders(db: any, where: string) {\n  await ensurePactaCoreSchema(db)\n  const sql = `SELECT id FROM pacta.orders WHERE ${where}`\n  return db.query(sql)\n}\n"
    const pactaAfter = pactaBefore.replace('SELECT id FROM', 'SELECT id, code FROM')
    const seqBefore = "export function ensurePactaCoreSchema(db: any) { return db.query('CREATE TABLE IF NOT EXISTS seq(id text)') }\n"
    const seqAfter = "export function ensurePactaCoreSchema(db: any) { return db.query('CREATE TABLE IF NOT EXISTS seq(id text, v int)') }\n"
    const capBefore = "export function computeKey(x: string) { return x }\nexport function createCap(db: any) { db.exec('CREATE TABLE IF NOT EXISTS cap(k text)') }\n"
    const capHelperAfter = capBefore.replace('return x', 'return x.trim()')
    const capDdlAfter = capBefore.replace('cap(k text)', 'cap(k text, v int)')

    for (const root of [fixture.previous, fixture.candidate]) {
      await writeShared(root, 'packages/trada-core-db/src/index.ts', barrel)
      await writeShared(root, 'packages/trada-core-db/src/folioFields.ts', fieldsBefore)
      await writeShared(root, 'packages/trada-core-db/src/pacta.ts', pactaBefore)
      await writeShared(root, 'packages/trada-core-db/src/sequences.ts', seqBefore)
      await writeShared(root, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capBefore)
    }

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/folioFields.ts', fieldsAfter)
    await writeShared(fixture.candidate, 'packages/trada-core-db/src/pacta.ts', pactaAfter)
    await writeShared(fixture.candidate, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capHelperAfter)
    assert.equal(verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'pacta').app, 'pacta')

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/sequences.ts', seqAfter)
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'pacta'), /schema\/DDL fingerprint changed/)

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/sequences.ts', seqBefore)
    await writeShared(fixture.candidate, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capDdlAfter)
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'pacta'), /schema\/DDL fingerprint changed/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('real historical business changes (16640dd6 Expenses and 53c30bbb..fa99e4fd Folio) pass without false positives', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-app-schema-tree-')))
  try {
    for (const [app, workspace, beforeRev, afterRev] of [
      ['expenses', 'backend/apps/expenses/server', '16640dd66cefb05101910b00370a8d1b0f71eaa7^', '16640dd66cefb05101910b00370a8d1b0f71eaa7'],
      ['folio', 'backend/apps/folio/server', '53c30bbb', 'fa99e4fd'],
    ]) {
      const previous = path.join(root, `${app}-previous`)
      const candidate = path.join(root, `${app}-candidate`)
      for (const [destination, revision] of [[previous, beforeRev], [candidate, afterRev]]) {
        await mkdir(destination)
        const archive = execFileSync('git', ['-C', repoRoot, 'archive', revision, workspace], { maxBuffer: 32 * 1024 * 1024 })
        const unpacked = spawnSync('tar', ['-xf', '-', '-C', destination], { input: archive })
        assert.equal(unpacked.status, 0, unpacked.stderr.toString())
      }
      const result = verifyAppSchemaUnchanged(previous, candidate, app)
      assert.equal(result.app, app)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fails closed for unsupported Apps and invalid CLI usage', () => {
  assert.throws(() => verifyAppSchemaUnchanged('/missing/previous', '/missing/candidate', 'passauth'), /unsupported app/)
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /usage/)
})
