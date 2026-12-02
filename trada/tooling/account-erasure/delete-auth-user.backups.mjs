import { verifyStokaPostgresPlainDump, verifyStokaPostgresPlainDumpFile, securePrivateDirectory, readPrivateRegularFileStable } from '../scripts/ops/backup-integrity.mjs'
import { writeDeleteAuthPrivateFileNoReplace, backupSqliteDatabase } from './delete-auth-user.expenses-3.mjs'
import path from 'node:path'
import { digestBuffer } from './delete-auth-user.checkpoint.mjs'
import { ACCOUNT_ERASURE_ADAPTERS } from './delete-auth-user.label-calculator.mjs'
import { nowStamp } from './delete-auth-user-core.mjs'
import { spawnSync } from 'node:child_process'
import { externalCommandFailure, resolveStokaPostgresTarget } from './delete-auth-user.stoka-runtime.mjs'

function writeDeleteAuthStokaBackup(contents, filePath, { beforeStorageMutation } = {}) {
  verifyStokaPostgresPlainDump(contents)
  writeDeleteAuthPrivateFileNoReplace(filePath, contents, {
    beforeStorageMutation,
    label: 'Stoka PostgreSQL backup artifact',
    phase: 'before-stoka-backup-publish',
  })
  return verifyStokaPostgresPlainDumpFile(filePath)
}

function writeDeleteAuthBackupIntegrityManifest({
  artifacts,
  beforeStorageMutation,
  directory,
  operation,
}) {
  securePrivateDirectory(directory, {
    create: true,
    label: 'Account deletion backup directory',
  })
  const resolvedDirectory = path.resolve(directory)
  const manifestArtifacts = {}
  for (const [key, artifact] of Object.entries(artifacts)) {
    if (
      !artifact?.path ||
      !artifact.databaseIdentity ||
      !artifact.format ||
      !artifact.schemaIdentity ||
      !artifact.source
    ) {
      throw new Error(`Backup artifact metadata is incomplete for ${key}`)
    }
    const resolvedArtifactPath = path.resolve(artifact.path)
    if (path.dirname(resolvedArtifactPath) !== resolvedDirectory) {
      throw new Error(`Backup artifact must be contained directly in its backup directory for ${key}`)
    }
    const contents = readPrivateRegularFileStable(artifact.path, {
      label: `${key} backup artifact`,
    })
    if (contents.length !== artifact.sizeBytes || digestBuffer(contents) !== artifact.sha256) {
      throw new Error(`Backup artifact size or SHA-256 mismatch for ${key}`)
    }
    const { path: _artifactPath, ...metadata } = artifact
    manifestArtifacts[key] = {
      ...metadata,
      filename: path.basename(artifact.path),
    }
  }
  const manifest = {
    schemaVersion: 2,
    operation,
    artifacts: manifestArtifacts,
  }
  const manifestPath = path.join(resolvedDirectory, 'backup-manifest.json')
  writeDeleteAuthPrivateFileNoReplace(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      beforeStorageMutation,
      label: 'Account deletion backup manifest',
      phase: 'before-manifest-publish',
    },
  )
  return { manifest, manifestPath }
}

export function backupBeforeApply(
  options,
  { beforeBackupControlMutation } = {},
) {
  securePrivateDirectory(options.backupDir, {
    create: true,
    label: 'Account deletion backup directory',
  })
  const stamp = nowStamp()
  const paths = {
    platform: path.join(options.backupDir, `passauth-${stamp}.sqlite`),
    formdesk: path.join(options.backupDir, `formdesk-${stamp}.sqlite`),
    seal: path.join(options.backupDir, `seal-${stamp}.sqlite`),
    expenses: path.join(options.backupDir, `expenses-${stamp}.sqlite`),
    expensesFiles: path.join(options.backupDir, `expenses-batch-files-${stamp}.sqlite`),
    calculator: path.join(options.backupDir, `calculator-${stamp}.sqlite`),
    label: path.join(options.backupDir, `label-${stamp}.sqlite`),
    stoka: options.stokaMode === 'docker' ? path.join(options.backupDir, `stoka-${stamp}.sql`) : null,
  }

  const artifacts = {
    platform: {
      ...backupSqliteDatabase(options.platformSqlite, paths.platform, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      databaseIdentity: 'passauth',
      format: 'sqlite3',
      schemaIdentity: 'shared_accounts',
      source: 'passauth-sqlite',
    },
    formdesk: {
      ...backupSqliteDatabase(options.formdeskSqlite, paths.formdesk, {
        databaseIdentity: 'formdesk',
        requiredTable: 'users',
      }),
      databaseIdentity: 'formdesk',
      format: 'sqlite3',
      schemaIdentity: 'users',
      source: 'formdesk-sqlite',
    },
    seal: {
      ...backupSqliteDatabase(options.sealSqlite, paths.seal, {
        databaseIdentity: 'seal',
        requiredTable: 'seal_profiles',
      }),
      databaseIdentity: 'seal',
      format: 'sqlite3',
      schemaIdentity: 'seal_profiles',
      source: 'seal-sqlite',
    },
    expenses: null,
    expensesFiles: null,
    calculator: null,
    label: null,
    stoka: null,
  }
  for (const adapter of ACCOUNT_ERASURE_ADAPTERS) {
    Object.assign(artifacts, adapter.backup({
      options,
      paths,
    }))
  }
  if (paths.stoka) {
    const target = resolveStokaPostgresTarget({
      composeDir: options.stokaComposeDir,
      envFile: options.stokaEnvFile,
      dbUser: options.stokaDbUser,
      dbName: options.stokaDbName,
      corePgComposeDir: options.corePgComposeDir,
      corePgEnvFile: options.corePgEnvFile,
    })
    const dockerArgs = [
      'docker',
      'compose',
      '--env-file',
      target.envFile,
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      ...(target.corePg ? ['-n', 'stoka'] : []),
      '-U',
      target.dbUser,
      '-d',
      target.dbName,
    ]
    const command = options.stokaSudo ? 'sudo' : dockerArgs.shift()
    const args = options.stokaSudo ? dockerArgs : dockerArgs
    const spawnCommand = options.spawnCommand ?? spawnSync
    const result = spawnCommand(command, args, {
      cwd: target.composeDir,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 200,
    })
    if (result.status !== 0) {
      throw externalCommandFailure('Stoka pg_dump', command, result)
    }
    artifacts.stoka = writeDeleteAuthStokaBackup(result.stdout, paths.stoka, {
      beforeStorageMutation: beforeBackupControlMutation,
    })
  }

  const manifest = writeDeleteAuthBackupIntegrityManifest({
    artifacts: Object.fromEntries(Object.entries(artifacts).filter(([, artifact]) => artifact !== null)),
    beforeStorageMutation: beforeBackupControlMutation,
    directory: options.backupDir,
    operation: 'delete-auth-user',
  })
  return { artifacts, manifestPath: manifest.manifestPath }
}

