import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, realpathSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  backupFeishuIdentityDatabaseOnline,
  backupSqliteDatabaseOnline,
  createAppDeploymentBackupManifest,
  createDeploymentBackupManifest,
} from './create-deploy-backups.mjs'
import { inspectFeishuIdentityStorage } from './feishu-identity-storage.mjs'

const identityStoreModule = new URL('../../../../packages/feishu-identity/src/store.ts', import.meta.url).href
const tempRoot = realpathSync(os.tmpdir())
const identityMarkerFilename = '.feishu-identity-initialized.json'

function createFeishuIdentityMarker(directory) {
  writeFileSync(path.join(directory, identityMarkerFilename), `${JSON.stringify({
    schemaVersion: 1,
    operation: 'first-initialization',
    createdAt: '2026-10-25T00:00:00.000Z',
  })}\n`, { mode: 0o600 })
}

function runActualIdentityStore(databasePath, body) {
  return spawnSync(process.execPath, [
    '--import', 'tsx/esm', '--input-type=module', '-e',
    `import { createFeishuIdentityStore } from ${JSON.stringify(identityStoreModule)};
     const store = createFeishuIdentityStore(process.argv[1]);
     try { ${body} } finally { store.close(); }`,
    databasePath,
  ], { cwd: process.cwd(), encoding: 'utf8' })
}

function createSqlite(filePath, table) {
  const database = new DatabaseSync(filePath)
  try {
    database.exec(`create table ${table} (id text primary key, value text not null)`)
    database.prepare(`insert into ${table} (id, value) values (?, ?)`).run('fixture-1', 'preserved')
  } finally {
    database.close()
  }
}

function initializeFeishuIdentitySchema(database) {
  database.exec(`
    pragma foreign_keys=on;
    create table integration_identity_schema (version integer primary key check(version=1));
    insert into integration_identity_schema values (1);
    create table feishu_person_identities (
      tenant_key text not null, auth_user_id text not null, user_id text not null,
      display_name text not null, status text not null check(status in ('active','revoked')), version integer not null,
      primary key (tenant_key, auth_user_id), unique(tenant_key,user_id)
    );
    create table feishu_identity_connections (
      module text not null, connection_id text not null, app_id text not null, tenant_key text not null,
      name text not null, enabled integer not null, primary key(module,connection_id)
    );
    create table feishu_identity_evidence (
      tenant_key text not null, auth_user_id text not null, source_module text not null,
      connection_id text not null, app_id text not null, id_type text not null check(id_type='user_id'),
      verified_at text not null, primary key(tenant_key,auth_user_id,source_module,connection_id)
    );
    create table feishu_identity_audit (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      action text not null, version integer not null, created_at text not null
    );
    create table feishu_identity_conflicts (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      source_module text not null, connection_id text not null, created_at text not null
    );
    create table feishu_identity_binding_intents (
      tenant_key text not null,auth_user_id text not null,version integer not null,expires_at integer not null,
      primary key(tenant_key,auth_user_id)
    );
  `)
}

function createFeishuIdentitySqlite(filePath) {
  const database = new DatabaseSync(filePath)
  try { initializeFeishuIdentitySchema(database) } finally { database.close() }
  createFeishuIdentityMarker(path.dirname(filePath))
}

function addButtercheckBackupFixture(directory) {
  const filename = path.join(directory, 'buttercheck.sqlite')
  if (!existsSync(filename)) createSqlite(filename, 'buttercheck_capability_overrides')
  chmodSync(filename, 0o600)
}
function createButtercheckManifestFixture(directory, operation, apps, options) {
  addButtercheckBackupFixture(directory)
  return createAppDeploymentBackupManifest(directory, operation, apps, options)
}

