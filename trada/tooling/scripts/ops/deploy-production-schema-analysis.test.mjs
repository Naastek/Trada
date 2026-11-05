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

test('forward-only schema gate checks class startup effects without treating business methods as startup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-class-startup-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const repositorySource = [
    "import { RuntimeRepository } from './repositoryRuntime.js'",
    "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }",
    'export function createRepository(db) { ensureSchema(db); return new RuntimeRepository(db) }',
    '',
  ].join('\n')
  const cases = [
    ['constructor', "constructor(readonly db) { db.exec('drop table if exists users') }"],
    ['constructor method', "constructor(readonly db) { this.migrate() } migrate() { this.db.exec('drop table if exists users') }"],
    ['computed constructor method', "constructor(readonly db) { this['migrate']() } ['migrate']() { this.db.exec('drop table if exists users') }"],
    ['instance field', "migration = this.db.exec('delete from users'); constructor(readonly db) {}"],
    ['instance function field called by constructor', "migration = () => this.db.exec('delete from users'); constructor(readonly db) { this.migration() }"],
    ['static field', "static migration = db.exec('delete from users'); constructor(readonly db) {}"],
    ['static block', "static { db.exec('drop table if exists users') } constructor(readonly db) {}"],
    ['computed property name', "[db.exec('drop table if exists users')]() {} constructor(readonly db) {}"],
    ['dynamic constructor SQL', "constructor(readonly db) { db.exec(['drop', 'table users'].join(' ')) }"],
    ['unresolved constructor call', 'constructor(readonly db) { this[method](db) }'],
  ]
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repository.ts'), repositorySource)
    }
    const runtimePath = path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts')
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), 'export class RuntimeRepository { constructor(readonly db) {} }\n')
    for (const [name, memberSource] of cases) {
      await writeFile(runtimePath, `export class RuntimeRepository { ${memberSource} }\n`)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /unsafe|mutation|dynamic|drop|delete|unresolved|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows methods and accessors invoked on constructed instances', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-instance-calls-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeRuntime = 'export class RuntimeRepository { constructor(readonly db) {} migrate() {} get migration() { return true } }\n'
  const cases = [
    {
      name: 'direct instance method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'immediate temporary instance',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { new RuntimeRepository(db).migrate() }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'namespace imported class',
      repository: "import * as runtime from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new runtime.RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'factory returned instance',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nfunction makeRuntime(db) { return new RuntimeRepository(db) }\nexport function createRepository(db) { const repo = makeRuntime(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'inherited this method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "class Base { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } } export class RuntimeRepository extends Base {}\n",
    },
    {
      name: 'super method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "class Base { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } } export class RuntimeRepository extends Base { migrate() { super.migrate() } }\n",
    },
    {
      name: 'instance getter',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migration; return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} get migration() { this.db.exec('delete from users'); return true } }\n",
    },
    {
      name: 'unknown instance method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method](); return repo }\n",
      runtime: safeRuntime,
    },
  ]
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousRepository = "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { return new RuntimeRepository(db) }\n"
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), previousRepository)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), safeRuntime)
    for (const fixtureCase of cases) {
      await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), fixtureCase.repository)
      await writeFile(path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts'), fixtureCase.runtime)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.notEqual(result.status, 0, fixtureCase.name)
      assert.match(result.stderr, /unsafe|mutation|dynamic|delete|unresolved|forward/i, fixtureCase.name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate preserves inline callback and unresolved-call change detection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-callback-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }\n"
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousPath = path.join(previous, 'backend/apps/formdesk/server/repository.ts')
    const releasePath = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(previousPath, `${schema}function helper(callback) { callback() }\nexport function createRepository(db) { ensureSchema(db); helper(() => {}) }\n`)
    await writeFile(releasePath, `${schema}function helper(callback) { callback() }\nexport function createRepository(db) { ensureSchema(db); helper(() => db.exec('delete from users')) }\n`)
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0, 'inline callback')
    assert.match(result.stderr, /delete|unsafe|mutation|dynamic/i)

    const runtimeSource = 'export class RuntimeRepository { constructor(readonly db) {} }\n'
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource)
    }
    await writeFile(previousPath, "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method]('select 1') }\n")
    await writeFile(releasePath, "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method]('delete from users') }\n")
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0, 'changed unresolved call')
    assert.match(result.stderr, /unresolved|dynamic|unsafe/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate includes direct SQL added to the Repository startup entrypoint', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-repository-entrypoint-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '}',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${schema}\nexport function createRepository() { ensureSchema(db) }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${schema}\nexport function createRepository() { ensureSchema(db); db.exec(['delete', 'from users'].join(' ')) }\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /data|mutation|dynamic|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate excludes an uncalled repository projection helper but rejects a startup call to it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-projection-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = 'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }'
  const helper = [
    '  function projectFolioRecord() {',
    "    db.prepare('update users set id = ? where id = ?').run('next', 'old')",
    "    db.prepare('insert into folio_projection_audit_logs(id) values(?)').run('audit')",
    '  }',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), `${schema}\nexport function createRepository(db) { ensureSchema(db); return {} }\n`)
    const releaseSource = (startupCall = '') => `${schema}\nexport function createRepository(db) {\n  ensureSchema(db)\n${helper}\n${startupCall}  return { projectFolioRecord }\n}\n`
    const releasePath = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(releasePath, releaseSource())
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(releasePath, releaseSource('  projectFolioRecord()\n'))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /unsafe data mutation|update users|insert into folio_projection_audit_logs/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate resolves shadowed helper functions within the startup scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-shadowed-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const source = (runtimeSql) => [
    'function runMigration() { db.exec(`create table if not exists users (id text primary key);`) }',
    'export function createRepository() { runMigration() }',
    'function businessOperation() {',
    `  function runMigration() { db.prepare(${JSON.stringify(runtimeSql)}).run('id') }`,
    '  return runMigration',
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      source('update users set id = ? where id = ?'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      source('delete from users where id = ?'),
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

test('forward-only schema gate resolves duplicate SQL variable names by lexical scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-scoped-dynamic-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseline = [
    'function ensureSchema() {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  configurePrimary()',
    '  configureSecondary()',
    '}',
    'function configurePrimary() {',
    "  const sql = 'pragma foreign_keys = on'",
    '  db.exec(sql)',
    '}',
    'function configureSecondary() {',
    "  const sql = 'pragma journal_mode = wal'",
    '  db.exec(sql)',
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      baseline.replace("const sql = 'pragma journal_mode = wal'", "const sql = 'delete ' + 'from users'"),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|concaten|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate decodes JavaScript escapes before classifying SQLite data mutations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-escaped-dml-'))
  try {
    for (const [name, encodedSql] of [
      ['hex-escape', 'db.exec("\\x64elete from users")'],
      ['unicode-escape', 'db.exec("\\u0064elete from users")'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\n${encodedSql}\n`,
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

test('forward-only schema gate rejects an extra occurrence of a grandfathered SQLite mutation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dml-count-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseline = [
    'db.exec(`create table if not exists users (id text primary key);`)',
    "db.exec('delete from users')",
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${baseline}db.exec('delete from users')\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /data|mutation|occurrence|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects a comment-forged allowlist guard around an unguarded backfill', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-allowlist-comment-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        '/*',
        "if (!userColumns.includes('role')) {",
        '  db.exec("alter table users add column role text not null default \'user\'")',
        '  db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '    DEFAULT_ADMIN_USER_ID,',
        '    DEFAULT_ADMIN_USERNAME,',
        '  )',
        '}',
        '*/',
        'db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '  DEFAULT_ADMIN_USER_ID,',
        '  DEFAULT_ADMIN_USERNAME,',
        ')',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /allow|context|guard|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for destructive migrations and removed SQLite DDL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-reject-'))
  try {
    for (const scenario of ['destructive', 'removed']) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release, {
        destructiveMigration: scenario === 'destructive',
        removeSqliteTable: scenario === 'removed',
      })
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /forward|additive|removed|destructive|unsafe/i)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects column removal, applied-migration rewrites and data rewrites', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-contract-'))
  try {
    for (const scenario of [
      'column-removal',
      'trigger-removal',
      'migration-rewrite',
      'existing-sqlite-unique-index',
      'sqlite-required-column-without-default',
      'existing-table-constraint',
      'existing-table-unique-index',
      'delete',
      'truncate',
      'update',
    ]) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)

      if (scenario === 'column-removal') {
        await writeFile(
          path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key, retained text);`)\n',
        )
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key);`)\n',
        )
      } else if (scenario === 'trigger-removal') {
        await writeFile(
          path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); create trigger if not exists users_guard after insert on users begin select 1; end;`)\n',
        )
      } else if (scenario === 'migration-rewrite') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0001_base.sql'),
          'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL, "rewritten" text);\n',
        )
      } else if (scenario === 'existing-sqlite-unique-index') {
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); create unique index if not exists users_extra_unique on users(id);`)\n',
        )
      } else if (scenario === 'sqlite-required-column-without-default') {
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); alter table users add column required_value text not null;`)\n',
        )
      } else if (scenario === 'existing-table-constraint') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0002_constraint.sql'),
          'ALTER TABLE "users" ADD CONSTRAINT "users_id_check" CHECK ("id" <> \'\');\n',
        )
      } else if (scenario === 'existing-table-unique-index') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0002_unique.sql'),
          'CREATE UNIQUE INDEX "users_id_unique_again" ON "users" ("id");\n',
        )
      } else {
        const sql = scenario === 'delete'
          ? 'DELETE FROM "users";'
          : scenario === 'truncate'
            ? 'TRUNCATE TABLE "users";'
            : 'UPDATE "users" SET "id" = "id";'
        await writeFile(path.join(release, `backend/apps/stoka/drizzle/0002_${scenario}.sql`), `${sql}\n`)
      }

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /forward|additive|rewrote|unsafe|destructive/i, scenario)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
