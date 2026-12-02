import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import {
  backupFeishuIdentityOnline,
  backupSqliteOnline,
  createRicherBackup,
  inspectFeishuIdentityStorage,
} from './trada-daily-backup-helper.mjs'

const HELPER_PATH = fileURLToPath(new URL('./trada-daily-backup-helper.mjs', import.meta.url))
const VERIFIER_PATH = fileURLToPath(new URL('./verify-backup-manifest.mjs', import.meta.url))

function createFeishuIdentityDb(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      CREATE TABLE integration_identity_schema (version INTEGER PRIMARY KEY CHECK (version = 1));
      INSERT INTO integration_identity_schema (version) VALUES (1);
      CREATE TABLE feishu_person_identities (
        tenant_key TEXT NOT NULL,
        auth_user_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
        version INTEGER NOT NULL,
        PRIMARY KEY (tenant_key, auth_user_id),
        UNIQUE (tenant_key, user_id)
      );
      CREATE TABLE feishu_identity_connections (
        module TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        tenant_key TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        PRIMARY KEY (module, connection_id)
      );
      CREATE TABLE feishu_identity_evidence (
        tenant_key TEXT NOT NULL,
        auth_user_id TEXT NOT NULL,
        source_module TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        id_type TEXT NOT NULL CHECK (id_type = 'user_id'),
        verified_at TEXT NOT NULL,
        PRIMARY KEY (tenant_key, auth_user_id, source_module, connection_id)
      );
      CREATE TABLE feishu_identity_audit (
        id TEXT PRIMARY KEY,
        auth_user_id TEXT NOT NULL,
        tenant_key TEXT NOT NULL,
        action TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE feishu_identity_conflicts (
        id TEXT PRIMARY KEY,
        auth_user_id TEXT NOT NULL,
        tenant_key TEXT NOT NULL,
        source_module TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE feishu_identity_binding_intents (
        tenant_key TEXT NOT NULL,
        auth_user_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_key, auth_user_id)
      );
    `)
  } finally {
    db.close()
  }
  chmodSync(dbPath, 0o600)
}

test('backupSqliteOnline creates clean backup without WAL sidecar files', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trada-helper-sqlite-'))
  try {
    const src = path.join(dir, 'passauth.sqlite')
    const outDir = path.join(dir, 'out')
    const dst = path.join(outDir, 'passauth.sqlite')
    const db = new DatabaseSync(src)
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE shared_accounts (id TEXT PRIMARY KEY); INSERT INTO shared_accounts VALUES (\'u1\');')
    db.close()

    const result = await backupSqliteOnline({
      source: src,
      destination: dst,
      databaseIdentity: 'passauth',
      requiredTable: 'shared_accounts',
    })
    assert.equal(result.databaseIdentity, 'passauth')
    assert.equal(result.quickCheck, 'ok')
    assert.deepEqual(readdirSync(outDir), ['passauth.sqlite'])

    await assert.rejects(
      () => backupSqliteOnline({
        source: src,
        destination: path.join(outDir, 'missing.sqlite'),
        databaseIdentity: 'passauth',
        requiredTable: 'nonexistent_table',
      }),
      /missing required table/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Feishu identity state inspection, online backup, and lifecycle lock holder work standalone', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'trada-helper-feishu-')))
  chmodSync(dir, 0o700)
  try {
    const passauthPath = path.join(dir, 'passauth.sqlite')
    writeFileSync(passauthPath, '', { mode: 0o600 })
    const uid = process.getuid()

    assert.equal(
      inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath: passauthPath, expectedUid: uid }).state,
      'disabled-uninitialized',
    )

    const identityPath = path.join(dir, 'feishu-identity.sqlite')
    const markerPath = path.join(dir, '.feishu-identity-initialized.json')
    createFeishuIdentityDb(identityPath)
    const markerJson = `${JSON.stringify({
      schemaVersion: 1,
      operation: 'first-initialization',
      createdAt: '2026-12-02T00:00:00.000Z',
    })}\n`
    writeFileSync(markerPath, markerJson, { mode: 0o600 })

    assert.equal(
      inspectFeishuIdentityStorage({ enabled: true, passauthSqlitePath: passauthPath, expectedUid: uid }).state,
      'enabled-existing',
    )

    const outDir = path.join(dir, 'stage')
    mkdirSync(outDir, { mode: 0o700 })
    const backup = await backupFeishuIdentityOnline({
      source: identityPath,
      destination: path.join(outDir, 'feishu-identity.sqlite'),
    })
    assert.equal(backup.databaseIdentity, 'feishu-identity')
    assert.equal(backup.initializationMarker.filename, '.feishu-identity-initialized.json')
    assert.deepEqual(readdirSync(outDir).sort(), ['.feishu-identity-initialized.json', 'feishu-identity.sqlite'])

    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [HELPER_PATH, 'feishu-identity-hold', '--passauth-sqlite', passauthPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stderr.on('data', chunk => { err += chunk.toString() })
      child.stdout.on('data', (chunk) => {
        out += chunk.toString()
        if (out === 'ready\n') {
          assert.equal(existsSync(path.join(dir, '.feishu-identity-lifecycle.lock')), true)
          child.stdin.write('release\n')
        }
      })
      child.on('exit', (code) => {
        if (code !== 0) return reject(new Error(`holder exited ${code}: ${err}`))
        assert.equal(out, 'ready\nreleased\n')
        assert.equal(existsSync(path.join(dir, '.feishu-identity-lifecycle.lock')), false)
        resolve()
      })
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createRicherBackup produces manifest verified by verify-backup-manifest.mjs without docker-compose.yml', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trada-helper-richer-'))
  chmodSync(dir, 0o700)
  try {
    const storageDir = path.join(dir, 'storage')
    const backupRoot = path.join(dir, 'backups')
    const envFile = path.join(dir, 'richer.env')
    mkdirSync(path.join(storageDir, '2026'), { recursive: true, mode: 0o700 })
    mkdirSync(backupRoot, { recursive: true, mode: 0o700 })
    writeFileSync(path.join(storageDir, '2026', 'contract.pdf'), 'pdf-bytes', { mode: 0o600 })
    writeFileSync(
      envFile,
      [
        'RICHER_DATABASE_NAME=richer',
        'RICHER_DATABASE_USER=richer_app',
        `RICHER_STORAGE_DIR=${storageDir}`,
        `RICHER_BACKUP_DIR=${backupRoot}`,
      ].join('\n') + '\n',
      { mode: 0o600 },
    )

    const destination = path.join(backupRoot, 'trada-richer-daily-20261202')
    const manifest = createRicherBackup({
      envFile,
      destination,
      pgDumpRunner: ({ dumpPath }) => {
        writeFileSync(dumpPath, 'PGDMP-stub-archive-content', { mode: 0o600 })
      },
      pgVerifyRunner: () => {},
    })

    assert.equal(manifest.schemaVersion, 1)
    assert.equal(manifest.application, 'richer')
    assert.equal(manifest.attachments.entryCount, 1)

    const verifyOutput = execFileSync(process.execPath, [VERIFIER_PATH, 'richer', destination], { encoding: 'utf8' })
    assert.match(verifyOutput, /^verified\|richer\|trada-richer-daily-20261202/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
