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
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/startup fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('rejects a dynamic schema exec call or seed body change', async () => {
  const baseline = `
    function migrationStatement(name) { return 'create table ' + name + '(id text)' }
    function migrateDatabase(db) { db.exec(migrationStatement('records')) }
    function seedDefaults(db) { db.prepare('insert or ignore into records(id) values(?)').run('base') }
    export class Integration { constructor(db) { migrateDatabase(db); seedDefaults(db) } }
  `
  const fixture = await roots(baseline, baseline.replace("migrationStatement('records')", "migrationStatement('records_v2')"))
  try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/startup fingerprint changed/) }
  finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('rejects a top-level schema bootstrap call change', async () => {
  const baseline = `
    function applySchema(db, version) { db.exec('create table records(id text)'); return version }
    applySchema(globalThis.database, 1)
  `
  const fixture = await roots(baseline, baseline.replace('database, 1', 'database, 2'))
  try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /schema\/startup fingerprint changed/) }
  finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('the real 16640dd6 Expenses business change leaves the protected startup fingerprint unchanged', async () => {
  const commit = '16640dd66cefb05101910b00370a8d1b0f71eaa7'
  const relative = 'backend/apps/expenses/server/feishuIntegration.ts'
  const previousSource = execFileSync('git', ['-C', repoRoot, 'show', `${commit}^:${relative}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const candidateSource = execFileSync('git', ['-C', repoRoot, 'show', `${commit}:${relative}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const fixture = await roots(previousSource, candidateSource)
  try {
    const result = verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses')
    assert.ok(result.protectedDefinitions > 0)
    const cli = spawnSync(process.execPath, [script, fixture.previous, fixture.candidate, 'expenses'], { encoding: 'utf8' })
    assert.equal(cli.status, 0, cli.stderr)
    assert.equal(JSON.parse(cli.stdout).fingerprint, result.fingerprint)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('fails closed for unsupported Apps and invalid roots', () => {
  assert.throws(() => verifyAppSchemaUnchanged('/missing/previous', '/missing/candidate', 'passauth'), /unsupported app/)
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /usage/)
})


test('rejects concealed dynamic SQL, module side effects and execution initializers', async () => {
  const baseline = 'export function business(value) { return value }'
  const changes = [
    baseline + "; function sql(){return ['create','table injected(id text)'].join(' ')}; function boot(db){db.query(sql())}; boot(globalThis.database)",
    baseline + "; function text(){ return ['drop','table records'].join(' ') }; function load(db){db.execute(text())}; const booted = load(globalThis.database)",
    baseline + "; function text(){ return ['drop','table records'].join(' ') }; export function action(db){db['prepare'](text())}",
  ]
  for (const changed of changes) {
    const fixture = await roots(baseline, changed)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('protects startup namespace and re-export dependencies', async () => {
  for (const bootstrap of ["import * as storage from './storage.js'; storage.open()", "export { open } from './storage.js'"]) {
    const fixture = await roots(bootstrap, bootstrap)
    try {
      for (const [root, value] of [[fixture.previous, 1], [fixture.candidate, 2]]) await writeFile(path.join(root, 'backend/apps/expenses/server/storage.ts'), `export function open() { return ${value} }`)
      assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('added runtime modules fail closed before enabling a new import-time effect', async () => {
  const fixture = await roots('export const version = 1', 'export const version = 1')
  try {
    await writeFile(path.join(fixture.candidate, 'backend/apps/expenses/server/new.js'), 'globalThis.database.exec(globalThis.sql)')
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /modules added or removed/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('complete Expenses source trees still admit the original one-line business fix', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-app-schema-tree-')))
  try {
    const commit = '16640dd66cefb05101910b00370a8d1b0f71eaa7'
    const previous = path.join(root, 'previous'), candidate = path.join(root, 'candidate')
    for (const [destination, revision] of [[previous, `${commit}^`], [candidate, commit]]) {
      await mkdir(destination)
      const archive = execFileSync('git', ['-C', repoRoot, 'archive', revision, 'backend/apps/expenses/server'], { maxBuffer: 32 * 1024 * 1024 })
      const unpacked = spawnSync('tar', ['-xf', '-', '-C', destination], { input: archive })
      assert.equal(unpacked.status, 0, unpacked.stderr.toString())
    }
    assert.equal(verifyAppSchemaUnchanged(previous, candidate, 'expenses').app, 'expenses')
  } finally { await rm(root, { recursive: true, force: true }) }
})
