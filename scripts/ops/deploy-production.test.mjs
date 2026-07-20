import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const launcherUrl = new URL('./deploy-production.sh', import.meta.url)
const remoteUrl = new URL('./deploy-production-remote.sh', import.meta.url)
const deployBackupScript = path.join('scripts', 'ops', 'create-deploy-backups.mjs')
const forwardSchemaScript = path.join('scripts', 'ops', 'verify-forward-compatible-schema.mjs')

function validStokaPlainDump() {
  const tables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
  const schemas = tables.map((table) => `CREATE TABLE public.${table} (\n    id text NOT NULL\n);`).join('\n')
  const copies = tables.map((table) => [
    `COPY public.${table} (id) FROM stdin;`,
    table === 'users' ? 'user-1' : '',
    '\\.',
  ].filter(Boolean).join('\n')).join('\n')
  return [
    '-- PostgreSQL database dump',
    '-- Dumped from database version 16.4',
    '-- Dumped by pg_dump version 16.4',
    schemas,
    copies,
    `-- ${'verified-deploy-backup '.repeat(80)}`,
    '-- PostgreSQL database dump complete',
    '',
  ].join('\n')
}

function createSqlite(pathname, requiredTable) {
  const db = new DatabaseSync(pathname)
  try {
    db.exec(`create table ${requiredTable} (id text primary key, value text not null)`)
    db.prepare(`insert into ${requiredTable} (id, value) values (?, ?)`).run('row-1', 'preserved')
  } finally {
    db.close()
  }
}

async function executable(file, contents) {
  await writeFile(file, contents)
  await chmod(file, 0o755)
}

