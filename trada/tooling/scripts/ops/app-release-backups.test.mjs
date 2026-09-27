import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  backupSqliteDatabaseOnline,
  createAppDeploymentBackupManifest,
} from './create-deploy-backups.mjs'

function createSqlite(filePath, table) {
  const database = new DatabaseSync(filePath)
  try {
    database.exec(`create table ${table} (id text primary key, value text not null)`)
    database.prepare(`insert into ${table} (id, value) values (?, ?)`).run('fixture-1', 'preserved')
  } finally {
    database.close()
  }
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-cli-'))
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-expenses-'))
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

test('ButterCheck-only app manifest records no persistent backup artifact', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-buttercheck-'))
  try {
    const directory = path.join(root, 'backups')
    await mkdir(directory)

    const result = createAppDeploymentBackupManifest(directory, 'app-release:buttercheck', ['buttercheck'])
    assert.deepEqual(result.manifest.artifacts, {})
    assert.deepEqual(JSON.parse(await readFile(result.manifestPath, 'utf8')).artifacts, {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Folio-only backup records its verified SQLite schema identity', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-folio-'))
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-label-'))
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-stoka-richer-'))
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-backup-reject-'))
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
