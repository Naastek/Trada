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

test('tracks factory setup and only the returned method called during startup', async () => {
  const baseline = `
    function createService() {
      const startupSetting = 'stable'
      function requestOnly() { return 'old request behavior' }
      return {
        start() { return startupSetting },
        request() { return requestOnly() },
      }
    }
    const service = createService()
    const alias = service
    alias.start()
  `
  const allowed = await roots(baseline, baseline.replace('old request behavior', 'new request behavior'))
  try { assert.equal(verifyAppSchemaUnchanged(allowed.previous, allowed.candidate, 'expenses').app, 'expenses') }
  finally { await rm(allowed.root, { recursive: true, force: true }) }

  const blocked = await roots(baseline, baseline.replace("'stable'", "'changed'"))
  try { assert.throws(() => verifyAppSchemaUnchanged(blocked.previous, blocked.candidate, 'expenses'), /fingerprint changed/) }
  finally { await rm(blocked.root, { recursive: true, force: true }) }
})

test('tracks immediate class methods through an alias and keeps shadowed delayed values isolated', async () => {
  const baseline = `
    class Boot {
      constructor() { this.config = 'stable' }
      start() { return this.config + ' ready' }
      requestOnly() { return 'old request behavior' }
    }
    const boot = new Boot()
    const alias = boot
    alias.start()
    function later() {
      const alias = { start() { return 'shadow old' } }
      setTimeout(() => alias.start(), 1)
    }
  `
  const allowed = await roots(baseline, baseline.replace('old request behavior', 'new request behavior').replace('shadow old', 'shadow new'))
  try { assert.equal(verifyAppSchemaUnchanged(allowed.previous, allowed.candidate, 'expenses').app, 'expenses') }
  finally { await rm(allowed.root, { recursive: true, force: true }) }

  const blocked = await roots(baseline, baseline.replace("' ready'", "' changed'"))
  try { assert.throws(() => verifyAppSchemaUnchanged(blocked.previous, blocked.candidate, 'expenses'), /fingerprint changed/) }
  finally { await rm(blocked.root, { recursive: true, force: true }) }
})

test('keeps delayed timer bodies out of startup while retaining unknown callback and dynamic SQL hazards', async () => {
  const baseline = `
    function boot() {
      setInterval(() => delayedBusiness('old'), 10)
      unknownRegister(() => immediateBusiness('stable'))
    }
    boot()
  `
  const delayed = await roots(baseline, baseline.replace("delayedBusiness('old')", "delayedBusiness('new')"))
  try { assert.equal(verifyAppSchemaUnchanged(delayed.previous, delayed.candidate, 'expenses').app, 'expenses') }
  finally { await rm(delayed.root, { recursive: true, force: true }) }

  const callback = await roots(baseline, baseline.replace("immediateBusiness('stable')", "immediateBusiness('changed')"))
  try { assert.throws(() => verifyAppSchemaUnchanged(callback.previous, callback.candidate, 'expenses'), /fingerprint changed/) }
  finally { await rm(callback.root, { recursive: true, force: true }) }

  const dynamicSql = await roots(baseline, `${baseline}\nfunction laterMigration(db, sql) { db['exec'](sql) }`)
  try { assert.throws(() => verifyAppSchemaUnchanged(dynamicSql.previous, dynamicSql.candidate, 'expenses'), /fingerprint changed/) }
  finally { await rm(dynamicSql.root, { recursive: true, force: true }) }
})