test('online SQLite deployment backups preserve WAL data, identity, integrity and mode 0600', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-backup-'))
  const source = path.join(root, 'platform.sqlite')
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const writer = new DatabaseSync(source)

  try {
    writer.exec('pragma journal_mode = wal')
    writer.exec('create table shared_accounts (id text primary key, value text not null)')
    writer.prepare('insert into shared_accounts (id, value) values (?, ?)').run('account-1', 'from-wal')

    const result = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', destination,
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(result.status, 0, result.stderr)
    const verification = JSON.parse(result.stdout)
    assert.equal(verification.databaseIdentity, 'passauth')
    assert.equal(verification.quickCheck, 'ok')
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal((await stat(destination)).mode & 0o777, 0o600)

    const copy = new DatabaseSync(destination, { readOnly: true })
    try {
      assert.deepEqual(
        { ...copy.prepare('select id, value from shared_accounts').get() },
        { id: 'account-1', value: 'from-wal' },
      )
    } finally {
      copy.close()
    }
  } finally {
    writer.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite online backup restores process umask and removes temp artifacts when source open fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-failure-'))
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const originalUmask = process.umask()
  try {
    const { backupSqliteDatabaseOnline } = await import('./create-deploy-backups.mjs')
    await assert.rejects(
      backupSqliteDatabaseOnline({
        source: path.join(root, 'missing.sqlite'),
        destination,
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /open|unable|missing|sqlite/i,
    )
    assert.equal(process.umask(), originalUmask)
    await assert.rejects(stat(path.dirname(destination)), /ENOENT/)
  } finally {
    process.umask(originalUmask)
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite deployment backup rejects linked sources before creating or changing anything external', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-source-links-'))
  try {
    for (const kind of ['symlink', 'hardlink']) {
      const caseRoot = path.join(root, kind)
      const realSource = path.join(caseRoot, 'real.sqlite')
      const source = path.join(caseRoot, 'source.sqlite')
      const destinationDirectory = path.join(caseRoot, 'must-not-exist')
      const destination = path.join(destinationDirectory, 'passauth.sqlite')
      await mkdir(caseRoot, { recursive: true })
      createSqlite(realSource, 'shared_accounts')
      if (kind === 'symlink') await symlink(realSource, source)
      else await link(realSource, source)

      const realBefore = await stat(realSource, { bigint: true })
      const sourceBefore = await lstat(source, { bigint: true })
      const result = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', 'passauth',
        '--required-table', 'shared_accounts',
      ], { cwd: process.cwd(), encoding: 'utf8' })

      assert.notEqual(result.status, 0, `${kind}: ${result.stderr}`)
      assert.match(result.stderr, /symbolic|hard link|single link|regular file|nofollow/i, kind)
      await assert.rejects(stat(destinationDirectory), /ENOENT/, kind)
      const realAfter = await stat(realSource, { bigint: true })
      const sourceAfter = await lstat(source, { bigint: true })
      assert.deepEqual(
        { dev: realAfter.dev, ino: realAfter.ino, mode: realAfter.mode, mtimeNs: realAfter.mtimeNs, nlink: realAfter.nlink },
        { dev: realBefore.dev, ino: realBefore.ino, mode: realBefore.mode, mtimeNs: realBefore.mtimeNs, nlink: realBefore.nlink },
        kind,
      )
      assert.deepEqual(
        { dev: sourceAfter.dev, ino: sourceAfter.ino, mode: sourceAfter.mode, mtimeNs: sourceAfter.mtimeNs, nlink: sourceAfter.nlink },
        { dev: sourceBefore.dev, ino: sourceBefore.ino, mode: sourceBefore.mode, mtimeNs: sourceBefore.mtimeNs, nlink: sourceBefore.nlink },
        kind,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup directory and fsync modes reject symlinks without chmod or writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-directory-link-'))
  const source = path.join(root, 'source.sqlite')
  const actualDirectory = path.join(root, 'actual-backups')
  const linkedDirectory = path.join(root, 'linked-backups')
  try {
    createSqlite(source, 'shared_accounts')
    await mkdir(actualDirectory, { mode: 0o755 })
    await chmod(actualDirectory, 0o755)
    await symlink(actualDirectory, linkedDirectory)

    const backup = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', path.join(linkedDirectory, 'passauth.sqlite'),
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(backup.status, 0, backup.stderr)
    assert.match(backup.stderr, /directory|symbolic|nofollow|regular/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])

    const fsync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', linkedDirectory,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(fsync.status, 0, fsync.stderr)
    assert.match(fsync.stderr, /directory|symbolic|nofollow/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('repository metadata requires the Node release that provides stable SQLite online backup', async () => {
  const [rootPackage, apiPackage, webPackage, lockfile, agentGuide] = await Promise.all([
    readFile('package.json', 'utf8').then(JSON.parse),
    readFile('backend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('frontend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('package-lock.json', 'utf8').then(JSON.parse),
    readFile('AGENTS.md', 'utf8'),
  ])
  assert.equal(rootPackage.engines.node, '>=22.16.0')
  assert.equal(apiPackage.engines.node, '>=22.16.0')
  assert.equal(webPackage.engines.node, '>=22.16.0')
  assert.equal(lockfile.packages[''].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['backend/apps/platform'].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['frontend/apps/platform'].engines.node, '>=22.16.0')
  assert.match(agentGuide, /Node >= 22\.16\.0/)
  assert.doesNotMatch(agentGuide, /Node >= 22\.5\.0/)
})

test('deployment backup manifest verifies all database identities and keeps every artifact private', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    const specs = [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
      ['fapiaorule', 'custom_rule_categories'],
      ['expenses', 'custom_rule_categories'],
    ]
    for (const [identity, table] of specs) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    const stokaPath = path.join(backupRoot, 'stoka.sql')
    await writeFile(stokaPath, validStokaPlainDump(), { mode: 0o600 })

    const manifestResult = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:test-release',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifestResult.status, 0, manifestResult.stderr)
    const manifestPath = path.join(backupRoot, 'backup-manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.operation, 'production-deploy:test-release')
    assert.deepEqual(Object.keys(manifest.artifacts).sort(), ['expenses', 'fapiaorule', 'formdesk', 'passauth', 'seal', 'stoka'])
    assert.equal((await stat(backupRoot)).mode & 0o777, 0o700)
    for (const file of ['passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'fapiaorule.sqlite', 'stoka.sql', 'backup-manifest.json']) {
      assert.equal((await stat(path.join(backupRoot, file))).mode & 0o777, 0o600, file)
    }
    const directorySync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', root,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(directorySync.status, 0, directorySync.stderr)

    const originalManifest = await readFile(manifestPath, 'utf8')
    const overwrite = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:unexpected-overwrite',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(overwrite.status, 0)
    assert.match(overwrite.stderr, /exist|overwrite|refus/i)
    assert.equal(await readFile(manifestPath, 'utf8'), originalManifest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup manifest permits only an explicitly optional uninitialized Fapiao database', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-first-fapiaorule-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    for (const [identity, table] of [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
      ['expenses', 'custom_rule_categories'],
    ]) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    await writeFile(path.join(backupRoot, 'stoka.sql'), validStokaPlainDump(), { mode: 0o600 })

    const manifest = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:first-fapiaorule',
      '--optional-database-identities', 'fapiaorule',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifest.status, 0, manifest.stderr)
    assert.deepEqual(
      Object.keys(JSON.parse(await readFile(path.join(backupRoot, 'backup-manifest.json'), 'utf8')).artifacts).sort(),
      ['expenses', 'formdesk', 'passauth', 'seal', 'stoka'],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function writeSchemaFixture(root, { destructiveMigration = false, removeSqliteTable = false } = {}) {
  const files = {
    platformSchema: path.join(root, 'backend/apps/platform/server/db/schema.ts'),
    platformMigrate: path.join(root, 'backend/apps/platform/server/db/migrate.ts'),
    formdesk: path.join(root, 'backend/apps/formdesk/server/repository.ts'),
    seal: path.join(root, 'backend/apps/seal/server/repository.ts'),
    stoka: path.join(root, 'backend/apps/stoka/drizzle'),
  }
  await Promise.all([
    mkdir(path.dirname(files.platformSchema), { recursive: true }),
    mkdir(path.dirname(files.formdesk), { recursive: true }),
    mkdir(path.dirname(files.seal), { recursive: true }),
    mkdir(files.stoka, { recursive: true }),
  ])
  await writeFile(files.platformSchema, `export const SQL = \`create table if not exists shared_accounts (id text primary key);\`\n`)
  await writeFile(files.platformMigrate, `db.exec(SQL)\n`)
  await writeFile(
    files.formdesk,
    removeSqliteTable ? `db.exec(\`create table if not exists other_table (id text);\`)\n` : `db.exec(\`create table if not exists users (id text primary key);\`)\n`,
  )
  await writeFile(files.seal, `db.exec(\`create table if not exists seal_cases (id text primary key);\`)\n`)
  await writeFile(path.join(files.stoka, '0001_base.sql'), 'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);\n')
  if (destructiveMigration) {
    await writeFile(path.join(files.stoka, '0002_bad.sql'), 'DROP TABLE "users";\n')
  }
}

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
      'CREATE TABLE "restore_markers" ("id" text PRIMARY KEY NOT NULL);\nCREATE INDEX "idx_restore_markers" ON "restore_markers" ("id");\n',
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

test('forward-only schema gate allows only the exact FormDesk default-admin role backfill', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        "const userColumns = ['id']",
        "if (!userColumns.includes('role')) {",
        '  db.exec("alter table users add column role text not null default \'user\'")',
        '  db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '    DEFAULT_ADMIN_USER_ID,',
        '    DEFAULT_ADMIN_USERNAME,',
        '  )',
        '}',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)

    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        'db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '  DEFAULT_ADMIN_USER_ID,',
        '  DEFAULT_ADMIN_USERNAME,',
        ')',
        '',
      ].join('\n'),
    )
    const unguarded = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(unguarded.status, 0)
    assert.match(unguarded.stderr, /allow|context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only exact FormDesk product contract metadata writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-product-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const insertStatement = `insert into products(id, official_name, alias_name, specification, unit, requires_contract)
    values(?, ?, ?, ?, ?, ?)`
  const updateStatement = `update products
    set official_name = ?, alias_name = ?, specification = ?, unit = ?,
        requires_contract = coalesce(?, requires_contract)
    where id = ?`
  const source = (insertFunctionName = 'insertProduct', updateLastArgument = 'id') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    `function ${insertFunctionName}(db, id, body) {`,
    `  db.prepare(${JSON.stringify(insertStatement)}).run(`,
    '    id,',
    "    validateName(body.officialName, '产品正式名称不能为空'),",
    "    body.aliasName?.trim() ?? '',",
    "    body.specification?.trim() ?? '',",
    "    body.unit?.trim() ?? '',",
    '    normalizeRequiresContract(body.requiresContract),',
    '  )',
    '}',
    'function updateProduct(db, id, body) {',
    `  db.prepare(${JSON.stringify(updateStatement)}).run(`,
    "    validateName(body.officialName, '产品正式名称不能为空'),",
    "    body.aliasName?.trim() ?? '',",
    "    body.specification?.trim() ?? '',",
    "    body.unit?.trim() ?? '',",
    '    normalizeRequiresContract(body.requiresContract, true),',
    `    ${updateLastArgument},`,
    '  )',
    '}',
    `export function createRepository() { ${insertFunctionName}(db, id, body); updateProduct(db, id, body) }`,
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('createProduct'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('insertProduct', 'body.id'))
    const changedArguments = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArguments.status, 0)
    assert.match(changedArguments.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the scoped FormDesk subject-stamp cleanup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const source = (argument = 'id', guard = "resource === 'serviceCompanies'") => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key, kind text, service_company_id text);`)',
    'export function createRepository() {',
    '  return {',
    '    deleteRecord(resource, id) {',
    `      if (${guard}) {`,
    '        db.prepare("delete from signing_presets where kind = \'stamp\' and service_company_id = ?").run(',
    `          ${argument},`,
    '        )',
    '      }',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('resource'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('id', "resource === 'products'"))
    const changedGuard = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedGuard.status, 0)
    assert.match(changedGuard.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('id', 'true'))
    const removedGuard = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(removedGuard.status, 0)
    assert.match(removedGuard.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk signing-preset runtime insert', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-signing-preset-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `insert into signing_presets(
    id, kind, name, image_data, user_id, service_company_id,
    document_sides, default_layers, is_default, created_at, updated_at
  ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  const source = (methodName = 'createSigningPreset', finalArgument = 'timestamp') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    'export function createRepository() {',
    '  return {',
    `    ${methodName}(input) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        id, kind, name, imageData, userId, serviceCompanyId,',
    '        JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0,',
    `        timestamp, ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('insertSigningPreset'))
    const renamedMethod = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamedMethod.status, 0)
    assert.match(renamedMethod.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('createSigningPreset', 'nowIso()'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only exact FormDesk subject-stamp upserts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-upsert-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const updateStatement = `update signing_presets
    set name = ?, image_data = ?, document_sides = ?, updated_at = ?
    where id = ?`
  const insertStatement = `insert into signing_presets(
    id, kind, name, image_data, user_id, service_company_id,
    document_sides, default_layers, is_default, created_at, updated_at
  ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)`
  const source = (functionName = 'upsertServiceCompanyStamp', insertServiceCompanyId = 'serviceCompanyId') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    `function ${functionName}(serviceCompanyId, name, imageData, documentSides) {`,
    `  db.prepare(${JSON.stringify(updateStatement)}).run(`,
    '    name, imageData, JSON.stringify(documentSides), timestamp, existing.id,',
    '  )',
    `  db.prepare(${JSON.stringify(insertStatement)}).run(`,
    "    createId('signing-preset'), name, imageData,",
    `    ${insertServiceCompanyId}, JSON.stringify(documentSides), timestamp, timestamp,`,
    '  )',
    '}',
    `export function createRepository() { return { createRecord() { ${functionName}(serviceCompanyId, name, imageData, documentSides) } } }`,
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('saveServiceCompanyStamp'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('upsertServiceCompanyStamp', 'name'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk signing-preset runtime update', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-signing-preset-update-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `update signing_presets
    set kind = ?, name = ?, image_data = ?, user_id = ?, service_company_id = ?,
        document_sides = ?, default_layers = ?, is_default = ?, updated_at = ?
    where id = ?`
  const source = (methodName = 'updateSigningPreset', finalArgument = 'id') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    'export function createRepository() {',
    '  return {',
    `    ${methodName}(id, input) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides),',
    `        defaultLayers, input.isDefault ? 1 : 0, nowIso(), ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('saveSigningPreset'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('updateSigningPreset', 'existing.id'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk signing-preset runtime update', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-signing-preset-update-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `update signing_presets
    set kind = ?, name = ?, image_data = ?, user_id = ?, service_company_id = ?,
        document_sides = ?, default_layers = ?, is_default = ?, updated_at = ?
    where id = ?`
  const source = (methodName = 'updateSigningPreset', finalArgument = 'id') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    'export function createRepository() {',
    '  return {',
    `    ${methodName}(id, input) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        kind, name, imageData, userId, serviceCompanyId,',
    '        JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0,',
    `        nowIso(), ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('replaceSigningPreset'))
    const renamedMethod = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamedMethod.status, 0)
    assert.match(renamedMethod.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('updateSigningPreset', 'input.id'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact immutable Seal asset-version insert', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-asset-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `insert into seal_asset_versions(
    id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, image_size_bytes, width_px, height_px, default_rotation, enabled, created_at
  ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  const source = (functionName = 'insertAssetVersion', finalArgument = 'input.createdAt') => [
    'db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `function ${functionName}(input) {`,
    `  db.prepare(${JSON.stringify(statement)}).run(`,
    '    input.id, input.assetId, input.kind, input.name, input.folderId,',
    '    input.ownerAuthUserId, input.imagePath, input.image.imageHash, input.image.imageSizeBytes,',
    '    input.image.widthPx, input.image.heightPx, input.defaultRotation,',
    `    ${finalArgument},`,
    '  )',
    '}',
    `export function createRepository() { ${functionName}({}) }`,
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(sealSource, source('writeAssetVersion'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(sealSource, source('insertAssetVersion', 'nowIso()'))
    const changedArguments = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArguments.status, 0)
    assert.match(changedArguments.stderr, /context|mutation|unsafe|forward/i)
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

async function deployFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-atomic-deploy-'))
  const remoteRoot = path.join(root, 'remote')
  const deployRoot = path.join(remoteRoot, '.trada-deploy')
  const token = 'test-release'
  const incoming = path.join(deployRoot, `incoming-${token}`)
  const bin = path.join(root, 'bin')
  const state = path.join(root, 'state')
  const units = path.join(root, 'units')
  const web = Object.fromEntries(['passauth', 'selector', 'formdesk', 'seal', 'fapiaorule', 'expenses'].map((name) => [name, path.join(root, 'web', name)]))
  const nginx = path.join(root, 'nginx.conf')
  const nginxBak = path.join(root, 'nginx.conf.bak')
  const passauthEnv = path.join(root, 'passauth.env')
  const formdeskBridge = path.join(root, 'formdesk-bridge.env')
  const sealBridge = path.join(root, 'seal-bridge.env')
  const expensesEnv = path.join(root, 'expenses.env')
  const paths = [
    incoming, bin, state, units,
    path.join(remoteRoot, 'backend/apps/stoka'),
    path.join(incoming, 'frontend/apps/platform/dist'),
    path.join(incoming, 'frontend/apps/platform/static'),
    path.join(incoming, 'frontend/apps/formdesk/dist'),
    path.join(incoming, 'frontend/apps/seal/dist'),
    path.join(incoming, 'frontend/apps/fapiaorule/dist'),
    path.join(incoming, 'frontend/apps/expenses/dist'),
    path.join(incoming, 'backend/apps/stoka'),
    path.join(incoming, 'scripts/ops'),
    path.join(incoming, 'docs/ops'),
    path.join(root, 'passauth-data'), path.join(root, 'formdesk-data'), path.join(root, 'seal-data'), path.join(root, 'fapiaorule-data'), path.join(root, 'expenses-data'),
    ...Object.values(web),
  ]
  await Promise.all(paths.map((entry) => mkdir(entry, { recursive: true })))
  for (const [name, directory] of Object.entries(web)) {
    await writeFile(path.join(directory, 'index.txt'), `old-${name}\n`)
  }
  for (const target of [
    'frontend/apps/platform/dist', 'frontend/apps/platform/static',
    'frontend/apps/formdesk/dist', 'frontend/apps/seal/dist', 'frontend/apps/fapiaorule/dist', 'frontend/apps/expenses/dist',
  ]) {
    await writeFile(path.join(incoming, target, 'index.txt'), `new-${target}\n`)
  }
  await writeFile(path.join(remoteRoot, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(incoming, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(remoteRoot, 'backend/apps/stoka/.env'), [
    'STOKA_POSTGRES_PASSWORD=test-only',
    'STOKA_SESSION_SECRET=test-only',
    'AUTH_BRIDGE_SECRET=test-only',
    'TRADA_INTERNAL_TOKEN=test-only',
    'PLATFORM_AUTH_MODE=required',
    'STOKA_INITIAL_ADMIN_PASSWORD=legacy-test-only',
    '',
  ].join('\n'))
  await writeFile(passauthEnv, [
    'NODE_ENV=production',
    `PLATFORM_SQLITE_PATH=${path.join(root, 'passauth-data/platform.sqlite')}`,
    '',
  ].join('\n'))
  await writeFile(formdeskBridge, [
    'AUTH_BRIDGE_SECRET=test-only',
    'TRADA_INTERNAL_TOKEN=test-only',
    'PLATFORM_AUTH_MODE=required',
    '',
  ].join('\n'))
  await writeFile(sealBridge, 'TRADA_INTERNAL_TOKEN=test-only\n')
  await writeFile(expensesEnv, [
    'TRADA_INTERNAL_TOKEN=test-only-expenses-internal-token-with-32-bytes',
    'EXPENSES_FEISHU_SECRET_KEY=test-only-expenses-feishu-secret-with-32-bytes',
    '',
  ].join('\n'))
  await writeFile(nginx, 'old nginx\n')
  await writeFile(path.join(incoming, 'docs/ops/nginx-trada-dual-app.conf'), 'new nginx\n')
  await executable(path.join(incoming, 'scripts/ops/install-nginx-config.sh'), `#!/usr/bin/env bash
set -euo pipefail
if grep -q TRADA_MAINTENANCE_GATE "$1"; then
  count_file="$TRADA_TEST_STATE/maintenance-attempt-count"
  count=0
  [[ ! -r "$count_file" ]] || count="$(cat "$count_file")"
  count=$((count + 1))
  printf '%s' "$count" > "$count_file"
  printf 'nginx-install:maintenance-attempt:%s\n' "$count" >> "$TRADA_TEST_STATE/log"
  if [[ "\${TRADA_TEST_FAIL_MAINTENANCE_INITIAL:-}" == 1 && "$count" == 1 ]] ||
     [[ "\${TRADA_TEST_FAIL_MAINTENANCE_ROLLBACK:-}" == 1 && "$count" -ge 2 ]]; then
    exit 91
  fi
  cp "$1" "$2"
  : > "$TRADA_TEST_STATE/maintenance-active"
  printf 'nginx-install:maintenance\n' >> "$TRADA_TEST_STATE/log"
else
  cp "$1" "$2"
  rm -f "$TRADA_TEST_STATE/maintenance-active"
  printf 'nginx-install:final\n' >> "$TRADA_TEST_STATE/log"
fi
`)
  await writeFile(path.join(incoming, 'scripts/ops/passauth-production-preflight.mjs'), '')
  for (const service of ['passauth', 'formdesk', 'seal', 'fapiaorule', 'expenses']) {
    await writeFile(path.join(units, `${service}.service`), `old-${service}-unit\n`)
    await writeFile(path.join(state, `active-${service}`), 'active\n')
  }
  await writeFile(path.join(state, 'enabled-passauth'), 'enabled\n')
  await writeFile(path.join(state, 'enabled-formdesk'), 'enabled\n')
  await writeFile(path.join(state, 'enabled-seal'), 'disabled\n')
  await writeFile(path.join(state, 'enabled-fapiaorule'), 'disabled\n')
  await writeFile(path.join(state, 'enabled-expenses'), 'disabled\n')
  await writeFile(path.join(state, 'docker-image'), 'old-image\n')
  await writeFile(path.join(state, 'docker-tag'), 'old-image\n')
  await mkdir(deployRoot, { recursive: true })
  await symlink(remoteRoot, path.join(deployRoot, 'current'))

  await executable(path.join(bin, 'sudo'), `#!/usr/bin/env bash
if [[ "\${1:-}" == -u ]]; then
  [[ "\${TRADA_TEST_FAPIAORULE_DIR_NOT_WRITABLE:-}" != 1 ]] || exit 87
  shift 2
fi
exec "$@"
`)
  await executable(path.join(bin, 'install'), `#!/usr/bin/env bash
printf 'install:%s\n' "$*" >> "$TRADA_TEST_STATE/log"
args=()
while (( $# > 0 )); do
  case "$1" in
    -o|-g) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
exec /usr/bin/install "\${args[@]}"
`)
  await executable(path.join(bin, 'npm'), `#!/usr/bin/env bash\nprintf 'npm:%s\\n' "$*" >> "$TRADA_TEST_STATE/log"\nexit 0\n`)
  await executable(path.join(bin, 'node'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"
printf 'node:%s\n' "$*" >> "$state/log"
if [[ "\${1:-}" == --input-type=module ]]; then
  [[ "\${TRADA_TEST_FAPIAORULE_TABLE_MISSING:-}" == 1 && "$#" -ge 3 ]] && exit 2
  exit 0
fi
case "\${1:-}" in
  *create-trada-maintenance-nginx.mjs)
    cp -- "$2" "$3"
    printf '\n# TRADA_MAINTENANCE_GATE\n' >> "$3"
    ;;
  *verify-forward-compatible-schema.mjs)
    [[ "\${TRADA_TEST_SCHEMA_CONFLICT:-}" != 1 ]] || exit 73
    ;;
  *create-deploy-backups.mjs)
    mode="\${2:-}"
    destination=""; directory=""
    for ((index=3; index<=$#; index+=1)); do
      value="\${!index}"
      if [[ "$value" == --destination || "$value" == --directory ]]; then
        next=$((index + 1))
        if [[ "$value" == --destination ]]; then destination="\${!next}"; else directory="\${!next}"; fi
      fi
    done
    if [[ "$mode" == sqlite ]]; then
      install -d -m 700 "$(dirname "$destination")"
      (umask 077; printf sqlite-backup > "$destination")
    elif [[ "$mode" == manifest ]]; then
      (umask 077; printf '{"schemaVersion":2}\n' > "$directory/backup-manifest.json")
    fi
    if [[ "\${TRADA_TEST_BACKUP_BLOCK:-}" == 1 && ! -e "$state/backup-block-consumed" ]]; then
      : > "$state/backup-block-consumed"
      : > "$state/backup-blocked"
      sleep "\${TRADA_TEST_BACKUP_BLOCK_SECONDS:-30}"
      printf 'backup-block-completed\n' >> "$state/log"
    fi
    ;;
esac
exit 0
`)
  await executable(path.join(bin, 'soffice'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'flock'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
url="\${!#}"
case "$url" in
  *\/trada\/fapiaorule\/rules?view=legacy) printf '308 %s' "\${url/fapiaorule/fapiao}" ;;
  *\/trada\/fapiao) printf '%s' "\${TRADA_TEST_FAPIAO_GENERATION_STATUS:-308}" ;;
  *\/trada\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 200; fi ;;
  *127.0.0.1:8791*|*127.0.0.1:8792*) printf 401 ;;
  *) printf 200 ;;
esac
`)
  await executable(path.join(bin, 'systemd-analyze'), `#!/usr/bin/env bash
[[ "\${TRADA_TEST_UNIT_VERIFY_FAIL:-}" != 1 ]]
`)
  await executable(path.join(bin, 'systemctl'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"; command="$1"; shift || true
printf 'systemctl:%s %s\n' "$command" "$*" >> "$state/log"
case "$command" in
  is-enabled) service="\${1%.service}"; cat "$state/enabled-$service"; [[ "$(cat "$state/enabled-$service")" == enabled ]] ;;
  is-active) [[ "\${1:-}" == --quiet ]] && shift; service="\${1%.service}"; cat "$state/active-$service" 2>/dev/null || printf inactive; [[ -f "$state/active-$service" ]] ;;
  enable) for service in "$@"; do printf enabled > "$state/enabled-\${service%.service}"; done ;;
  disable) for service in "$@"; do printf disabled > "$state/enabled-\${service%.service}"; done ;;
  mask) for service in "$@"; do printf masked > "$state/enabled-\${service%.service}"; done ;;
  restart) for service in "$@"; do printf active > "$state/active-\${service%.service}"; done ;;
  stop) for service in "$@"; do rm -f "$state/active-\${service%.service}"; done ;;
  daemon-reload|reload|status) ;;
esac
`)
  await executable(path.join(bin, 'docker'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"; printf 'docker:%s\n' "$*" >> "$state/log"
if [[ "$1" == inspect ]]; then printf old-image; exit 0; fi
if [[ "$1" == build ]]; then
  printf new-image > "$state/candidate-image"
  exit 0
fi
if [[ "$1" == image && "$2" == tag ]]; then
  if [[ "\${TRADA_TEST_BLOCK_STABLE_TAG:-}" == 1 && "$3" == trada-stoka-candidate:* && "$4" == stoka-app:latest ]]; then
    : > "$state/stable-tag-blocked"
    trap 'printf "stable-tag-child-terminated\n" >> "$state/log"; exit 143' TERM INT HUP
    sleep 3
    printf 'stable-tag-child-completed\n' >> "$state/log"
  fi
  if [[ "$(printenv TRADA_TEST_FAIL_RESTORE 2>/dev/null)" == 1 && "$3" == old-image && "$4" == stoka-app:latest ]]; then exit 88; fi
  [[ "$3" == old-image ]] && printf old-image > "$state/docker-tag"
  [[ "$3" == trada-stoka-candidate:* ]] && printf new-image > "$state/docker-tag"
  exit 0
fi
if [[ "$1" == image && "$2" == rm ]]; then
  if [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == both ]] ||
     [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == candidate && "$3" == trada-stoka-candidate:* ]] ||
     [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == rollback && "$3" == trada-stoka-rollback:* ]]; then
    printf 'docker:image-rm-failed:%s\n' "$3" >> "$state/log"
    exit 90
  fi
  exit 0
fi
if [[ "$1" == compose ]]; then
  action=""; compose_file=""
  for ((index=1; index<=$#; index+=1)); do
    value="\${!index}"
    [[ "$value" == -f ]] && { next=$((index + 1)); compose_file="\${!next}"; }
    case "$value" in ps|config|build|up|exec) action="$value"; break ;; esac
  done
  case "$action" in
    ps) printf old-container ;;
    config) ;;
    build) printf new-image > "$state/docker-tag" ;;
    up) cat "$state/docker-tag" > "$state/docker-image" ;;
    exec)
      if [[ "$*" == *pg_dump* ]]; then
        printf '%s\n' '-- PostgreSQL database dump' '-- PostgreSQL database dump complete'
      else
        printf 'lock-session-start\n' >> "$state/log"
        if [[ "\${TRADA_TEST_LOCK_EXIT_ALWAYS:-}" == 1 ]] ||
           [[ "\${TRADA_TEST_LOCK_EXIT_ONCE:-}" == 1 && ! -e "$state/lock-session-exited-once" ]]; then
          : > "$state/lock-session-exited-once"
          printf 'transient lock session startup failure\n'
          exit 91
        fi
        if [[ "\${TRADA_TEST_LOCK_CONFLICT:-}" == 1 ]]; then
          printf 'TRADA_DEPLOY_LOCK_CONFLICT\n' >&2
          exit 75
        fi
        if [[ "\${TRADA_TEST_RUNNING_JOB_CONFLICT:-}" == 1 ]]; then
          printf 'TRADA_DEPLOY_RUNNING_JOB_CONFLICT restore=1 backup=1\n'
          exit 76
        fi
        printf 'TRADA_DEPLOY_LOCK_READY\n'
        while IFS= read -r line; do
          if [[ "$line" == *trada_deploy_lock_heartbeat* ]]; then
            printf 'lock-heartbeat-query\n' >> "$state/log"
          elif [[ "$line" == *TRADA_DEPLOY_STALE_RECONCILED* ]]; then
            printf 'TRADA_DEPLOY_STALE_RECONCILED\n'
            printf 'stale-jobs-reconciled\n' >> "$state/log"
          elif [[ "$line" == *TRADA_DEPLOY_LOCK_HEARTBEAT_* ]]; then
            marker="\${line##* }"
            printf 'lock-heartbeat:%s\n' "$marker" >> "$state/log"
            if [[ "\${TRADA_TEST_LOCK_DROP_ON_WATCHDOG:-}" == 1 && "$marker" == *WATCHDOG* ]]; then
              exit 90
            fi
            printf '%s\n' "$marker"
          fi
        done
        printf 'lock-session-end\n' >> "$state/log"
        [[ "\${TRADA_TEST_LOCK_RELEASE_FAIL:-}" != 1 ]] || exit 88
      fi
      ;;
  esac
fi
`)
  await executable(path.join(bin, 'chown'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'chmod'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'mv'), `#!/usr/bin/env bash
printf 'mv:%s\n' "$*" >> "$TRADA_TEST_STATE/log"
source_candidate="\${@: -2:1}"
target_candidate="\${@: -1}"
if [[ ! -e "$TRADA_TEST_STATE/first-live-mv-failed" ]]; then
  if [[ "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV:-}" == web && "$source_candidate" == */web/passauth && "$target_candidate" == */web/.passauth.trada-old-* ]] ||
     [[ "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV:-}" == unit && "$source_candidate" == */units/passauth.service && "$target_candidate" == */units/.passauth.service.trada-old-* ]]; then
    /bin/mv "$@"
    : > "$TRADA_TEST_STATE/first-live-mv-failed"
    printf 'mv:injected-after-live-side-effect:%s\n' "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV}" >> "$TRADA_TEST_STATE/log"
    exit 87
  fi
fi
if [[ "$source_candidate" == *trada-nginx-restore* && "$target_candidate" == */nginx.conf ]]; then
  rm -f "$TRADA_TEST_STATE/maintenance-active"
fi
if [[ "$1" == -Tf || "$1" == -fT ]]; then
  if [[ "$2" == -- ]]; then source="$3"; target="$4"; else source="$2"; target="$3"; fi
  if [[ "\${TRADA_TEST_FAIL_CURRENT_COMMIT:-}" == 1 && "$target" == */.trada-deploy/current ]]; then exit 89; fi
  rm -f "$target"; exec /bin/mv -f "$source" "$target"
fi
[[ "$1" == -T ]] && shift
exec /bin/mv "$@"
`)
  await executable(path.join(bin, 'rm'), `#!/usr/bin/env bash
if [[ "\${TRADA_TEST_FAIL_SUCCESS_CLEANUP:-}" == 1 && "$*" == *'/rollbacks/test-release'* ]]; then
  printf 'rm:injected-success-cleanup-failure\n' >> "$TRADA_TEST_STATE/log"
  exit 86
fi
exec /bin/rm "$@"
`)

  const values = [
    remoteRoot, web.passauth, web.selector, web.formdesk, web.seal, web.fapiaorule,
    passauthEnv, path.join(root, 'passauth-data'), path.join(root, 'formdesk-data/formdesk.sqlite'),
    formdeskBridge, path.join(root, 'formdesk-data'),
    path.join(root, 'seal-data/seal.sqlite'), path.join(root, 'seal-data/uploads'), sealBridge,
    path.join(root, 'fapiaorule-data/fapiaorule.sqlite'), path.join(root, 'fapiaorule-data/uploads'),
    nginx, nginxBak, '1', token, 'https://public.example.invalid',
    web.expenses, path.join(root, 'expenses-data/expenses.sqlite'), path.join(root, 'expenses-data/uploads'), expensesEnv,
  ]
  const args = values.map((value) => Buffer.from(value).toString('base64'))
  return { root, remoteRoot, bin, state, units, web, nginx, formdeskBridge, args }
}

function runRemote(fixture, failAt = '', extraEnv = {}) {
  return spawnSync('bash', ['scripts/ops/deploy-production-remote.sh', ...fixture.args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH ?? ''}`,
      TRADA_DEPLOY_TEST_FAIL_AT: failAt,
      TRADA_SYSTEMD_UNIT_DIR: fixture.units,
      TRADA_TEST_STATE: fixture.state,
      ...extraEnv,
    },
  })
}

function runRemoteAsync(fixture, extraEnv = {}) {
  const child = spawn('bash', ['scripts/ops/deploy-production-remote.sh', ...fixture.args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH ?? ''}`,
      TRADA_SYSTEMD_UNIT_DIR: fixture.units,
      TRADA_TEST_STATE: fixture.state,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, stderr, stdout }))
  })
  return { child, completion }
}

async function waitForPath(pathname, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await stat(pathname)
      return
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for fixture path: ${pathname}`)
}

async function liveSnapshot(fixture) {
  return {
    web: await Promise.all(Object.values(fixture.web).map((directory) => readFile(path.join(directory, 'index.txt'), 'utf8'))),
    units: await Promise.all(['passauth', 'formdesk', 'seal', 'fapiaorule', 'expenses'].map((service) => readFile(path.join(fixture.units, `${service}.service`), 'utf8'))),
    env: await readFile(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'), 'utf8'),
    nginx: await readFile(fixture.nginx, 'utf8'),
    sealEnabled: (await readFile(path.join(fixture.state, 'enabled-seal'), 'utf8')).trim(),
    fapiaoruleEnabled: (await readFile(path.join(fixture.state, 'enabled-fapiaorule'), 'utf8')).trim(),
    expensesEnabled: (await readFile(path.join(fixture.state, 'enabled-expenses'), 'utf8')).trim(),
    dockerImage: (await readFile(path.join(fixture.state, 'docker-image'), 'utf8')).trim(),
  }
}

test('deployment uploads into an isolated incoming tree and validates the full release before live mutation', async () => {
  const [launcher, remote] = await Promise.all([
    readFile(launcherUrl, 'utf8'),
    readFile(remoteUrl, 'utf8'),
  ])

  assert.match(launcher, /\.trada-deploy\/incoming/)
  assert.match(launcher, /mkdir -p --/)
  assert.doesNotMatch(launcher, /cd -- \$\(printf %s \$remote_root_encoded/)
  assert.doesNotMatch(launcher, /< "\$archived_controller"/)
  assert.match(launcher, /exec bash \\"\\\$incoming\/scripts\/ops\/deploy-production-remote\.sh\\"/)
  assert.match(launcher, /"\$remote" "\$remote_command" < \/dev\/null/)
  assert.doesNotMatch(launcher, /rsync_ssh_wrapper="\$tmpdir\//)
  assert.doesNotMatch(launcher, /install -m 700 scripts\/ops\/deploy-production-remote\.sh/)
  assert.match(launcher, /cmp -s .*deploy-production-remote\.sh/)
  assert.match(launcher, /controller_status=\$\?[\s\S]*cleanup_partial_incoming/)
  assert.match(remote, /flock -n 9/)
  assert.match(remote, /sudo cat -- "\$rollback_root\/nginx\.site" > "\$nginx_readable_snapshot"/)
  assert.match(remote, /create-trada-maintenance-nginx\.mjs" \\\n+    "\$nginx_readable_snapshot"/)

  const install = remote.indexOf('npm ci')
  const sharedBuild = remote.indexOf('npm run build:packages')
  const allBuilds = remote.indexOf('npm run build\n')
  const sealGate = remote.indexOf('npm run verify:seal-production-layout')
  const passauthPreflight = remote.indexOf('preflight_passauth_production_env')
  const expensesPreflight = remote.indexOf('preflight_expenses_production_env')
  const composeConfig = remote.indexOf('config --quiet')
  const candidateBuild = remote.indexOf('sudo docker build')
  const schemaGate = remote.indexOf('verify-forward-compatible-schema.mjs')
  const acquireDatabaseLocks = remote.lastIndexOf('acquire_stoka_deploy_locks')
  const createDatabaseBackups = remote.lastIndexOf('create_deployment_backups')
  const mutation = remote.indexOf('mutation_started=1')

  for (const position of [install, sharedBuild, allBuilds, sealGate, passauthPreflight, expensesPreflight, composeConfig, candidateBuild, schemaGate]) {
    assert.ok(position >= 0 && position < mutation, 'every build and preflight must finish before mutation')
  }
  assert.ok(sharedBuild < allBuilds, 'shared packages must build before application builds')
  assert.match(remote, /node scripts\/ops\/expenses-production-preflight\.mjs/)
  assert.ok(candidateBuild < acquireDatabaseLocks, 'database locks must start only after release-scoped candidate build')
  assert.doesNotMatch(remote, /docker compose[^\n]*build app/)
  assert.ok(acquireDatabaseLocks < createDatabaseBackups, 'database locks must cover every deployment backup')
  assert.ok(createDatabaseBackups < mutation, 'verified database backups must finish before live mutation')
  assert.match(remote, /821074001/)
  assert.match(remote, /821074002/)
  assert.match(remote, /pg_try_advisory_lock\(hashtext\('stoka_restore'\), hashtext\('run'\)\)/)
  assert.match(remote, /idle_session_timeout/)
  assert.match(remote, /application_name/)
  assert.match(remote, /TRADA_DEPLOY_LOCK_HEARTBEAT_/)
  assert.match(remote, /restore_jobs[\s\S]*status[\s\S]*running/)
  assert.match(remote, /backup_files[\s\S]*status[\s\S]*running/)
  assert.match(remote, /exists\(select 1 from restore_jobs where status = 'running'\)/)
  assert.match(remote, /exists\(select 1 from backup_files where status = 'running'\)/)
  assert.match(remote, /update backup_files set status = 'failed'/)
  assert.match(remote, /created_at <= now\(\) - interval '1 hour'/)
  assert.match(remote, /backup_interrupted/)
  assert.doesNotMatch(remote, /update restore_jobs set status/)
  assert.match(remote, /trap .*HUP.*INT.*TERM|trap .*TERM.*INT.*HUP/)
})

test('launcher never uploads its local SSH wrapper and removes a partial incoming tree after rsync failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-launcher-rsync-failure-'))
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'launcher.log')
  const key = path.join(root, 'deploy-key.pem')
  const nginxConfig = path.join(root, 'nginx.conf')
  await mkdir(bin)
  await writeFile(key, 'test-only-key-placeholder\n')
  await writeFile(nginxConfig, 'server { listen 443 ssl; location /trada/ { return 200; } }\n')
  await executable(path.join(bin, 'git'), `#!/usr/bin/env bash
if [[ "$1" == "rev-parse" && "$2" == "--show-toplevel" ]]; then
  printf '%s\n' "$TRADA_TEST_REPO_ROOT"
elif [[ "$1" == "rev-parse" && "$2" == "--short=12" ]]; then
  printf 'testhead0000\n'
elif [[ "$1" == "archive" ]]; then
  exec tar -cf - -C "$TRADA_TEST_REPO_ROOT" scripts/ops/deploy-production-remote.sh docs/ops
else
  exit 2
fi
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
if [[ "$*" == *--version* ]]; then exit 1; fi
source_path="\${@: -2:1}"
if [[ -e "\${source_path%/}/rsync-ssh" ]]; then
  printf 'wrapper-leaked\n' >> "$TRADA_TEST_LAUNCHER_LOG"
fi
printf 'rsync-transfer-failed\n' >> "$TRADA_TEST_LAUNCHER_LOG"
exit 23
`)
  await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
printf 'ssh:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
cat >> "$TRADA_TEST_LAUNCHER_LOG" || true
exit 0
`)

  try {
    const result = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        TRADA_DEPLOY_ENV_FILE: path.join(root, 'missing.env'),
        TRADA_DEPLOY_NGINX_CONFIG: nginxConfig,
        TRADA_DEPLOY_REMOTE: 'tester@example.invalid',
        TRADA_DEPLOY_REMOTE_ROOT: '/srv/trada',
        TRADA_DEPLOY_SSH_KEY: key,
        TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/formdesk.env',
        TRADA_FORMDESK_DATA_DIR: '/srv/trada-data/formdesk',
        TRADA_FORMDESK_SQLITE_PATH: '/srv/trada-data/formdesk/formdesk.sqlite',
        TRADA_FORMDESK_WEB_ROOT: '/srv/www/formdesk',
        TRADA_FAPIAORULE_SQLITE_PATH: '/srv/trada-data/fapiaorule/fapiaorule.sqlite',
        TRADA_FAPIAORULE_WEB_ROOT: '/srv/www/fapiaorule',
        TRADA_EXPENSES_SQLITE_PATH: '/srv/trada-data/expenses/expenses.sqlite',
        TRADA_EXPENSES_WEB_ROOT: '/srv/www/expenses',
        TRADA_EXPENSES_ENV_FILE: '/srv/secrets/expenses.env',
        TRADA_NGINX_SITE: '/etc/nginx/sites-enabled/trada.conf',
        TRADA_PASSAUTH_DATA_DIR: '/srv/trada-data/passauth',
        TRADA_PASSAUTH_ENV_FILE: '/srv/secrets/passauth.env',
        TRADA_PASSAUTH_WEB_ROOT: '/srv/www/passauth',
        TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
        TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/seal.env',
        TRADA_SEAL_SQLITE_PATH: '/srv/trada-data/seal/seal.sqlite',
        TRADA_SEAL_STORAGE_DIR: '/srv/trada-data/seal/uploads',
        TRADA_SEAL_WEB_ROOT: '/srv/www/seal',
        TRADA_SELECTOR_WEB_ROOT: '/srv/www/selector',
        TRADA_TEST_LAUNCHER_LOG: log,
        TRADA_TEST_REPO_ROOT: process.cwd(),
      },
    })
    assert.notEqual(result.status, 0)
    const events = await readFile(log, 'utf8')
    assert.match(events, /rsync-transfer-failed/)
    assert.doesNotMatch(events, /wrapper-leaked/)
    assert.match(events, /ssh:[\s\S]*rm -rf/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('launcher preserves controller SSH failure status and safely cleans an unclaimed incoming tree', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-launcher-controller-failure-'))
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'launcher.log')
  const key = path.join(root, 'deploy-key.pem')
  const nginxConfig = path.join(root, 'nginx.conf')
  const sshCount = path.join(root, 'ssh-count')
  await mkdir(bin)
  await writeFile(key, 'test-only-key-placeholder\n')
  await writeFile(nginxConfig, 'server { listen 443 ssl; location /trada/ { return 200; } }\n')
  await executable(path.join(bin, 'git'), `#!/usr/bin/env bash
if [[ "$1" == "rev-parse" && "$2" == "--show-toplevel" ]]; then
  printf '%s\n' "$TRADA_TEST_REPO_ROOT"
elif [[ "$1" == "rev-parse" && "$2" == "--short=12" ]]; then
  printf 'testhead0000\n'
elif [[ "$1" == "archive" ]]; then
  exec tar -cf - -C "$TRADA_TEST_REPO_ROOT" scripts/ops/deploy-production-remote.sh docs/ops
else
  exit 2
fi
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
if [[ "$*" == *--version* ]]; then exit 1; fi
printf 'rsync-transfer-complete\n' >> "$TRADA_TEST_LAUNCHER_LOG"
exit 0
`)
  await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
count=0
if [[ -r "$TRADA_TEST_SSH_COUNT" ]]; then count="$(cat "$TRADA_TEST_SSH_COUNT")"; fi
count=$((count + 1))
printf '%s\n' "$count" > "$TRADA_TEST_SSH_COUNT"
if [[ "$count" == 1 ]]; then
  printf 'controller-command:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
  cat >/dev/null
  printf 'controller-failed\n' >> "$TRADA_TEST_LAUNCHER_LOG"
  exit 42
fi
printf 'cleanup-command:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
cat >> "$TRADA_TEST_LAUNCHER_LOG"
exit 0
`)

  try {
    const result = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        TRADA_DEPLOY_ENV_FILE: path.join(root, 'missing.env'),
        TRADA_DEPLOY_NGINX_CONFIG: nginxConfig,
        TRADA_DEPLOY_REMOTE: 'tester@example.invalid',
        TRADA_DEPLOY_REMOTE_ROOT: '/srv/trada',
        TRADA_DEPLOY_SSH_KEY: key,
        TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/formdesk.env',
        TRADA_FORMDESK_DATA_DIR: '/srv/trada-data/formdesk',
        TRADA_FORMDESK_SQLITE_PATH: '/srv/trada-data/formdesk/formdesk.sqlite',
        TRADA_FORMDESK_WEB_ROOT: '/srv/www/formdesk',
        TRADA_FAPIAORULE_SQLITE_PATH: '/srv/trada-data/fapiaorule/fapiaorule.sqlite',
        TRADA_FAPIAORULE_STORAGE_DIR: '/srv/trada-data/fapiaorule/custom-uploads',
        TRADA_FAPIAORULE_WEB_ROOT: '/srv/www/fapiaorule',
        TRADA_EXPENSES_SQLITE_PATH: '/srv/trada-data/expenses/expenses.sqlite',
        TRADA_EXPENSES_STORAGE_DIR: '/srv/trada-data/expenses/custom-uploads',
        TRADA_EXPENSES_WEB_ROOT: '/srv/www/expenses',
        TRADA_EXPENSES_ENV_FILE: '/srv/secrets/expenses.env',
        TRADA_NGINX_SITE: '/etc/nginx/sites-enabled/trada.conf',
        TRADA_PASSAUTH_DATA_DIR: '/srv/trada-data/passauth',
        TRADA_PASSAUTH_ENV_FILE: '/srv/secrets/passauth.env',
        TRADA_PASSAUTH_WEB_ROOT: '/srv/www/passauth',
        TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
        TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/seal.env',
        TRADA_SEAL_SQLITE_PATH: '/srv/trada-data/seal/seal.sqlite',
        TRADA_SEAL_STORAGE_DIR: '/srv/trada-data/seal/uploads',
        TRADA_SEAL_WEB_ROOT: '/srv/www/seal',
        TRADA_SELECTOR_WEB_ROOT: '/srv/www/selector',
        TRADA_TEST_LAUNCHER_LOG: log,
        TRADA_TEST_REPO_ROOT: process.cwd(),
        TRADA_TEST_SSH_COUNT: sshCount,
      },
    })
    assert.equal(result.status, 42, result.stderr)
    const events = await readFile(log, 'utf8')
    assert.match(events, /rsync-transfer-complete/)
    assert.match(events, /controller-failed/)
    assert.match(events, new RegExp(Buffer.from('/srv/trada-data/fapiaorule/custom-uploads').toString('base64')))
    assert.match(events, /cleanup-command:/)
    assert.match(events, /flock -n/)
    assert.match(events, /rm -rf/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment keeps only Trada behind maintenance until every new API is healthy', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const candidateBuild = log.search(/docker:build .*\btrada-stoka-candidate:test-release\b/)
    const maintenance = log.indexOf('nginx-install:maintenance')
    const firstWebSwap = log.search(/mv:.*\/web\/(?:passauth|selector|formdesk|seal|fapiaorule)/)
    const serviceRestart = log.indexOf('systemctl:restart passauth formdesk seal fapiaorule')
    const candidateTag = log.indexOf('docker:image tag trada-stoka-candidate:test-release stoka-app:latest')
    const stokaSwitch = log.search(/docker:.*\bup\b.*--no-build/)
    const finalNginx = log.indexOf('nginx-install:final')

    assert.ok(candidateBuild >= 0 && candidateBuild < maintenance, log)
    assert.ok(maintenance >= 0, log)
    assert.ok(firstWebSwap > maintenance, log)
    assert.ok(serviceRestart > maintenance && serviceRestart < finalNginx, log)
    assert.ok(candidateTag > maintenance && candidateTag < stokaSwitch, log)
    assert.ok(stokaSwitch > candidateTag && stokaSwitch < finalNginx, log)
    assert.ok(finalNginx > maintenance, log)
    assert.doesNotMatch(log, /docker:compose .*\bbuild\b.*\bapp\b/)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Fapiao rollout skips the uninitialized SQLite backup and completes deployment', async () => {
  const fixture = await deployFixture()
  try {
    const fapiaoruleSqlite = path.join(fixture.root, 'fapiaorule-data/fapiaorule.sqlite')
    await rm(path.dirname(fapiaoruleSqlite), { recursive: true, force: true })
    await assert.rejects(stat(fapiaoruleSqlite), /ENOENT/)

    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Skipping Fapiao deployment backup: database is not initialized yet/)
    const fapiaoruleData = await stat(path.dirname(fapiaoruleSqlite))
    assert.equal(fapiaoruleData.isDirectory(), true)
    assert.equal(fapiaoruleData.mode & 0o777, 0o700)
    const fapiaoruleStorage = path.join(path.dirname(fapiaoruleSqlite), 'uploads')
    assert.equal((await stat(fapiaoruleStorage)).isDirectory(), true)
    assert.equal((await stat(fapiaoruleStorage)).mode & 0o777, 0o700)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const dataInstall = log.indexOf(`install:-d -o ubuntu -g ubuntu -m 700 -- ${path.dirname(fapiaoruleSqlite)}`)
    const storageInstall = log.indexOf(`install:-d -o ubuntu -g ubuntu -m 700 -- ${fapiaoruleStorage}`)
    const serviceRestart = log.indexOf('systemctl:restart passauth formdesk seal fapiaorule')
    assert.ok(dataInstall >= 0 && storageInstall > dataInstall && serviceRestart > storageInstall, log)
    assert.doesNotMatch(log, /--database-identity fapiaorule/)
    assert.match(log, /--optional-database-identities fapiaorule/)
    await assert.rejects(
      stat(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/fapiaorule.sqlite')),
      /ENOENT/,
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('remote deployment uses the encoded Fapiao storage directory argument', async () => {
  const fixture = await deployFixture()
  const storageDir = path.join(fixture.root, 'fapiaorule-external-uploads')
  try {
    fixture.args[15] = Buffer.from(storageDir).toString('base64')
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal((await stat(storageDir)).isDirectory(), true)
    const unit = await readFile(path.join(fixture.units, 'fapiaorule.service'), 'utf8')
    assert.match(unit, new RegExp(`FAPIAORULE_STORAGE_DIR=${storageDir}`))
    assert.match(unit, new RegExp(`ReadWritePaths=.*${storageDir}`))
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Fapiao rollout fails before live mutation when ubuntu cannot write the data directory', async () => {
  const fixture = await deployFixture()
  try {
    const fapiaoruleData = path.join(fixture.root, 'fapiaorule-data')
    await rm(fapiaoruleData, { recursive: true, force: true })
    const before = await liveSnapshot(fixture)

    const result = runRemote(fixture, '', { TRADA_TEST_FAPIAORULE_DIR_NOT_WRITABLE: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /must be writable by ubuntu/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    await assert.rejects(stat(fapiaoruleData), /ENOENT/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:restart/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Fapiao rollout skips a database whose runtime schema is not initialized yet', async () => {
  const fixture = await deployFixture()
  try {
    const fapiaoruleSqlite = path.join(fixture.root, 'fapiaorule-data/fapiaorule.sqlite')
    await mkdir(path.dirname(fapiaoruleSqlite), { recursive: true })
    const database = new DatabaseSync(fapiaoruleSqlite)
    database.close()
    const result = runRemote(fixture, '', { TRADA_TEST_FAPIAORULE_TABLE_MISSING: '1' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Skipping Fapiao deployment backup: custom_rule_categories is not initialized yet/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /--database-identity fapiaorule/)
    assert.match(log, /--optional-database-identities fapiaorule/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('maintenance activation failure stops before any application stack mutation and retains evidence', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_MAINTENANCE_INITIAL: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /maintenance/i)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:maintenance-attempt:1/)
    assert.doesNotMatch(log, /mv:.*\/web\/(?:passauth|selector|formdesk|seal|fapiaorule)/)
    assert.doesNotMatch(log, /systemctl:(restart|enable|disable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/nginx.site'),
      'utf8',
    )
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing FormDesk auth bridge env fails before any live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    await rm(fixture.formdeskBridge)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /FormDesk auth bridge env must exist/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback state is armed before the first web-root and systemd-unit move side effect', async () => {
  for (const scenario of ['web', 'unit']) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', { TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV: scenario })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /restoring previous release|rollback/i, scenario)
      assert.deepEqual(await liveSnapshot(fixture), before, scenario)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      assert.match(log, new RegExp(`mv:injected-after-live-side-effect:${scenario}`))
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('TERM waits for the guarded stable-tag child before rollback and retains interruption evidence', async () => {
  const fixture = await deployFixture()
  let running
  try {
    running = runRemoteAsync(fixture, { TRADA_TEST_BLOCK_STABLE_TAG: '1' })
    await waitForPath(path.join(fixture.state, 'stable-tag-blocked'))
    running.child.kill('SIGTERM')
    const result = await Promise.race([
      running.completion,
      new Promise((_, reject) => setTimeout(() => reject(new Error('TERM deployment fixture did not exit')), 15_000)),
    ])
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /SIGTERM|interrupted|termination/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const childTerminated = log.indexOf('stable-tag-child-terminated')
    const rollbackTag = log.indexOf('docker:image tag old-image stoka-app:latest')
    assert.ok(childTerminated >= 0, log)
    assert.doesNotMatch(log, /stable-tag-child-completed/)
    assert.ok(rollbackTag > childTerminated, log)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    if (running?.child && running.child.exitCode === null) running.child.kill('SIGKILL')
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment lock watchdog heartbeats throughout a long backup phase', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', {
      TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS: '1',
      TRADA_TEST_BACKUP_BLOCK: '1',
      TRADA_TEST_BACKUP_BLOCK_SECONDS: '2',
    })
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-heartbeat-query/, result.stderr || result.stdout)
    assert.match(log, /lock-heartbeat:TRADA_DEPLOY_LOCK_HEARTBEAT_WATCHDOG_/, result.stderr || result.stdout)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment retries one transient Stoka lock-session startup failure before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_EXIT_ONCE: '1' })
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.equal(log.match(/lock-session-start/g)?.length, 2, log)
    assert.match(result.stderr, /retrying Stoka deployment lock session/i)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment stops after two unexplained Stoka lock-session startup exits without live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_EXIT_ALWAYS: '1' })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.equal(log.match(/lock-session-start/g)?.length, 2, log)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment fails closed when the background lock heartbeat loses its PostgreSQL session', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const startedAt = Date.now()
    const result = runRemote(fixture, '', {
      TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS: '1',
      TRADA_TEST_BACKUP_BLOCK: '1',
      TRADA_TEST_BACKUP_BLOCK_SECONDS: '20',
      TRADA_TEST_LOCK_DROP_ON_WATCHDOG: '1',
    })
    const elapsedMs = Date.now() - startedAt
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /watchdog|heartbeat|lock session/i)
    assert.ok(elapsedMs < 12_000, `watchdog took ${elapsedMs}ms to interrupt a 20s child`)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /backup-block-completed/)
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('remote deployment captures and rolls back every live surface on late failure', async () => {
  const remote = await readFile(remoteUrl, 'utf8')

  assert.match(remote, /trap .*EXIT/)
  assert.doesNotMatch(remote, /deploy_error_status/)
  assert.match(remote, /rollback_deployment/)
  assert.match(remote, /previous_active_release/)
  assert.match(remote, /previous_stoka_image/)
  assert.match(remote, /previous_seal_enabled_state/)
  assert.match(remote, /previous_fapiaorule_enabled_state/)
  assert.match(remote, /previous_expenses_enabled_state/)
  assert.match(remote, /restore_web_roots/)
  assert.match(remote, /restore_systemd_units/)
  assert.match(remote, /restore_stoka_environment/)
  assert.match(remote, /restore_stoka_container/)
  assert.match(remote, /restore_nginx/)
  assert.match(remote, /verify_previous_services/)
  assert.match(remote, /handle_exit\(\)[\s\S]*trap '' HUP INT TERM[\s\S]*rollback_deployment/)
})

test('success commits the release only after internal, edge and normal-TLS checks', async () => {
  const remote = await readFile(remoteUrl, 'utf8')
  const internalHealth = remote.lastIndexOf('127.0.0.1:3000/api/health')
  const finalNginx = remote.lastIndexOf('run_with_stoka_lock_watchdog install_final_nginx')
  const nginxGenerationHealth = remote.lastIndexOf('fapiao-route-generation')
  const legacyRedirectHealth = remote.indexOf('wait_for_http_redirect fapiaorule-legacy-redirect')
  const edgeHealth = remote.lastIndexOf('https://127.0.0.1/trada/fapiao/')
  const publicHealth = remote.lastIndexOf('public-fapiao')
  const publicLegacyRedirectHealth = remote.lastIndexOf('public-fapiaorule-legacy-redirect')
  const commitRelease = remote.indexOf('commit_current_release')

  assert.ok(internalHealth >= 0 && internalHealth < commitRelease)
  assert.ok(finalNginx >= 0 && finalNginx < nginxGenerationHealth && nginxGenerationHealth < legacyRedirectHealth && legacyRedirectHealth < edgeHealth)
  assert.ok(edgeHealth >= 0 && edgeHealth < commitRelease)
  assert.ok(publicHealth >= 0 && publicHealth < commitRelease)
  assert.ok(publicLegacyRedirectHealth >= 0 && publicLegacyRedirectHealth < commitRelease)
  assert.match(remote, /wait_for_http_redirect\(\)/)
  assert.match(remote, /trada\/fapiaorule\/rules\?view=legacy[\s\S]*trada\/fapiao\/rules\?view=legacy/)
  assert.match(remote, /STOKA_INITIAL_ADMIN_PASSWORD/)
  assert.match(remote, /remove_legacy_stoka_initial_admin_password/)
  assert.match(remote, /systemctl enable seal/)
  assert.match(remote, /systemctl enable fapiaorule/)
  assert.match(remote, /systemctl enable expenses/)
  assert.match(remote, /install-nginx-config\.sh[\s\S]*--allow-managed-location-additions/)
  assert.match(remote, /systemd-analyze verify[\s\S]*passauth_unit_stage[\s\S]*fapiaorule_unit_stage[\s\S]*expenses_unit_stage/)
  assert.doesNotMatch(remote, /WorkingDirectory="/)
  assert.doesNotMatch(remote, /EnvironmentFile="/)

  const sealUnit = remote.match(/SEAL_UNIT_CONTENT[\s\S]*?SEAL_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.doesNotMatch(sealUnit, /SESSION_COOKIE_PATH/)
  const fapiaoruleUnit = remote.match(/FAPIAORULE_UNIT_CONTENT[\s\S]*?FAPIAORULE_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.match(fapiaoruleUnit, /PLATFORM_AUTH_MODE=required/)
  assert.match(fapiaoruleUnit, /PORT=8793/)
  assert.match(remote, /fapiaorule_storage_dir="\$\(decode_arg "\$\{16\}"\)"[\s\S]*fapiaorule_storage_dir="\$\{fapiaorule_storage_dir:-\$fapiaorule_data_dir\/uploads\}"/)
  assert.match(fapiaoruleUnit, /Environment="FAPIAORULE_STORAGE_DIR=\$fapiaorule_storage_dir_unit"/)
  assert.match(fapiaoruleUnit, /ReadWritePaths=.*"\$fapiaorule_storage_dir_unit"/)
  assert.doesNotMatch(fapiaoruleUnit, /SESSION_COOKIE_PATH/)
  const expensesUnit = remote.match(/EXPENSES_UNIT_CONTENT[\s\S]*?EXPENSES_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.match(expensesUnit, /PLATFORM_AUTH_MODE=required/)
  assert.match(expensesUnit, /PORT=8794/)
  assert.match(expensesUnit, /EnvironmentFile=\$expenses_env_file_unit/)
  assert.match(expensesUnit, /Environment="EXPENSES_STORAGE_DIR=\$expenses_storage_dir_unit"/)
  assert.match(expensesUnit, /ReadWritePaths=.*"\$expenses_storage_dir_unit"/)
  assert.doesNotMatch(expensesUnit, /SESSION_COOKIE_PATH/)
  assert.ok(remote.lastIndexOf('public-expenses') < commitRelease)
})

test('Fapiao Nginx generation-gate failure rolls back and does not commit current release', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const currentPath = path.join(fixture.remoteRoot, '.trada-deploy/current')
    const currentBefore = await realpath(currentPath)
    const result = runRemote(fixture, '', { TRADA_TEST_FAPIAO_GENERATION_STATUS: '404' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /fapiao-route-generation/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal(await realpath(currentPath), currentBefore)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked build failure performs zero live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'build')
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
    assert.doesNotMatch(log, /lock-session-start/)
    await assert.rejects(readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked late-health failure restores static roots, units, env, Seal enablement and old Stoka image', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'late-health')
    assert.notEqual(result.status, 0, result.stdout)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /\/remote$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image tag old-image stoka-app:latest/)
    assert.match(log, /docker:.*\bup\b.*--no-build/)
    assert.match(log, /systemctl:disable seal/)
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
    assert.equal((log.match(/^nginx-install:maintenance$/gm) ?? []).length, 2, log)
    assert.equal((log.match(/nginx-install:final/g) ?? []).length, 1, log)
    const rollbackMaintenance = log.lastIndexOf('nginx-install:maintenance')
    const rollbackContainer = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const nginxRestoreReload = log.lastIndexOf('systemctl:reload nginx')
    assert.ok(rollbackMaintenance >= 0 && rollbackContainer > rollbackMaintenance, log)
    assert.ok(nginxRestoreReload > rollbackContainer, log)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed release accumulates and reports candidate and rollback image cleanup failures', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_IMAGE_CLEANUP: 'both' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /candidate image cleanup failed/i)
    assert.match(result.stderr, /rollback image cleanup failed/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image-rm-failed:trada-stoka-candidate:test-release/)
    assert.match(log, /docker:image-rm-failed:trada-stoka-rollback:test-release/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback stops before restoring the old stack when the maintenance gate cannot be reactivated', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_MAINTENANCE_ROLLBACK: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /maintenance|Rollback incomplete/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:maintenance-attempt:2/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    assert.doesNotMatch(log, /mv:.*\.trada-old-test-release .*\/web\/(?:passauth|selector|formdesk|seal|fapiaorule)/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('every staged web and unit swap midpoint restores untouched live surfaces', async () => {
  for (const failAt of [
    'after-passauth-swap', 'after-selector-swap', 'after-formdesk-swap', 'after-seal-swap', 'after-fapiaorule-swap',
    'after-passauth-unit-swap', 'after-formdesk-unit-swap', 'after-seal-unit-swap', 'after-fapiaorule-unit-swap',
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, failAt)
      assert.notEqual(result.status, 0, failAt)
      assert.deepEqual(await liveSnapshot(fixture), before, failAt)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('an early restore failure is accumulated even when later rollback checks succeed', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_RESTORE: '1' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Rollback incomplete/)
    assert.match(result.stderr, /Rollback evidence retained/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:is-active --quiet seal/)
    assert.equal([...log.matchAll(/docker:.*\bup\b/g)].length, 1)
    assert.doesNotMatch(log, /systemctl:reload nginx/)
    await readFile(path.join(fixture.state, 'maintenance-active'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked successful deployment commits current release and removes only the legacy Stoka password', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const after = await liveSnapshot(fixture)
    assert.ok(after.web.every((value) => value.startsWith('new-')))
    assert.ok(after.units.every((value) => value.includes('/.trada-deploy/releases/test-release')))
    assert.doesNotMatch(after.units[2], /SESSION_COOKIE_PATH/)
    assert.doesNotMatch(after.env, /^STOKA_INITIAL_ADMIN_PASSWORD=/m)
    assert.match(after.env, /^STOKA_POSTGRES_PASSWORD=test-only$/m)
    assert.equal((await stat(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'))).mode & 0o777, 0o600)
    assert.equal(after.sealEnabled, 'enabled')
    assert.equal(after.fapiaoruleEnabled, 'enabled')
    assert.equal(after.dockerImage, 'new-image')
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('successful release reports cleanup failure with a warning and nonzero status without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_SUCCESS_CLEANUP: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /committed.*cleanup|cleanup.*operator attention/i)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /rm:injected-success-cleanup-failure/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment lock, schema, and systemd-unit uncertainty fail before any live mutation', async () => {
  for (const [name, env] of [
    ['lock', { TRADA_TEST_LOCK_CONFLICT: '1' }],
    ['running-job', { TRADA_TEST_RUNNING_JOB_CONFLICT: '1' }],
    ['schema', { TRADA_TEST_SCHEMA_CONFLICT: '1' }],
    ['systemd-unit', { TRADA_TEST_UNIT_VERIFY_FAIL: '1' }],
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', env)
      assert.notEqual(result.status, 0, name)
      if (name === 'running-job') {
        assert.match(result.stderr, /running restore or backup/i)
      }
      assert.deepEqual(await liveSnapshot(fixture), before, name)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      if (name === 'lock' || name === 'running-job') {
        assert.equal(log.match(/lock-session-start/g)?.length, 1, `${name}: ${log}`)
      }
      assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/, name)
      assert.doesNotMatch(log, /docker:.*\bup\b/, name)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('current-release commit failure rolls back while the Stoka deploy lock is still held', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_CURRENT_COMMIT: '1' })
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const rollbackIndex = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const lockEndIndex = log.lastIndexOf('lock-session-end')
    assert.ok(rollbackIndex >= 0 && lockEndIndex > rollbackIndex, 'rollback must complete before lock release')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('lock-release failure after healthy commit preserves the committed release without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_RELEASE_FAIL: '1' })
    assert.notEqual(result.status, 0)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})
