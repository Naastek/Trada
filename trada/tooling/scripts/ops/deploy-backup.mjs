#!/usr/bin/env node
/**
 * Single-pass consistent database snapshot backup for Trada deployments.
 * - frontend mode: 0 backups
 * - app mode: only affected app SQLite(s) and/or a single Core PG dump
 * - full mode: all 8 SQLite databases via node:sqlite online backup() + 1 Core PG pg_dump -Fc
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as sqlite from 'node:sqlite'

export const CORE_PG_APPS = new Set(['richer', 'folio', 'stoka', 'pacta'])

export function defaultSqlitePaths(env = process.env) {
  return {
    passauth: env.PLATFORM_SQLITE_PATH || '/var/lib/passauth/passauth.sqlite',
    'feishu-identity': env.FEISHU_IDENTITY_SQLITE_PATH || '/var/lib/passauth/feishu-identity.sqlite',
    formdesk: env.TRADA_FORMDESK_SQLITE_PATH || env.FORMDESK_SQLITE_PATH || '/var/lib/formdesk/formdesk.sqlite',
    seal: env.TRADA_SEAL_SQLITE_PATH || '/var/lib/seal/seal.sqlite',
    expenses: env.TRADA_EXPENSES_SQLITE_PATH || '/var/lib/expenses/expenses.sqlite',
    calculator: env.TRADA_CALCULATOR_SQLITE_PATH || '/var/lib/calculator/calculator.sqlite',
    buttercheck: env.TRADA_BUTTERCHECK_SQLITE_PATH || '/var/lib/buttercheck/buttercheck-permissions.sqlite',
    label: env.TRADA_LABEL_SQLITE_PATH || '/var/lib/label/label.sqlite',
  }
}

function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return { sha256: hash.digest('hex'), sizeBytes: statSync(filePath).size }
}

export async function backupSqliteDatabase(sourcePath, targetPath, { requiredTable = '' } = {}) {
  if (!existsSync(sourcePath)) {
    throw new Error(`SQLite source database not found: ${sourcePath}`)
  }
  const sourceDb = new sqlite.DatabaseSync(sourcePath, { readOnly: true })
  try {
    await sqlite.backup(sourceDb, targetPath)
  } finally {
    sourceDb.close()
  }
  chmodSync(targetPath, 0o600)
  const checkDb = new sqlite.DatabaseSync(`${pathToFileURL(path.resolve(targetPath)).href}?immutable=1`, { readOnly: true })
  try {
    const rows = checkDb.prepare('PRAGMA quick_check').all()
    if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') {
      throw new Error(`SQLite PRAGMA quick_check failed for ${targetPath}`)
    }
    if (requiredTable) {
      const table = checkDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(requiredTable)
      if (!table) {
        throw new Error(`SQLite backup is missing required table ${requiredTable}: ${targetPath}`)
      }
    }
  } finally {
    checkDb.close()
  }
  return sha256File(targetPath)
}

export function verifyPgDumpArchive(targetPath, { container = 'richer-postgres-1', runner = null } = {}) {
  const fd = openSync(targetPath, 'r')
  try {
    const verify = runner
      ? runner(fd)
      : spawnSync('docker', ['exec', '-i', container, 'pg_restore', '--list'], {
          stdio: [fd, 'pipe', 'pipe'],
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        })
    if (verify.error || verify.status !== 0) {
      throw new Error(`Core PG pg_restore --list verification failed: ${String(verify.stderr || verify.error?.message || '').trim()}`)
    }
    return verify.stdout
  } finally {
    closeSync(fd)
  }
}

export function defaultPgBackupRunner(targetPath, { container = 'richer-postgres-1' } = {}) {
  const dump = spawnSync(
    'docker',
    [
      'exec',
      container,
      'sh',
      '-c',
      'pg_dump --format=c --compress=1 --no-owner --no-privileges --serializable-deferrable -U "${POSTGRES_USER:-richer_app}" -d "${POSTGRES_DB:-richer}"',
    ],
    { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 },
  )
  if (dump.error) throw new Error(`Core PG pg_dump failed: ${dump.error.message}`)
  if (dump.status !== 0) {
    throw new Error(`Core PG pg_dump failed (${dump.status}): ${String(dump.stderr || '').trim()}`)
  }
  if (!dump.stdout || dump.stdout.length < 32) {
    throw new Error('Core PG pg_dump produced an empty archive')
  }
  writeFileSync(targetPath, dump.stdout, { mode: 0o600 })
  chmodSync(targetPath, 0o600)
  verifyPgDumpArchive(targetPath, { container })
  return sha256File(targetPath)
}

export async function createDeployBackup({
  mode,
  releaseId,
  apps = [],
  backupRoot,
  sqlitePaths = defaultSqlitePaths(),
  pgContainer = process.env.TRADA_CORE_PG_CONTAINER || 'richer-postgres-1',
  pgBackupRunner = defaultPgBackupRunner,
}) {
  if (mode === 'frontend') {
    return { skipped: true, reason: 'frontend-only', artifacts: {} }
  }
  if (mode !== 'full' && mode !== 'app') {
    throw new Error(`Unsupported backup mode: ${mode}`)
  }
  if (!releaseId || !/^[A-Za-z0-9._-]+$/.test(releaseId)) {
    throw new Error(`Invalid releaseId for backup: ${releaseId}`)
  }
  if (!backupRoot) {
    throw new Error('backupRoot is required')
  }

  mkdirSync(backupRoot, { recursive: true, mode: 0o700 })
  const finalDir = path.join(backupRoot, releaseId)
  if (existsSync(finalDir)) {
    throw new Error(`Refusing to overwrite existing backup directory: ${finalDir}`)
  }

  const stageDir = path.join(backupRoot, `.stage-${releaseId}-${process.pid}`)
  mkdirSync(stageDir, { recursive: true, mode: 0o700 })

  const selectedSqlite = new Set()
  let needsCorePg = false

  if (mode === 'full') {
    for (const key of Object.keys(sqlitePaths)) {
      if (key === 'feishu-identity' && !existsSync(sqlitePaths[key])) continue
      selectedSqlite.add(key)
    }
    needsCorePg = true
  } else {
    for (const app of apps) {
      if (app in sqlitePaths) {
        selectedSqlite.add(app)
        if (app === 'passauth' && sqlitePaths['feishu-identity'] && existsSync(sqlitePaths['feishu-identity'])) {
          selectedSqlite.add('feishu-identity')
        }
      }
      if (CORE_PG_APPS.has(app)) {
        needsCorePg = true
      }
    }
  }

  const artifacts = {}
  try {
    for (const key of [...selectedSqlite].sort()) {
      const filename = `${key}.sqlite`
      const targetPath = path.join(stageDir, filename)
      const { sha256, sizeBytes } = await backupSqliteDatabase(sqlitePaths[key], targetPath)
      artifacts[key] = {
        databaseIdentity: key,
        filename,
        format: 'sqlite3',
        quickCheck: 'ok',
        sizeBytes,
        sha256,
      }
    }

    if (needsCorePg) {
      const filename = 'core-pg.dump'
      const targetPath = path.join(stageDir, filename)
      const { sha256, sizeBytes } = await pgBackupRunner(targetPath, { container: pgContainer })
      artifacts['core-pg'] = {
        databaseIdentity: 'core-pg',
        filename,
        format: 'postgresql-custom',
        sizeBytes,
        sha256,
      }
    }

    const manifest = {
      schemaVersion: 3,
      operation: mode === 'full' ? `production-deploy:${releaseId}` : `app-deploy:${releaseId}`,
      createdAt: new Date().toISOString(),
      artifacts,
    }
    const manifestPath = path.join(stageDir, 'backup-manifest.json')
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
    chmodSync(manifestPath, 0o600)
    renameSync(stageDir, finalDir)
    return { skipped: false, backupDir: finalDir, manifest }
  } catch (error) {
    rmSync(stageDir, { recursive: true, force: true })
    throw error
  }
}

function parseCliArgs(argv) {
  const opts = { mode: '', releaseId: '', backupRoot: '', apps: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i]
    else if (arg === '--release-id' && argv[i + 1]) opts.releaseId = argv[++i]
    else if (arg === '--backup-root' && argv[i + 1]) opts.backupRoot = argv[++i]
    else if (arg === '--apps' && argv[i + 1]) opts.apps = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return opts
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const run = argv[0] === 'sqlite'
    ? (() => {
        const opts = {}
        for (let i = 1; i < argv.length; i += 2) {
          if (!argv[i]?.startsWith('--') || argv[i + 1] === undefined) {
            throw new Error(`Unknown sqlite argument: ${argv[i]}`)
          }
          opts[argv[i].slice(2)] = argv[i + 1]
        }
        return backupSqliteDatabase(opts.source, opts.destination, {
          requiredTable: opts['required-table'] || '',
        })
      })()
    : createDeployBackup(parseCliArgs(argv))
  run
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`)
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
