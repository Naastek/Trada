import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pseudonymizedAuthUserId } from './delete-auth-user.stoka-sql.mjs'

export function stokaComposeHasPostgres(composeDir) {
  if (!composeDir) return false
  const composeFile = path.join(composeDir, 'docker-compose.yml')
  if (!existsSync(composeFile)) return false
  return /^\s+postgres:\s*$/m.test(readFileSync(composeFile, 'utf8'))
}

export function resolveStokaPostgresTarget({ composeDir, envFile, dbUser, dbName, corePgComposeDir, corePgEnvFile }) {
  if (stokaComposeHasPostgres(composeDir)) {
    return { corePg: false, composeDir, envFile, dbUser, dbName }
  }
  return {
    corePg: true,
    composeDir: corePgComposeDir ?? path.resolve(composeDir, '../richer'),
    envFile: corePgEnvFile ?? (envFile === '.env' ? '.env' : envFile),
    dbUser: dbUser === 'stoka' ? 'richer_app' : dbUser,
    dbName: dbName === 'stoka' ? 'richer' : dbName,
  }
}

function parseKeyValueRows(output) {
  const result = {}
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('\t')) continue
    const [key, value] = line.split('\t')
    if (!key) continue
    result[key] = /^-?\d+$/.test(value) ? Number(value) : value
  }
  return result
}

function externalCommandFailure(label, command, result) {
  const commandName = path.basename(String(command || 'unknown')) || 'unknown'
  const status = Number.isInteger(result?.status) ? String(result.status) : 'unavailable'
  const signal = typeof result?.signal === 'string' && /^[A-Z0-9]+$/.test(result.signal)
    ? result.signal
    : 'none'
  const spawnCode = typeof result?.error?.code === 'string' && /^[A-Z0-9_]+$/.test(result.error.code)
    ? result.error.code
    : 'none'
  return new Error(
    `${label} failed (command=${commandName}, status=${status}, signal=${signal}, ` +
    `spawnCode=${spawnCode}); command arguments and process output were redacted`,
    { cause: result?.error },
  )
}

function runCommand(command, args, options = {}) {
  const spawnCommand = options.spawnCommand ?? spawnSync
  const result = spawnCommand(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 20,
    stdio: options.stdio ?? 'pipe',
  })

  if (result.status !== 0) {
    throw externalCommandFailure(options.label ?? 'External command', command, result)
  }

  return result
}

export function runStokaPsql({
  sql,
  authUserId,
  composeDir,
  envFile,
  dbUser,
  dbName,
  corePgComposeDir,
  corePgEnvFile,
  useSudo,
  spawnCommand,
}) {
  const target = resolveStokaPostgresTarget({ composeDir, envFile, dbUser, dbName, corePgComposeDir, corePgEnvFile })
  const effectiveSql = target.corePg ? `SET search_path = stoka, public;\n${sql}` : sql
  const dockerArgs = [
    'docker',
    'compose',
    '--env-file',
    target.envFile,
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    target.dbUser,
    '-d',
    target.dbName,
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    `auth_user_id=${authUserId}`,
    '-v',
    `pseudonym_auth_user_id=${pseudonymizedAuthUserId(authUserId)}`,
    '-qAt',
    '-F',
    '\t',
    '-c',
    effectiveSql,
  ]
  const command = useSudo ? 'sudo' : dockerArgs.shift()
  const args = useSudo ? dockerArgs : dockerArgs
  const result = runCommand(command, args, {
    cwd: target.composeDir,
    label: 'Stoka psql',
    spawnCommand,
  })
  return parseKeyValueRows(result.stdout)
}


export { externalCommandFailure }