test('includes IIFEs, synchronous callbacks and Promise continuations in startup analysis', async () => {
  const baseline = `
    (() => immediate('iife stable'))()
    ;[1].forEach(() => immediate('collection stable'))
    Promise.resolve().then(() => immediate('promise stable'))
  `
  for (const changed of [
    baseline.replace('iife stable', 'iife changed'),
    baseline.replace('collection stable', 'collection changed'),
    baseline.replace('promise stable', 'promise changed'),
  ]) {
    const fixture = await roots(baseline, changed)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('the full Folio server tree admits 53c30bbb to fa99e4fd without a Folio exception', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-app-schema-folio-tree-')))
  try {
    const previous = path.join(root, 'previous'), candidate = path.join(root, 'candidate')
    for (const [destination, revision] of [[previous, '53c30bbb'], [candidate, 'fa99e4fd']]) {
      await mkdir(destination)
      const archive = execFileSync('git', ['-C', repoRoot, 'archive', revision, 'backend/apps/folio/server'], { maxBuffer: 64 * 1024 * 1024 })
      const unpacked = spawnSync('tar', ['-xf', '-', '-C', destination], { input: archive })
      assert.equal(unpacked.status, 0, unpacked.stderr.toString())
    }
    assert.equal(verifyAppSchemaUnchanged(previous, candidate, 'folio').app, 'folio')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('fails closed for class evaluation shapes the startup model cannot safely decompose', async () => {
  const fixtures = [
    [
      "class Boot { constructor() {} static { globalThis.db.exec('create table records_v1(id text)') } }",
      "class Boot { constructor() {} static { globalThis.db.exec('create table records_v2(id text)') } }",
    ],
    [
      "class Boot { constructor() {} [globalThis.db.exec('create table records_v1(id text)')]() {} }",
      "class Boot { constructor() {} [globalThis.db.exec('create table records_v2(id text)')]() {} }",
    ],
    [
      "@globalThis.db.exec('create table records_v1(id text)') class Boot { constructor() {} }",
      "@globalThis.db.exec('create table records_v2(id text)') class Boot { constructor() {} }",
    ],
    [
      "class Boot extends globalThis.makeBase('v1') { constructor() { super() } }",
      "class Boot extends globalThis.makeBase('v2') { constructor() { super() } }",
    ],
  ]
  for (const [before, after] of fixtures) {
    const fixture = await roots(before, after)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('follows imported helpers through IIFEs and immediate callbacks', async () => {
  const scenarios = [
    '(() => helper())()',
    'new Promise(() => helper())',
    ';[1].forEach(() => helper())',
  ]
  for (const expression of scenarios) {
    const fixture = await rootsWithModules(`import { helper } from './helper.js'\n${expression}`, `import { helper } from './helper.js'\n${expression}`, {
      'helper.ts': "export function helper() { return 'old startup behavior' }",
    }, {
      'helper.ts': "export function helper() { return 'new startup behavior' }",
    })
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /helper\.ts::helper/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('fails closed for imported, computed and destructured factory methods at startup', async () => {
  const serviceBefore = `export function createService() { return { start() { return 'old startup write' }, request() { return 'old request' } } }`
  const serviceAfter = serviceBefore.replace('old startup write', 'new startup write')
  const cases = [
    {
      feature: "import { createService } from './service.js'\nconst service = createService()\nservice.start()",
      modules: { 'service.ts': serviceBefore },
      candidateModules: { 'service.ts': serviceAfter },
    },
    {
      feature: "function createService() { return { start() { return 'old startup write' }, request() { return 'old request' } } }\nconst service = createService()\nconst method = 'start'\nservice[method]()",
      modules: {},
      candidateModules: {},
      candidateFeature: "function createService() { return { start() { return 'new startup write' }, request() { return 'old request' } } }\nconst service = createService()\nconst method = 'start'\nservice[method]()",
    },
    {
      feature: "function createService() { return { start() { return 'old startup write' }, request() { return 'old request' } } }\nconst { start } = createService()\nstart()",
      modules: {},
      candidateModules: {},
      candidateFeature: "function createService() { return { start() { return 'new startup write' }, request() { return 'old request' } } }\nconst { start } = createService()\nstart()",
    },
    {
      feature: "function createService() { return { start() { return 'old startup write' }, request() { return 'old request' } } }\nconst service = createService()\nconst { start } = service\nstart()",
      modules: {},
      candidateModules: {},
      candidateFeature: "function createService() { return { start() { return 'new startup write' }, request() { return 'old request' } } }\nconst service = createService()\nconst { start } = service\nstart()",
    },
    {
      feature: "function createService() { return { start() { return 'old startup write' }, request() { return 'old request' } } }\nconst service = globalThis.enabled ? createService() : createService()\nservice.start()",
      modules: {},
      candidateModules: {},
      candidateFeature: "function createService() { return { start() { return 'new startup write' }, request() { return 'old request' } } }\nconst service = globalThis.enabled ? createService() : createService()\nservice.start()",
    },
  ]
  for (const item of cases) {
    const fixture = await rootsWithModules(item.feature, item.candidateFeature ?? item.feature, item.modules, item.candidateModules)
    try { assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/) }
    finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('admits new pure helper imports, moves and removals without changing startup work',async()=>{
  const cases=[
    ['export function business(v){return v}',"import { helper } from './helper.js'; export function business(v){return helper(v)}",{}, {'helper.ts':"export interface CalculationSchema { schemaName: 'create table label' }; export const factor = 2; export function helper(v){return v*factor}"}],
    ["import { helper } from './old.js'; export function business(v){return helper(v)}","import { helper } from './new.js'; export function business(v){return helper(v)}",{'old.ts':'export function helper(v){return v*2}'},{'new.ts':'export function helper(v){return v*3}'}],
    ["export { helper } from './old.js'",'export function business(v){return v}',{'old.ts':'export function helper(v){return v}'},{}],
  ]
  for(const [before,after,oldModules,newModules]of cases){
    const f=await rootsWithModules(before,after,oldModules,newModules,'calculator')
    try{assert.equal(verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator').app,'calculator')}
    finally{await rm(f.root,{recursive:true,force:true})}
  }
})

test('admits literal Express routes with existing authorization and delayed handlers',async()=>{
  const before="import express from 'express'; function requireActor(req){if(!req.actor)throw Error('401')}; export function createApp(){const app=express(); app.use(authenticate); return app}"
  const after=before.replace('return app',"app.post('/api/new', (req,res)=>{requireActor(req);res.json(compute(req.body))}); return app")
  const f=await rootsWithModules(before,"import { compute } from './helper.js';"+after,{}, {'helper.ts':'export function compute(input){return input.value*2}'},'calculator')
  try{assert.equal(verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator').app,'calculator')}
  finally{await rm(f.root,{recursive:true,force:true})}
})

test('new runtime modules retain DDL, loading, class and top-level execution gates',async()=>{
  const hazards=[
    "globalThis.db.exec('create table x(id text)')",
    "export function handler(db){db.exec('create table x(id text)')}",
    'export function handler(db,sql){db.exec(sql)}',
    'export namespace Hidden { export const value = run() }',
    'export class Service { static value = run() }',
    '@decorate export class Service {}',
    "export function handler(){return import('./hidden.js')}",
    'export const value = readFileSync(file)',
  ]
  for(const source of hazards){
    const f=await rootsWithModules('export function run(v){return v}',"import './new.js'; export function run(v){return v}",{}, {'new.ts':source},'calculator')
    try{assert.throws(()=>verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator'),/startup review required/)}
    finally{await rm(f.root,{recursive:true,force:true})}
  }
})

test('route allowance cannot hide startup calls, reassigned receivers, middleware factories or dynamic SQL',async()=>{
  const before="import express from 'express'; export function createApp(){const app=express(); return app}"
  const changes=[
    "app.get('/new', buildHandler());",
    "app.get('/new', (req,res)=>db.exec(globalThis.sql));",
    "app.get('/new', (req,res)=>db.exec('create table hidden(id text)'));",
    "app.get('/new', (req,res)=>import('./hidden.js'));",
    "app.get = dangerous; app.get('/new', handler);",
    "const alias=app; alter(alias); app.get('/new', handler);",
    'app.get(dynamicPath, handler);',
  ]
  for(const change of changes){
    const f=await roots(before,before.replace('return app',change+'return app'),'calculator')
    try{assert.throws(()=>verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator'),/schema\/startup fingerprint changed/,change)}
    finally{await rm(f.root,{recursive:true,force:true})}
  }
})

test('new static import cannot activate previously dormant existing initialization',async()=>{
  const f=await rootsWithModules('export function handler(){return 1}',"import './dormant.js'; export function handler(){return 1}",{'dormant.ts':'globalThis.db.exec(globalThis.sql)'},{'dormant.ts':'globalThis.db.exec(globalThis.sql)'},'calculator')
  try{assert.throws(()=>verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator'),/schema\/startup fingerprint changed/)}
  finally{await rm(f.root,{recursive:true,force:true})}
})


test('Express receiver aliases and shadowed factories cannot hide immediate registration effects',async()=>{
  for(const setup of [
    "import express from 'express'; export function createApp(){const app=express(); const alias=app; alias.get=dangerous; return app}; createApp()",
    "import express from 'express'; export function createApp(express){const app=express(); return app}; createApp()",
    "import express from 'express'; export function createApp({express}){const app=express(); return app}; createApp()",
  ]){
    const f=await roots(setup,setup.replace('return app',"app.get('/new',handler); return app"),'calculator')
    try{assert.throws(()=>verifyAppSchemaUnchanged(f.previous,f.candidate,'calculator'),/fingerprint changed/)}
    finally{await rm(f.root,{recursive:true,force:true})}
  }
})


test('handles declarations without initializers and still rejects startup changes', async () => {
  const before = `let pending; export class Integration { constructor(db) { db.exec('create table records(id text)') } matches(value) { return value === 'old' } }`
  const fixture = await roots(before, before.replace("value === 'old'", "value === 'new'"))
  try {
    assert.equal(verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses').app, 'expenses')
    await writeFile(path.join(fixture.candidate, 'backend/apps/expenses/server/feature.ts'), before.replace('records(id text)', 'records(id text, amount integer)'))
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'expenses'), /fingerprint changed/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('shared backend packages admit non-DDL helper changes while catching DDL changes', async () => {
  const fixture = await roots('export function appHandler() { return 1 }', 'export function appHandler() { return 1 }', 'folio')
  try {
    const writeShared = async (root, rel, content) => {
      const target = path.join(root, rel)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content)
    }
    const barrel = "export * from './folioFields.js'\nexport * from './sequences.js'\n"
    const fieldsBefore = 'export function normalizeField(value: string) { return value.trim() }\n'
    const fieldsAfter = 'export function normalizeField(value: string) { return value.trim().toLowerCase() }\n'
    const seqBefore = "export function ensureSeq(db: any) { return db.query('CREATE TABLE IF NOT EXISTS seq(id text)') }\n"
    const seqAfter = "export function ensureSeq(db: any) { return db.query('CREATE TABLE IF NOT EXISTS seq(id text, v int)') }\n"
    const capBefore = "export function computeKey(x: string) { return x }\nexport function createCap(db: any) { db.exec('CREATE TABLE IF NOT EXISTS cap(k text)') }\n"
    const capHelperAfter = capBefore.replace('return x', 'return x.trim()')
    const capDdlAfter = capBefore.replace('cap(k text)', 'cap(k text, v int)')

    for (const root of [fixture.previous, fixture.candidate]) {
      await writeShared(root, 'packages/trada-core-db/src/index.ts', barrel)
      await writeShared(root, 'packages/trada-core-db/src/folioFields.ts', fieldsBefore)
      await writeShared(root, 'packages/trada-core-db/src/sequences.ts', seqBefore)
      await writeShared(root, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capBefore)
    }

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/folioFields.ts', fieldsAfter)
    await writeShared(fixture.candidate, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capHelperAfter)
    assert.equal(verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'folio').app, 'folio')

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/sequences.ts', seqAfter)
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'folio'), /fingerprint changed/)

    await writeShared(fixture.candidate, 'packages/trada-core-db/src/sequences.ts', seqBefore)
    await writeShared(fixture.candidate, 'trada/foundation/backend-kit/src/capabilityPermissions.ts', capDdlAfter)
    assert.throws(() => verifyAppSchemaUnchanged(fixture.previous, fixture.candidate, 'folio'), /fingerprint changed/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})