function validStokaDump() {
  const tables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
  return [
    '-- PostgreSQL database dump',
    '-- Dumped from database version 16.4',
    '-- Dumped by pg_dump version 16.4',
    ...tables.map((table) => `CREATE TABLE public.${table} (\n  id text NOT NULL\n);`),
    ...tables.flatMap((table) => [
      `COPY public.${table} (id) FROM stdin;`,
      table === 'users' ? 'fixture-user' : '',
      '\\.',
    ].filter(Boolean)),
    `-- ${'verified-app-deploy-backup '.repeat(80)}`,
    '-- PostgreSQL database dump complete',
    '',
  ].join('\n')
}

function richerManifest() {
  return {
    schemaVersion: 1,
    application: 'richer',
    backupId: 'deploy-fixture-001',
    databaseIdentity: 'richer',
    databaseFormat: 'postgresql-custom',
    databaseSnapshot: 'pg-dump-consistent-snapshot',
  }
}

test('app-manifest CLI accepts one business app and emits its manifest', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-cli-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    createSqlite(path.join(directory, 'expenses.sqlite'), 'custom_rule_categories')
    const result = spawnSync(process.execPath, [
      'trada/tooling/scripts/ops/create-deploy-backups.mjs', 'app-manifest',
      '--directory', directory, '--operation', 'app-release:cli', '--apps', 'expenses',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(Object.keys(JSON.parse(result.stdout).artifacts), ['expenses'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Expenses-only app manifest requires only its online SQLite backup', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-expenses-'))
  try {
    const source = path.join(root, 'source.sqlite')
    const directory = path.join(root, 'backups')
    createSqlite(source, 'custom_rule_categories')
    await backupSqliteDatabaseOnline({
      source,
      destination: path.join(directory, 'expenses.sqlite'),
      databaseIdentity: 'expenses',
      requiredTable: 'custom_rule_categories',
    })

    const result = createAppDeploymentBackupManifest(directory, 'app-release:expenses', ['expenses'])
    assert.deepEqual(Object.keys(result.manifest.artifacts), ['expenses'])
    assert.equal(result.manifest.artifacts.expenses.schemaIdentity, 'custom_rule_categories')
    assert.deepEqual(JSON.parse(await readFile(result.manifestPath, 'utf8')).artifacts, result.manifest.artifacts)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Buttercheck requires an online permissions backup and never treats it as ephemeral', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-buttercheck-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    assert.throws(() => createAppDeploymentBackupManifest(directory, 'app-release:buttercheck', ['buttercheck']), /buttercheck SQLite backup is not accessible/)
    const source = path.join(root, 'permissions.sqlite')
    createSqlite(source, 'buttercheck_capability_overrides')
    await backupSqliteDatabaseOnline({ source, destination: path.join(directory, 'buttercheck.sqlite'), databaseIdentity: 'buttercheck', requiredTable: 'buttercheck_capability_overrides' })
    const result = createAppDeploymentBackupManifest(directory, 'app-release:buttercheck', ['buttercheck'])
    assert.deepEqual(Object.keys(result.manifest.artifacts), ['buttercheck'])
    assert.equal(result.manifest.artifacts.buttercheck.schemaIdentity, 'buttercheck_capability_overrides')
    assert.deepEqual(JSON.parse(await readFile(result.manifestPath, 'utf8')).artifacts, result.manifest.artifacts)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('Folio-only backup records its verified SQLite schema identity', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-folio-'))
  try {
    const source = path.join(root, 'source.sqlite')
    const directory = path.join(root, 'backups')
    createSqlite(source, 'folio_records')
    await backupSqliteDatabaseOnline({
      source,
      destination: path.join(directory, 'folio.sqlite'),
      databaseIdentity: 'folio',
      requiredTable: 'folio_records',
    })
    const result = createAppDeploymentBackupManifest(directory, 'app-release:folio', ['folio'])
    assert.deepEqual(Object.keys(result.manifest.artifacts), ['folio'])
    assert.equal(result.manifest.artifacts.folio.schemaIdentity, 'folio_records')
    assert.deepEqual(JSON.parse(await readFile(result.manifestPath, 'utf8')).artifacts, result.manifest.artifacts)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Label backup preserves its templates in a verified SQLite snapshot', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-label-'))
  try {
    const source = path.join(root, 'source.sqlite')
    const directory = path.join(root, 'backups')
    createSqlite(source, 'label_user_templates')
    await backupSqliteDatabaseOnline({
      source,
      destination: path.join(directory, 'label.sqlite'),
      databaseIdentity: 'label',
      requiredTable: 'label_user_templates',
    })
    const result = createAppDeploymentBackupManifest(directory, 'app-release:label', ['label'])
    assert.deepEqual(Object.keys(result.manifest.artifacts), ['label'])
    assert.equal(result.manifest.artifacts.label.schemaIdentity, 'label_user_templates')
    assert.equal(JSON.parse(await readFile(result.manifestPath, 'utf8')).artifacts.label.sha256, result.manifest.artifacts.label.sha256)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Stoka dump and Richer verified-manifest evidence are independently recorded', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-stoka-richer-'))
  try {
    const directory = path.join(root, 'backups')
    const richerBackup = path.join(root, 'richer-backup')
    await mkdir(directory)
    await mkdir(richerBackup)
    await writeFile(path.join(directory, 'stoka.sql'), validStokaDump(), { mode: 0o600 })
    await writeFile(path.join(richerBackup, 'backup-manifest.json'), `${JSON.stringify(richerManifest())}\n`, { mode: 0o600 })

    const result = createAppDeploymentBackupManifest(directory, 'app-release:stoka-richer', ['stoka', 'richer'], { richerBackup })
    assert.deepEqual(Object.keys(result.manifest.artifacts).sort(), ['richer', 'stoka'])
    assert.equal(result.manifest.artifacts.stoka.databaseIdentity, 'stoka')
    assert.equal(result.manifest.artifacts.richer.databaseIdentity, 'richer')
    assert.equal(result.manifest.artifacts.richer.verifiedBackupManifestPath, path.join(richerBackup, 'backup-manifest.json'))
    assert.equal(result.manifest.artifacts.richer.sha256, result.manifest.artifacts.richer.verifiedBackupManifestSha256)
    assert.ok((await stat(path.join(directory, 'richer-backup-manifest.json'))).isFile())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects unknown, empty, missing, corrupt, and symbolic-link app backup inputs without a central manifest', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-app-backup-reject-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    for (const apps of [[], ['passauth'], ['expenses', 'expenses']]) {
      assert.throws(() => createAppDeploymentBackupManifest(directory, 'app-release:reject', apps), /app collection|unsupported|duplicate/i)
    }
    assert.throws(() => createAppDeploymentBackupManifest(directory, 'app-release:missing', ['expenses']), /not accessible|does not exist/i)
    await writeFile(path.join(directory, 'expenses.sqlite'), 'not a SQLite database', { mode: 0o600 })
    assert.throws(() => createAppDeploymentBackupManifest(directory, 'app-release:corrupt', ['expenses']), /SQLite|file is not a database/i)
    const richerBackup = path.join(root, 'richer-backup')
    await mkdir(richerBackup)
    await writeFile(path.join(root, 'outside.json'), JSON.stringify(richerManifest()))
    await symlink(path.join(root, 'outside.json'), path.join(richerBackup, 'backup-manifest.json'))
    assert.throws(() => createAppDeploymentBackupManifest(directory, 'app-release:richer-link', ['richer'], { richerBackup }), /symbolic link|regular file/i)
    await assert.rejects(stat(path.join(directory, 'backup-manifest.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity sidecar uses an online snapshot that restores identity and revocation state', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-backup-'))
  try {
    const source = path.join(root, 'identity-source.sqlite')
    const directory = path.join(root, 'backups')
    const destination = path.join(directory, 'feishu-identity.sqlite')
    const setup = runActualIdentityStore(source, `
      const connection = { module: 'seal', connectionId: 'fixture-connection', appId: 'fixture-app',
        tenantKey: 'tenant-fixture', name: 'Fixture Org', enabled: true,
        idType: 'user_id', verification: 'oauth-user-info' };
      store.record('account-active', { ...connection, userId: 'user-active', displayName: 'Active Fixture' });
      store.record('account-revoked', { ...connection, userId: 'user-revoked', displayName: 'Revoked Fixture' });
      store.revoke('account-revoked', 'tenant-fixture', 1);
    `)
    assert.equal(setup.status, 0, setup.stderr)
    createFeishuIdentityMarker(root)
    const writer = new DatabaseSync(source)
    try {
      writer.exec('pragma journal_mode=wal')
      const snapshot = await backupFeishuIdentityDatabaseOnline({ source, destination })
      assert.equal(snapshot.databaseIdentity, 'feishu-identity')
      assert.equal(snapshot.schemaIdentity, 'integration_identity_schema')
      assert.equal(snapshot.quickCheck, 'ok')
      assert.equal(snapshot.initializationMarker.filename, identityMarkerFilename)
      writer.exec("update feishu_person_identities set status='active', version=3 where auth_user_id='account-revoked'")
    } finally {
      writer.close()
    }

    const result = createButtercheckManifestFixture(directory, 'app-release:identity', ['buttercheck'], {
      feishuIdentityState: 'disabled-existing',
    })
    assert.deepEqual(Object.keys(result.manifest.artifacts), ['buttercheck', 'feishu-identity'])
    assert.equal(result.manifest.artifacts['feishu-identity'].source, 'feishu-identity-sqlite')
    assert.equal(result.manifest.artifacts['feishu-identity'].filename, 'feishu-identity.sqlite')
    assert.equal(result.manifest.artifacts['feishu-identity'].initializationMarker.filename, identityMarkerFilename)

    const restoredDirectory = path.join(root, 'restored')
    await mkdir(restoredDirectory, { mode: 0o700 })
    const restoredPath = path.join(restoredDirectory, 'feishu-identity.sqlite')
    await copyFile(destination, restoredPath)
    await copyFile(path.join(directory, identityMarkerFilename), path.join(restoredDirectory, identityMarkerFilename))
    assert.equal(inspectFeishuIdentityStorage({
      enabled: true,
      passauthSqlitePath: path.join(restoredDirectory, 'passauth.sqlite'),
      sqlitePath: restoredPath,
      expectedUid: process.getuid(),
    }).state, 'enabled-existing')
    const restored = new DatabaseSync(restoredPath)
    try {
      assert.deepEqual(
        restored.prepare('select auth_user_id, status, version from feishu_person_identities order by auth_user_id').all().map((row) => ({ ...row })),
        [
          { auth_user_id: 'account-active', status: 'active', version: 1 },
          { auth_user_id: 'account-revoked', status: 'revoked', version: 2 },
        ],
      )
    } finally {
      restored.close()
    }
    const actualStore = runActualIdentityStore(restoredPath, `
      const revoked = store.get('account-revoked', 'tenant-fixture');
      const newlyRevoked = store.revoke('account-active', 'tenant-fixture', 1);
      console.log(JSON.stringify({ revoked, newlyRevoked }));
    `)
    assert.equal(actualStore.status, 0, actualStore.stderr)
    const reopened = JSON.parse(actualStore.stdout)
    assert.deepEqual(
      { status: reopened.revoked.status, version: reopened.revoked.version, displayName: reopened.revoked.displayName },
      { status: 'revoked', version: 2, displayName: 'Revoked Fixture' },
    )
    assert.deepEqual(
      { status: reopened.newlyRevoked.status, version: reopened.newlyRevoked.version },
      { status: 'revoked', version: 2 },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity manifest distinguishes disabled uninitialized, disabled existing, and enabled missing', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-state-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    const skipped = createButtercheckManifestFixture(directory, 'app-release:uninitialized', ['buttercheck'], {
      feishuIdentityState: 'disabled-uninitialized',
    })
    assert.deepEqual(Object.keys(skipped.manifest.artifacts), ['buttercheck'])

    const second = path.join(root, 'second')
    await mkdir(second)
    assert.throws(
      () => createButtercheckManifestFixture(second, 'app-release:enabled-missing', ['buttercheck'], {
        feishuIdentityState: 'enabled-existing',
      }),
      /Feishu identity backup or initialization marker is missing/i,
    )
    assert.throws(
      () => createButtercheckManifestFixture(second, 'app-release:disabled-missing', ['buttercheck'], {
        feishuIdentityState: 'disabled-existing',
      }),
      /Feishu identity backup or initialization marker is missing/i,
    )

    const third = path.join(root, 'third')
    await mkdir(third)
    createFeishuIdentitySqlite(path.join(third, 'feishu-identity.sqlite'))
    assert.throws(
      () => createButtercheckManifestFixture(third, 'app-release:untracked', ['buttercheck'], {
        feishuIdentityState: 'disabled-uninitialized',
      }),
      /Feishu identity backup or initialization marker is unexpected/i,
    )
    assert.throws(
      () => createButtercheckManifestFixture(third, 'app-release:invalid', ['buttercheck'], {
        feishuIdentityState: 'unknown',
      }),
      /Feishu identity state/i,
    )

    const markerOnly = path.join(root, 'marker-only')
    await mkdir(markerOnly)
    createFeishuIdentityMarker(markerOnly)
    assert.throws(
      () => createButtercheckManifestFixture(markerOnly, 'app-release:marker-only', ['buttercheck'], {
        feishuIdentityState: 'disabled-uninitialized',
      }),
      /initialization marker is unexpected/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full deployment manifest includes an existing Feishu identity sidecar and rejects implicit omission', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-full-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    createSqlite(path.join(directory, 'passauth.sqlite'), 'shared_accounts')
    createFeishuIdentitySqlite(path.join(directory, 'feishu-identity.sqlite'))
    await writeFile(path.join(directory, 'stoka.sql'), validStokaDump(), { mode: 0o600 })
    const optionalDatabaseIdentities = ['formdesk', 'seal', 'expenses', 'calculator', 'folio', 'label', 'buttercheck']

    assert.throws(
      () => createDeploymentBackupManifest(directory, 'production-deploy:implicit', { optionalDatabaseIdentities }),
      /requires an explicit Feishu identity state/i,
    )
    const missingFlag = spawnSync(process.execPath, [
      'trada/tooling/scripts/ops/create-deploy-backups.mjs', 'manifest',
      '--directory', directory, '--operation', 'production-deploy:implicit-cli',
      '--optional-database-identities', optionalDatabaseIdentities.join(','),
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(missingFlag.status, 0)
    assert.match(missingFlag.stderr, /requires an explicit Feishu identity state/i)
    assert.throws(
      () => createDeploymentBackupManifest(directory, 'production-deploy:optional', {
        optionalDatabaseIdentities: [...optionalDatabaseIdentities, 'feishu-identity'],
      feishuIdentityState: 'enabled-existing',
      }),
      /state must be declared separately/i,
    )
    const result = createDeploymentBackupManifest(directory, 'production-deploy:identity', {
      optionalDatabaseIdentities,
      feishuIdentityState: 'enabled-existing',
    })
    assert.deepEqual(Object.keys(result.manifest.artifacts).sort(), ['feishu-identity', 'passauth', 'stoka'])
    assert.equal(result.manifest.artifacts['feishu-identity'].schemaIdentity, 'integration_identity_schema')
    assert.equal(result.manifest.artifacts['feishu-identity'].initializationMarker.filename, identityMarkerFilename)
    assert.equal(result.manifest.artifacts.passauth.feishuIdentityState, 'enabled-existing')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full manifest records explicitly disabled and uninitialized identity state without an artifact', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-full-uninitialized-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    createSqlite(path.join(directory, 'passauth.sqlite'), 'shared_accounts')
    await writeFile(path.join(directory, 'stoka.sql'), validStokaDump(), { mode: 0o600 })
    const result = createDeploymentBackupManifest(directory, 'production-deploy:uninitialized', {
      optionalDatabaseIdentities: ['formdesk', 'seal', 'expenses', 'calculator', 'folio', 'label', 'buttercheck'],
      feishuIdentityState: 'disabled-uninitialized',
    })
    assert.deepEqual(Object.keys(result.manifest.artifacts).sort(), ['passauth', 'stoka'])
    assert.equal(result.manifest.artifacts.passauth.feishuIdentityState, 'disabled-uninitialized')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('quiesced full manifest can include verified Richer evidence with PassAuth sidecar state', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-quiesced-'))
  try {
    const directory = path.join(root, 'backups')
    const richerBackup = path.join(root, 'richer-backup')
    await mkdir(directory)
    await mkdir(richerBackup)
    for (const [identity, table] of [
      ['passauth', 'shared_accounts'], ['formdesk', 'users'], ['seal', 'seal_cases'],
      ['expenses', 'custom_rule_categories'], ['calculator', 'calculator_saved_calculations'],
    ]) createSqlite(path.join(directory, `${identity}.sqlite`), table)
    createFeishuIdentitySqlite(path.join(directory, 'feishu-identity.sqlite'))
    await writeFile(path.join(directory, 'stoka.sql'), validStokaDump(), { mode: 0o600 })
    await writeFile(path.join(richerBackup, 'backup-manifest.json'), `${JSON.stringify(richerManifest())}\n`, { mode: 0o600 })

    const result = createDeploymentBackupManifest(directory, 'production-deploy-quiesced:fixture', {
      optionalDatabaseIdentities: ['folio', 'label', 'buttercheck'],
      feishuIdentityState: 'disabled-existing',
      richerBackup,
    })
    assert.deepEqual(Object.keys(result.manifest.artifacts).sort(), [
      'calculator', 'expenses', 'feishu-identity', 'formdesk', 'passauth', 'richer', 'seal', 'stoka',
    ])
    assert.equal(result.manifest.artifacts.passauth.feishuIdentityState, 'disabled-existing')
    assert.equal(result.manifest.artifacts['feishu-identity'].initializationMarker.operation, 'first-initialization')
    assert.equal(result.manifest.artifacts.richer.verifiedBackupManifestSha256, result.manifest.artifacts.richer.sha256)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity backup rejects wrong destination and invalid sidecar schema', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-invalid-'))
  try {
    const source = path.join(root, 'source.sqlite')
    createSqlite(source, 'wrong_table')
    createFeishuIdentityMarker(root)
    await assert.rejects(
      backupFeishuIdentityDatabaseOnline({ source, destination: path.join(root, 'wrong-name.sqlite') }),
      /destination must be named feishu-identity\.sqlite/i,
    )
    const directory = path.join(root, 'backups')
    await assert.rejects(
      backupFeishuIdentityDatabaseOnline({ source, destination: path.join(directory, 'feishu-identity.sqlite') }),
      /schema identity failed.*integration_identity_schema/i,
    )
    await assert.rejects(stat(path.join(directory, 'feishu-identity.sqlite')), /ENOENT/)

    await mkdir(directory, { recursive: true })
    await copyFile(path.join(root, identityMarkerFilename), path.join(directory, identityMarkerFilename))
    await symlink(source, path.join(directory, 'feishu-identity.sqlite'))
    assert.throws(
      () => createButtercheckManifestFixture(directory, 'app-release:sidecar-link', ['buttercheck'], {
        feishuIdentityState: 'disabled-existing',
      }),
      /regular file|symbolic link/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity snapshot and manifest reject an unpaired initialization marker', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-unpaired-'))
  try {
    const source = path.join(root, 'feishu-identity.sqlite')
    const directory = path.join(root, 'backups')
    await mkdir(directory)
    createFeishuIdentitySqlite(source)
    await rm(path.join(root, identityMarkerFilename))
    await assert.rejects(
      backupFeishuIdentityDatabaseOnline({ source, destination: path.join(directory, 'feishu-identity.sqlite') }),
      /marker|missing|inaccessible/i,
    )
    createFeishuIdentitySqlite(path.join(directory, 'feishu-identity.sqlite'))
    await rm(path.join(directory, identityMarkerFilename))
    assert.throws(
      () => createButtercheckManifestFixture(directory, 'app-release:unpaired', ['buttercheck'], {
        feishuIdentityState: 'disabled-existing',
      }),
      /marker is missing/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity snapshot rejects wrong version, missing revocation schema, foreign schema and text input', async () => {
  for (const [name, mutate] of [
    ['wrong-version', (database) => {
      database.exec('drop table integration_identity_schema; create table integration_identity_schema (version integer); insert into integration_identity_schema values (2)')
    }],
    ['missing-intents', (database) => database.exec('drop table feishu_identity_binding_intents')],
    ['foreign-table', (database) => database.exec('create table shared_accounts (id text)')],
    ['foreign-view', (database) => database.exec('create view unrelated_view as select version from integration_identity_schema')],
    ['same-name-shell', (database) => database.exec('drop table feishu_identity_audit; create table feishu_identity_audit (id text)')],
    ['missing-identity-unique', (database) => database.exec(`
      drop table feishu_person_identities;
      create table feishu_person_identities (
        tenant_key text not null, auth_user_id text not null, user_id text not null,
        display_name text not null, status text not null check(status in ('active','revoked')),
        version integer not null, primary key(tenant_key,auth_user_id)
      );
    `)],
  ]) {
    const root = await mkdtemp(path.join(tempRoot, `trada-feishu-identity-${name}-`))
    try {
      const source = path.join(root, 'source.sqlite')
      const destination = path.join(root, 'backups', 'feishu-identity.sqlite')
      createFeishuIdentitySqlite(source)
      const database = new DatabaseSync(source)
      try { mutate(database) } finally { database.close() }
      await assert.rejects(
        backupFeishuIdentityDatabaseOnline({ source, destination }),
        /feishu-identity SQLite backup (?:has foreign or missing module-owned schema|columns differ|constraints differ|schema version must be 1|identity uniqueness constraint is missing)/i,
      )
      await assert.rejects(stat(destination), /ENOENT/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-text-'))
  try {
    const source = path.join(root, 'source.sqlite')
    const destination = path.join(root, 'backups', 'feishu-identity.sqlite')
    await writeFile(source, 'not a SQLite database')
    createFeishuIdentityMarker(root)
    await assert.rejects(backupFeishuIdentityDatabaseOnline({ source, destination }), /SQLite|database/i)
    await assert.rejects(stat(destination), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Feishu identity CLI fixes snapshot identity and accepts an explicit existing state', async () => {
  const root = await mkdtemp(path.join(tempRoot, 'trada-feishu-identity-cli-'))
  try {
    const source = path.join(root, 'source.sqlite')
    const directory = path.join(root, 'backups')
    const destination = path.join(directory, 'feishu-identity.sqlite')
    createFeishuIdentitySqlite(source)
    const snapshot = spawnSync(process.execPath, [
      'trada/tooling/scripts/ops/create-deploy-backups.mjs', 'feishu-identity-sqlite',
      '--source', source, '--destination', destination,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(snapshot.status, 0, snapshot.stderr)
    assert.equal(JSON.parse(snapshot.stdout).databaseIdentity, 'feishu-identity')

    addButtercheckBackupFixture(directory)
    const manifest = spawnSync(process.execPath, [
      'trada/tooling/scripts/ops/create-deploy-backups.mjs', 'app-manifest',
      '--directory', directory, '--operation', 'app-release:identity-cli', '--apps', 'buttercheck',
      '--feishu-identity-state', 'disabled-existing',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(manifest.status, 0, manifest.stderr)
    assert.deepEqual(Object.keys(JSON.parse(manifest.stdout).artifacts), ['buttercheck', 'feishu-identity'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
