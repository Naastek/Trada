import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { securePrivateDirectory, writePrivateFileAtomic } from '../scripts/ops/backup-integrity.mjs'

const APPS = ['folio', 'expenses', 'calculator', 'label', 'buttercheck']
const COLUMNS = { overrides: ['auth_user_id', 'denied_keys_json', 'version', 'updated_at'], audit: ['id', 'actor_auth_user_id', 'target_auth_user_id', 'action', 'version', 'created_at'] }
const digest = value => createHash('sha256').update(value).digest('hex')
export function validateCapabilityTables(db, app) {
  if (!APPS.includes(app)) throw new Error('Unknown capability App')
  const tables = db.prepare("select name from sqlite_master where type='table'").all().map(row => row.name)
  const present = Object.keys(COLUMNS).filter(suffix => tables.includes(`${app}_capability_${suffix}`))
  if (!present.length) return false // Pre-upgrade database.
  if (present.length !== 2) throw new Error(`${app} capability schema is incomplete`)
  for (const [suffix, columns] of Object.entries(COLUMNS)) {
    const actual = db.prepare(`pragma table_info(${app}_capability_${suffix})`).all().map(row => row.name)
    if (JSON.stringify(actual) !== JSON.stringify(columns)) throw new Error(`${app} capability schema is unknown`)
  }
  return true
}
function open(filename) {
  const stat = lstatSync(filename, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new Error('Capability database must be a single-link regular file')
  return { db: new DatabaseSync(filename), identity: `${stat.dev}:${stat.ino}` }
}
export function eraseAccountCapabilities(options, apply = false) {
  const target = options.authUserId
  if (typeof target !== 'string' || !target.trim()) throw new Error('Account id required')
  const result = {}
  for (const app of APPS) {
    if (app === 'folio' && options.folioCorePg) {
      const { composeDir, envFile = '.env', dbUser = 'richer_app', dbName = 'richer', useSudo = true } = options.folioCorePg
      const runPg = (sql) => {
        const dockerArgs = [
          'docker', 'compose', '--env-file', envFile, 'exec', '-T', 'postgres',
          'psql', '-U', dbUser, '-d', dbName, '-v', 'ON_ERROR_STOP=1',
          '-v', `auth_user_id=${target}`, '-qAt', '-c', sql,
        ]
        const cmd = useSudo ? 'sudo' : dockerArgs.shift()
        return execFileSync(cmd, dockerArgs, { cwd: composeDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      }
      const overrides = Number(runPg("select count(*) from folio.capability_overrides where auth_user_id = :'auth_user_id'"))
      result[app] = { storage: 'core-pg', overrides, auditAnonymized: 0 }
      if (!apply || overrides === 0) continue
      const platform = new DatabaseSync(options.platformSqlite, { readOnly: true })
      try {
        if (platform.prepare('select status from shared_accounts where id=?').get(target)?.status !== 'disabled') throw new Error('Capability erasure requires the target account to be disabled first')
      } finally { platform.close() }
      runPg("delete from folio.capability_overrides where auth_user_id = :'auth_user_id'")
      const remaining = Number(runPg("select count(*) from folio.capability_overrides where auth_user_id = :'auth_user_id'"))
      if (remaining !== 0) throw new Error('Folio Core PG capability erasure postcondition failed')
      continue
    }
    const source = options[`${app}Sqlite`]
    if (!source) { result[app] = { skipped: true }; continue }
    if (!existsSync(source)) {
      if (options[`${app}Required`]) throw new Error(`${app} capability database is missing`)
      result[app] = { skipped: true }; continue
    }
    const { db, identity } = open(source)
    try {
      if (!validateCapabilityTables(db, app)) { result[app] = { legacy: true }; continue }
      const table = `${app}_capability_overrides`
      const auditTable = `${app}_capability_audit`
      const rows = (database) => ({ override: database.prepare(`select * from ${table} where auth_user_id=?`).get(target) ?? null, audit: database.prepare(`select * from ${auditTable} where actor_auth_user_id=? or target_auth_user_id=? order by id`).all(target, target) })
      const row = rows(db)
      result[app] = { overrides: row.override ? 1 : 0, auditAnonymized: row.audit.length }
      if (!apply || (!row.override && row.audit.length === 0)) continue
      const platform = new DatabaseSync(options.platformSqlite, { readOnly: true })
      try {
        if (platform.prepare('select status from shared_accounts where id=?').get(target)?.status !== 'disabled') throw new Error('Capability erasure requires the target account to be disabled first')
      } finally { platform.close() }
      const directory = path.join(options.backupDir, 'capability-permissions')
      securePrivateDirectory(directory, { create: true, label: 'Capability erasure backups' })
      const destination = path.join(directory, `${app}.sqlite`)
      const receiptPath = path.join(directory, `${app}.json`)
      if (!existsSync(destination)) {
        execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/ops/create-deploy-backups.mjs', import.meta.url)), 'sqlite', '--source', source, '--destination', destination, '--database-identity', app, '--required-table', table], { stdio: 'pipe' })
      }
      const backup = open(destination)
      let backupRow
      try { validateCapabilityTables(backup.db, app); backupRow = rows(backup.db) } finally { backup.db.close() }
      const receipt = { app, target, source: path.resolve(source), identity, sha256: digest(readFileSync(destination)), rowDigest: digest(JSON.stringify(backupRow)) }
      if (existsSync(receiptPath)) {
        if (JSON.stringify(JSON.parse(readFileSync(receiptPath, 'utf8'))) !== JSON.stringify(receipt)) throw new Error(`${app} capability backup binding changed`)
      } else writePrivateFileAtomic(receiptPath, JSON.stringify(receipt))
      db.exec('begin immediate')
      try {
        const now = lstatSync(source, { bigint: true })
        if (`${now.dev}:${now.ino}` !== identity || now.nlink !== 1n || now.isSymbolicLink()) throw new Error('Capability database identity changed')
        const current = rows(db)
        if (JSON.stringify(current) !== JSON.stringify(backupRow)) throw new Error(`${app} capability grants changed after backup`)
        db.prepare(`delete from ${table} where auth_user_id=?`).run(target)
        const pseudonym = `auth-user-deleted-${digest(target).slice(0, 16)}`
        db.prepare(`update ${auditTable} set actor_auth_user_id=case when actor_auth_user_id=? then ? else actor_auth_user_id end, target_auth_user_id=case when target_auth_user_id=? then ? else target_auth_user_id end where actor_auth_user_id=? or target_auth_user_id=?`).run(target, pseudonym, target, pseudonym, target, target)
        if (rows(db).override || rows(db).audit.length) throw new Error('Capability erasure postcondition failed')
        db.exec('commit')
      } catch (error) { if (db.isTransaction) db.exec('rollback'); throw error }
    } finally { db.close() }
  }
  return result
}
