import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'
import { writeSchemaFixture, forwardSchemaScript } from './deploy-production-fixtures.mjs'

test('forward-only schema gate accepts only additive SQLite DDL and appended additive Stoka migrations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/platform/server/db/schema.ts'),
      `export const SQL = \`create table if not exists shared_accounts (id text primary key); create table if not exists bootstrap_markers (id text primary key);\`\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/stoka/drizzle/0002_additive.sql'),
      [
        'CREATE TABLE "restore_markers" ("id" text PRIMARY KEY NOT NULL, "created_by" text);',
        'ALTER TABLE "restore_markers" ADD CONSTRAINT "restore_markers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;',
        'CREATE INDEX "idx_restore_markers" ON "restore_markers" ("id");',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /additive/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate refines constraints only on tables created in the same pending release', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-pending-constraints-'))
  const create = 'CREATE TABLE "new_snapshots" ("id" text PRIMARY KEY, "actor_id" text); ALTER TABLE "new_snapshots" ADD CONSTRAINT "new_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "users"("id");'
  const drop = 'ALTER TABLE "new_snapshots" DROP CONSTRAINT "new_actor_fk";'
  try {
    for (const scenario of ['pending', 'already-applied', 'cascade', 'unknown', 'old-table', 'repeat-drop', 'data-write', 'column-drop', 'mixed-action', 'mixed-column-action']) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const migration = 'backend/apps/stoka/drizzle/0002_snapshots.sql'
      await writeFile(path.join(release, migration), create)
      if (scenario === 'already-applied') await writeFile(path.join(previous, migration), create)
      let next = drop + ' ALTER TABLE "new_snapshots" ADD CONSTRAINT "new_id_check" CHECK ("id" <> \'\');'
      if (scenario === 'cascade') next = drop.replace(';', ' CASCADE;')
      if (scenario === 'unknown') next = drop.replace('new_actor_fk', 'unknown_fk')
      if (scenario === 'old-table') next = 'CREATE TABLE IF NOT EXISTS "users" ("id" text); ALTER TABLE "users" ADD CONSTRAINT "new_actor_fk" CHECK ("id" <> \'\'); ALTER TABLE "users" DROP CONSTRAINT "new_actor_fk";'
      if (scenario === 'repeat-drop') next = drop + drop
      if (scenario === 'data-write') next = drop + ' DELETE FROM "new_snapshots";'
      if (scenario === 'column-drop') next = drop + ' ALTER TABLE "new_snapshots" DROP COLUMN "actor_id";'
      if (scenario === 'mixed-action') next = 'ALTER TABLE "new_snapshots" ADD CONSTRAINT "safe" CHECK ("actor_id" <> \'\'), DROP COLUMN "actor_id";'
      if (scenario === 'mixed-column-action') next = 'ALTER TABLE "users" ADD COLUMN "safe" text, DROP COLUMN "id";'
      await writeFile(path.join(release, 'backend/apps/stoka/drizzle/0003_refine.sql'), next)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
      if (scenario === 'pending') assert.equal(result.status, 0, result.stderr)
      else {
        assert.notEqual(result.status, 0, scenario)
        assert.match(result.stderr, /unsafe|destructive/i, scenario)
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the audited FormDesk subject-stamp unique index on the existing table', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-index-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseSource = [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key, kind text, service_company_id text);`)',
    'export function createRepository() { return {} }',
    '',
  ].join('\n')
  const indexSource = (indexName = 'signing_presets_service_company_stamp_unique') => [
    baseSource,
    `db.exec("create unique index if not exists ${indexName} on signing_presets(service_company_id) where kind = 'stamp' and service_company_id <> ''")`,
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousSource = path.join(previous, 'backend/apps/formdesk/server/repository.ts')
    const releaseSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(previousSource, baseSource)
    await writeFile(releaseSource, indexSource())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(releaseSource, indexSource('signing_presets_other_unique'))
    const changedIndex = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedIndex.status, 0)
    assert.match(changedIndex.stderr, /additive|schema|unique|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores commented ensureColumn calls when detecting removed DDL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-ensure-column-comment-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const createUsers = 'db.exec(`create table if not exists users (id text primary key);`)'
  const ensureRole = "ensureColumn(db, 'users', 'role', \"role text not null default 'user'\")"
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${createUsers}\n${ensureRole}\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${createUsers}\n/* ${ensureRole} */\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /removed|rewrote|ddl|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate admits only the complete immutable-image trigger on a new FormDesk table', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-image-trigger-'))
  const trigger = "create trigger if not exists document_export_images_immutable before update on document_export_image_assets begin select raise(abort, 'IMMUTABLE_DOCUMENT_IMAGE'); end;"
  const table = 'create table if not exists document_export_image_assets (digest text primary key, data_url text not null);'
  try {
    for (const [name, sql, existing, app, passes] of [
      ['new-table', trigger, '', 'formdesk', true],
      ['existing-table', trigger, table, 'formdesk', false],
      ['existing-table-variant', trigger, 'create table if not exists document_export_image_assets (digest text primary key);', 'formdesk', false],
      ['existing-without-if', trigger, 'create table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-qualified', trigger, 'create table main.document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-quoted', trigger, 'create table "main"."document_export_image_assets" (digest text);', 'formdesk', false],
      ['existing-brackets', trigger, 'create table [main].[document_export_image_assets] (digest text);', 'formdesk', false],
      ['existing-backticks', trigger, 'create table `main`.`document_export_image_assets` (digest text);', 'formdesk', false],
      ['existing-temp', trigger, 'create temp table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-block-comment-semicolon', trigger, '/* note; */ create table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-line-comment-semicolon', trigger, '-- note;\ncreate table document_export_image_assets (digest text);', 'formdesk', false],
      ['wrong-app', trigger, '', 'seal', false],
      ['missing-end', trigger.replace(' end;', ''), '', 'formdesk', false],
      ['additional-body', trigger.replace('; end;', '; select 1; end;'), '', 'formdesk', false],
      ['additional-statement', trigger + ' select 1;', '', 'formdesk', false],
      ['changed-event', trigger.replace('before update', 'before insert'), '', 'formdesk', false],
      ['changed-target', trigger.replace('on document_export_image_assets', 'on users'), '', 'formdesk', false],
      ['changed-action', trigger.replace("raise(abort, 'IMMUTABLE_DOCUMENT_IMAGE')", '1'), '', 'formdesk', false],
    ]) {
      const previous = path.join(root, name, 'previous'), release = path.join(root, name, 'release')
      await writeSchemaFixture(previous); await writeSchemaFixture(release)
      const file = `backend/apps/${app}/server/repository.ts`
      const base = "db.exec('create table if not exists users (id text primary key);')\n"
      await writeFile(path.join(previous, file), base + (existing ? `db.exec(${JSON.stringify(existing)})\n` : ''))
      await writeFile(path.join(release, file), base + (existing ? `db.exec(${JSON.stringify(existing)})\n` : '') + `db.exec(${JSON.stringify(table)})\ndb.exec(${JSON.stringify(sql)})\n`)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(result.status === 0, passes, `${name}: ${result.stderr}`)
      if (!passes) assert.match(result.stderr, /unsafe|non-additive|forward/i, name)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('forward-only schema gate rejects new SQLite startup data mutations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dml-'))
  try {
    for (const [name, sql] of [
      ['delete', 'DELETE FROM users'],
      ['delete-comment', 'DELETE/**/FROM users'],
      ['update', "UPDATE users SET id = 'rewritten'"],
      ['insert', "INSERT INTO users(id) VALUES ('unexpected')"],
      ['replace', "REPLACE INTO users(id) VALUES ('unexpected')"],
      ['truncate', 'TRUNCATE TABLE users'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\ndb.exec(${JSON.stringify(sql)})\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects SQLite SQL assembled with concatenation or template interpolation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dynamic-'))
  try {
    for (const [name, dynamicSql] of [
      ['concatenation', "db.exec('delete ' + 'from users')"],
      ['template-interpolation', "const verb = 'delete'\ndb.exec(`${verb} from users`)"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\n${dynamicSql}\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|concaten|template|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows later SQL assignments and bound exec aliases', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dataflow-'))
  try {
    for (const [name, previousExtra, releaseExtra] of [
      [
        'later-assignment',
        "let sql\nsql = ['pragma', 'foreign_keys = on'].join(' ')\ndb.exec(sql)",
        "let sql\nsql = ['delete', 'from users'].join(' ')\ndb.exec(sql)",
      ],
      [
        'bound-alias',
        '',
        "const execute = db.exec.bind(db)\nexecute('delete ' + 'from users')",
      ],
      [
        'builder-dependency',
        "function buildSql() { return ['pragma', 'foreign_keys = on'].join(' ') }\ndb.exec(buildSql())",
        "function buildSql() { return ['delete', 'from users'].join(' ') }\ndb.exec(buildSql())",
      ],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const schemaPrefix = 'db.exec(`create table if not exists users (id text primary key);`)'
      await writeFile(
        path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
        `${schemaPrefix}\n${previousExtra}\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `${schemaPrefix}\n${releaseExtra}\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows startup helper aliases, computed sinks, and call/apply invocation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-adversarial-sinks-'))
  try {
    for (const [name, releaseStartup] of [
      [
        'helper-alias',
        [
          "function destructiveHelper(db) { db.exec('delete from users') }",
          'function ensureSchema(db) {',
          '  const alias = destructiveHelper',
          '  alias(db)',
          '}',
        ].join('\n'),
      ],
      ['computed-exec', "function ensureSchema(db) { db['exec']('delete from users') }"],
      ['exec-call', "function ensureSchema(db) { db.exec.call(db, 'delete from users') }"],
      ['exec-apply', "function ensureSchema(db) { db.exec.apply(db, ['delete from users']) }"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const baseline = [
        'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }',
        'export function createRepository(db) { ensureSchema(db) }',
        '',
      ].join('\n')
      await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        [
          'function createUsers(db) { db.exec(`create table if not exists users (id text primary key);`) }',
          releaseStartup,
          'export function createRepository(db) { createUsers(db); ensureSchema(db) }',
          '',
        ].join('\n'),
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /data|mutation|dynamic|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects dynamic DB methods, destructured sinks, and unresolved DB callback flow', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-dynamic-call-flow-'))
  try {
    for (const [name, releaseStartup] of [
      [
        'dynamic-method',
        [
          "const method = ['ex', 'ec'].join('')",
          "function ensureSchema(db) { db[method]('delete from users') }",
        ].join('\n'),
      ],
      [
        'destructured-exec',
        "function ensureSchema(db) { const { exec } = db; exec('delete from users') }",
      ],
      [
        'higher-order-callback',
        [
          'function invoke(callback, db) { callback(db) }',
          "function destructiveHelper(db) { db.exec('delete from users') }",
          'function ensureSchema(db) { invoke(destructiveHelper, db) }',
        ].join('\n'),
      ],
      [
        'unresolved-db-helper',
        'function ensureSchema(db) { unknownMigrationRunner(db) }',
      ],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const baseline = [
        'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }',
        'export function createRepository(db) { ensureSchema(db) }',
        '',
      ].join('\n')
      await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        [
          'function createUsers(db) { db.exec(`create table if not exists users (id text primary key);`) }',
          releaseStartup,
          'export function createRepository(db) { createUsers(db); ensureSchema(db) }',
          '',
        ].join('\n'),
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|data|mutation|unsafe|unresolved|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows renamed relative imports and re-exported startup helpers across cycles', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { exportedMigration as runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      [
        "import { cycleMarker } from './migrationCycle'",
        "function destructiveMigration() { Boolean(cycleMarker); db.exec('delete from users') }",
        'export { destructiveMigration as exportedMigration }',
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationCycle.ts'),
      [
        "import { exportedMigration } from './migrationHelper'",
        "export const cycleMarker = typeof exportedMigration === 'function'",
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|data|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate accepts reachable additive relative helpers without flagging external startup calls', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-safe-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { recordStartup } from '@vendor/metrics'",
        "import { type RuntimeOnlyType } from './typeOnlyHelper'",
        "import { addAuditTable as runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; recordStartup(); Boolean({} as RuntimeOnlyType); { const runMigration = recordStartup; runMigration() }; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/typeOnlyHelper.ts'),
      "export interface RuntimeOnlyType {}\ndb.exec('delete from users')\n",
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      [
        "export function runtimeOnlyCleanup() { db.exec('delete from users') }",
        'function createAuditTable() {',
        '  db.exec(`create table if not exists repository_audit (id text primary key);`)',
        '}',
        'export { createAuditTable as addAuditTable }',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /repository_audit/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate scans relative side-effect imports and their top-level call graph', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-side-effect-import-'))
  try {
    for (const [name, helperSource] of [
      ['direct', "db.exec('delete from users')\n"],
      ['top-level-helper', "function runMigration() { db.exec('delete from users') }\nrunMigration()\n"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
        `export function createRepository() { ${safeSchema} }\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `import './migrationHelper.js'\nexport function createRepository() { ${safeSchema} }\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
        helperSource,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /delete|data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for startup-reachable relative dynamic imports', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-dynamic-import-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema}; import('./migrationHelper.js') }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      "db.exec('delete from users')\n",
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|import|unresolved|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for a new unresolved relative imported startup call', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-unresolved-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      'export const runMigration = migrationFactory()\n',
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|import|unresolved|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects newly reachable DROP VIEW and unknown DROP object statements', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-drop-object-'))
  try {
    for (const [name, sql] of [
      ['view', 'DROP VIEW IF EXISTS user_summary'],
      ['unknown-object', 'DROP POLICY IF EXISTS user_policy'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\ndb.exec(${JSON.stringify(sql)})\n`,
      )
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /drop|ddl|unsafe|additive|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate permits traversed inline collection callbacks but still scans their SQL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-inline-callback-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safe = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  const rows = [{ id: 1 }]',
    '  rows.forEach((row) => { Boolean(row.id) })',
    '}',
    'export function createRepository(db) { ensureSchema(db) }',
    '',
  ].join('\n')
  const named = (sql = '') => [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  function mapCase(row) {',
    '    Boolean(row.id)',
    sql,
    '  }',
    '  const batchCases = [{ id: 1 }]',
    '  batchCases.map(mapCase)',
    '}',
    'export function createRepository(db) { ensureSchema(db) }',
    '',
  ].filter(Boolean).join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), safe)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      safe.replace('Boolean(row.id)', 'Boolean(row.id); const label = String(row.id); Boolean(label)'),
    )
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      safe.replace('Boolean(row.id)', "Boolean(row.id); db.exec('delete from users')"),
    )
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|mutation|unsafe|forward/i)

    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), named())
    await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), named('    const label = String(row.id); Boolean(label)'))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), named("    db.exec('delete from users')"))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores unreachable assignments and permits destructive startup SQL removal only', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-reachability-'))
  try {
    const unreachablePrevious = path.join(root, 'unreachable', 'previous')
    const unreachableRelease = path.join(root, 'unreachable', 'release')
    await writeSchemaFixture(unreachablePrevious)
    await writeSchemaFixture(unreachableRelease)
    const safeStartup = [
      "let sql = 'pragma foreign_keys = on'",
      'function ensureSchema(db) {',
      '  db.exec(`create table if not exists users (id text primary key);`)',
      '  db.exec(sql)',
      '}',
      'export function createRepository(db) { ensureSchema(db) }',
      '',
    ].join('\n')
    await writeFile(path.join(unreachablePrevious, 'backend/apps/formdesk/server/repository.ts'), safeStartup)
    await writeFile(
      path.join(unreachableRelease, 'backend/apps/formdesk/server/repository.ts'),
      safeStartup.replace(
        'function ensureSchema',
        "function runtimeOnly() { sql = 'delete from users' }\nfunction ensureSchema",
      ),
    )
    const unreachable = spawnSync(process.execPath, [forwardSchemaScript, unreachablePrevious, unreachableRelease], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(unreachable.status, 0, unreachable.stderr)

    const removalPrevious = path.join(root, 'removal', 'previous')
    const removalRelease = path.join(root, 'removal', 'release')
    await writeSchemaFixture(removalPrevious)
    await writeSchemaFixture(removalRelease)
    const source = (includeDelete) => [
      'function ensureSchema(db) {',
      '  db.exec(`create table if not exists users (id text primary key);`)',
      includeDelete ? "  db.exec('delete from users')" : '',
      '}',
      'export function createRepository(db) { ensureSchema(db) }',
      '',
    ].filter(Boolean).join('\n')
    await writeFile(path.join(removalPrevious, 'backend/apps/formdesk/server/repository.ts'), source(true))
    await writeFile(path.join(removalRelease, 'backend/apps/formdesk/server/repository.ts'), source(false))
    const removal = spawnSync(process.execPath, [forwardSchemaScript, removalPrevious, removalRelease], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(removal.status, 0, removal.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores normal runtime Repository DML outside the startup call graph', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-runtime-dml-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const startup = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '}',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${startup}\nfunction updateBusinessRecord(db) { db.prepare('update users set id = ? where id = ?').run('a', 'b') }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${startup}\nfunction updateBusinessRecord(db) { db.prepare('delete from users where id = ?').run('a') }\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate separates imported class methods from construction and class evaluation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-runtime-class-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const repositorySource = [
    "import { RuntimeRepository } from './repositoryRuntime.js'",
    "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }",
    'export function createRepository(db) { ensureSchema(db); return new RuntimeRepository(db) }',
    '',
  ].join('\n')
  const runtimeSource = (businessSql) => [
    'export class RuntimeRepository {',
    '  constructor(readonly db) {}',
    `  updateBusinessRecord() { this.db.prepare('${businessSql}').run('a') }`,
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repository.ts'), repositorySource)
    }
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource('update users set id = ?'))
    await writeFile(path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource('delete from users where id = ?'))

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate checks Richer migration additions and rejects unsafe or rewritten history', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-richer-schema-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    for (const tree of [previous, release]) {
      const directory = path.join(tree, 'backend/apps/richer/drizzle')
      await mkdir(directory, { recursive: true })
      await writeFile(path.join(directory, '0001_base.sql'), 'CREATE TABLE "users" ("id" text PRIMARY KEY);')
    }
    const next = path.join(release, 'backend/apps/richer/drizzle/0002_added.sql')
    await writeFile(next, 'CREATE TABLE "new_records" ("id" text PRIMARY KEY);')
    const run = () => spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
    const accepted = run()
    assert.equal(accepted.status, 0, accepted.stderr)
    assert.ok(JSON.parse(accepted.stdout).additions.some(item => item.database === 'richer' && item.filename === '0002_added.sql'))
    await writeFile(next, 'DROP TABLE "users";')
    assert.notEqual(run().status, 0)
    await writeFile(next, 'CREATE TABLE "new_records" ("id" text PRIMARY KEY);')
    await writeFile(path.join(release, 'backend/apps/richer/drizzle/0001_base.sql'), 'CREATE TABLE "users" ("id" integer);')
    assert.notEqual(run().status, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Folio consumer readiness initialization admits only static additive table creation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-folio-schema-'))
  const previous = path.join(root, 'previous'), release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const dir = path.join(release, 'backend/apps/folio/server')
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, 'consumerReadiness.ts')
    const repository = path.join(dir, 'repository.ts')
    const beforeRepository = `import { DatabaseSync } from 'node:sqlite'
export function createRepository(path) { const db = new DatabaseSync(path); db.exec('create table if not exists old (id text)'); return {} }`
    const afterRepository = beforeRepository.replace("import { DatabaseSync }", "import { createConsumerReadiness } from './consumerReadiness.js'\nimport { DatabaseSync }").replace('return {}', 'const consumerReadiness = createConsumerReadiness(db); return { ready: consumerReadiness.ready }')
    const previousDir = path.join(previous, 'backend/apps/folio/server')
    await mkdir(previousDir, { recursive: true })
    await writeFile(path.join(previousDir, 'repository.ts'), beforeRepository)
    await writeFile(repository, afterRepository)
    const source = sql => `export function createConsumerReadiness(db) { db.exec(${sql}); return { record() { db.prepare('insert into x values (?)').run(1) } } }`
    const run = () => spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
    await writeFile(file, source('`create table if not exists a (id text); create table if not exists b (id text)`'))
    const accepted = run()
    assert.equal(accepted.status, 0, accepted.stderr)
    assert.equal(JSON.parse(accepted.stdout).additions.filter(x => x.database === 'folio').length, 2)
    for (const [label, changed] of [
      ['missing call', afterRepository.replace('createConsumerReadiness(db)', 'undefined')],
      ['dynamic call', afterRepository.replace('createConsumerReadiness(db)', 'globalThis["createConsumerReadiness"](db)')],
      ['wrong connection', afterRepository.replace('createConsumerReadiness(db)', 'createConsumerReadiness(other)')],
      ['reassigned connection', afterRepository.replace('const db =', 'let db =').replace('const consumerReadiness', 'db = other; const consumerReadiness')],
      ['unknown alias', afterRepository.replace('createConsumerReadiness(db)', 'createConsumerReadiness(alias)')],
      ['wrong import', afterRepository.replace('./consumerReadiness.js', './other.js')],
      ['extra call', afterRepository.replace('const consumerReadiness', 'dangerous(); const consumerReadiness')],
      ['historical DDL rewrite', afterRepository.replace('old (id text)', 'old (id integer)')],
      ['conditional call', afterRepository.replace('const consumerReadiness = createConsumerReadiness(db);', 'if (path) createConsumerReadiness(db);')],
      ['unreachable call', afterRepository.replace('const consumerReadiness = createConsumerReadiness(db); return { ready: consumerReadiness.ready }', 'return {}; const consumerReadiness = createConsumerReadiness(db);')],
      ['return side effect', afterRepository.replace('return { ready:', 'return { extra: dangerous(), ready:')],
    ]) {
      await writeFile(repository, changed)
      assert.notEqual(run().status, 0, label)
    }
    await writeFile(repository, afterRepository)
    await writeFile(path.join(previousDir, 'repository.ts'), afterRepository)
    await writeFile(path.join(previousDir, 'consumerReadiness.ts'), source('`create table if not exists a (id text)`'))
    await writeFile(file, source('`create table if not exists a (id integer)`'))
    assert.notEqual(run().status, 0, 'historical helper DDL rewrite')
    await rm(path.join(previousDir, 'consumerReadiness.ts'))
    await writeFile(path.join(previousDir, 'repository.ts'), beforeRepository)
    for (const sql of ['`create table if not exists a (id text); delete from a`', '`create table if not exists ${name} (id text)`', 'sql']) {
      await writeFile(file, source(sql))
      assert.notEqual(run().status, 0, sql)
    }
    await writeFile(file, source('`create table if not exists a (id text)`').replace('return {', 'db.exec("delete from a"); return {'))
    assert.notEqual(run().status, 0)
    await writeFile(file, source('`create table if not exists a (id text)`') + '\ndb.exec("delete from a")')
    assert.notEqual(run().status, 0, 'top-level execution')
    await writeFile(file, source('`create table if not exists a (id text)`').replace('db)', 'db = dangerous())'))
    assert.notEqual(run().status, 0, 'parameter initializer')
  } finally { await rm(root, { recursive: true, force: true }) }
})
