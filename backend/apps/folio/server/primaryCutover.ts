import { backup, DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, statSync, chmodSync, chownSync, openSync, closeSync, fsyncSync, linkSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRepository } from './repository.js'
import { verifyPrimaryStartup, type ReadModelStartupInput } from './readModelPermit.js'
import { loadFeishuConfig, createFeishuClient, FOLIO_KINDS } from './feishuClient.js'
import { preparePrimaryBackupSchema } from './primaryBackupSetup.js'

type Scope = Array<{ id: string; kind: string; code: string | null }>
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function flushDirectory(path: string) { const fd = openSync(dirname(path), 'r'); try { fsyncSync(fd) } finally { closeSync(fd) } }
function persist(path: string, value: unknown) {
  const temporary = `${path}.next`
  const fd = openSync(temporary, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temporary, path); flushDirectory(path)
}
function restoreSidecarOwner(path: string) {
  const owner = statSync(path)
  for (const suffix of ['-wal', '-shm']) if (existsSync(path + suffix)) { chownSync(path + suffix, owner.uid, owner.gid); chmodSync(path + suffix, 0o600) }
}

function open(path: string) { return new DatabaseSync(path, { readOnly: true }) }
function snapshot(path: string, names?: string[]) {
  const db = open(path)
  try {
    const tables = names ?? (db.prepare("select name from sqlite_master where type='table' and name like 'folio_%' and name not like 'folio_primary_%' order by name").all() as Array<{ name: string }>).map(row => row.name)
    const rows = tables.map(table => {
      if (!/^folio_[a-z_]+$/.test(table)) throw new Error('Invalid Folio table')
      return [table, db.prepare(`select * from ${table}`).all().map(row => JSON.stringify(row)).sort()]
    })
    const records = db.prepare('select id,kind,code from folio_records order by id').all() as Scope
    return { tables, digest: digest(rows), records }
  } finally { db.close() }
}
function validateScope(actual: Scope, expected: Scope) {
  const normalize = (rows: Scope) => rows.map(row => [row.id, row.kind, row.code]).sort((a,b) => String(a[0]).localeCompare(String(b[0])))
  if (!Array.isArray(expected) || digest(normalize(actual)) !== digest(normalize(expected))) throw new Error('Approved Folio identities or codes changed; retain maintenance and review the new list')
}
function primary(path: string) {
  if (!existsSync(path)) return false
  const db = open(path)
  try { return Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='folio_primary_settings'").get()) } finally { db.close(); restoreSidecarOwner(path) }
}
/** Called only after the independent primary fence is installed and the old service stopped. */
export async function promotePrimaryDatabase(input: ReadModelStartupInput, retained: string, scope: Scope) {
  const permit = verifyPrimaryStartup(input, true)
  mkdirSync(retained, { recursive: true, mode: 0o700 })
  const manifestPath = join(retained, 'promotion.json')
  let stage = `${input.sqlitePath}.primary-${input.commit}`
  let manifest: { commit: string; database: string; tables: string[]; digest: string; complete: boolean }
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (manifest.database !== input.sqlitePath) throw new Error('Primary promotion database mismatch')
    if (manifest.commit !== input.commit) {
      const journal = JSON.parse(readFileSync(input.journalPath, 'utf8'))
      if (resolve(journal.primaryRetained ?? '') !== resolve(retained) || !journal.previousBindings?.some((binding: { commit: string; phase?: string }) => binding.commit === manifest.commit && binding.phase === 'recovery-required')) throw new Error('Primary promotion identity mismatch')
      stage = `${input.sqlitePath}.primary-${manifest.commit}`
    }
  } else {
    if (primary(input.sqlitePath) || existsSync(stage)) throw new Error('Unaccounted primary database or staging file')
    const stopped = new DatabaseSync(input.sqlitePath)
    try {
      const checkpoint = stopped.prepare('pragma wal_checkpoint(truncate)').get()
      if (checkpoint?.busy !== 0) throw new Error('Stopped Folio database is still busy')
    } finally { stopped.close() }
    const before = snapshot(input.sqlitePath)
    validateScope(before.records, scope)
    const source = open(input.sqlitePath)
    try { await backup(source, stage) } finally { source.close() }
    const copied = snapshot(stage, before.tables)
    if (copied.digest !== before.digest) throw new Error('Primary database copy differs from the stopped source')
    const check = open(stage)
    try {
      if (check.prepare('pragma integrity_check').get()?.integrity_check !== 'ok' || check.prepare('pragma foreign_key_check').all().length) throw new Error('Primary copy failed integrity checks')
    } finally { check.close() }
    const owner = statSync(input.sqlitePath)
    chmodSync(stage, 0o600); chownSync(stage, owner.uid, owner.gid)
    manifest = { commit: input.commit, database: input.sqlitePath, tables: before.tables, digest: before.digest, complete: false }
    persist(manifestPath, manifest)
  }
  if (manifest.complete) {
    if (!primary(input.sqlitePath)) throw new Error('Completed primary database is missing')
    const records = snapshot(input.sqlitePath, manifest.tables).records.length
    restoreSidecarOwner(input.sqlitePath)
    return { retained, records, recovered: true }
  }
  if (!primary(input.sqlitePath)) {
    // Preserve the stopped physical database, then replace the live pathname atomically.
    // A failed replacement leaves the original readable for the formal recovery preflight.
    const archived = join(retained, 'read-model.sqlite')
    if (!existsSync(archived)) { linkSync(input.sqlitePath, archived); flushDirectory(archived) }
    for (const suffix of ['-wal', '-shm']) {
      const original = `${input.sqlitePath}${suffix}`
      const sidecar = `${archived}${suffix}`
      if (existsSync(original) && !existsSync(sidecar)) { renameSync(original, sidecar); flushDirectory(original); flushDirectory(sidecar) }
    }
    if (!existsSync(stage)) throw new Error('Primary staging copy is missing; original is retained')
    renameSync(stage, input.sqlitePath); flushDirectory(input.sqlitePath)
  }
  const repository = createRepository(input.sqlitePath, { primary: true, primaryPermit: permit })
  repository.close()
  const after = snapshot(input.sqlitePath, manifest.tables)
  validateScope(after.records, scope)
  if (after.digest !== manifest.digest) throw new Error('Primary initialization changed existing Folio payload or history')
  manifest.commit = input.commit; manifest.complete = true
  persist(manifestPath, manifest)
  restoreSidecarOwner(input.sqlitePath)
  return { retained, records: after.records.length, recovered: false }
}

export async function prepareBackupConfiguration(configPath: string, retained: string) {
  const config = loadFeishuConfig(process.env)
  if (!config) throw new Error('Folio backup configuration required')
  mkdirSync(retained, { recursive: true, mode: 0o700 })
  const original = readFileSync(configPath, 'utf8')
  const schemaBackup = join(retained, 'feishu-before.json')
  if (!existsSync(schemaBackup)) {
    const client = createFeishuClient(config)
    const tables = []
    for (const kind of FOLIO_KINDS) tables.push({ kind, fields: await client.listFields(kind), records: await client.listRecords(kind) })
    writeFileSync(schemaBackup, JSON.stringify(tables), { flag: 'wx', mode: 0o600 })
  }
  const prepared = await preparePrimaryBackupSchema(config)
  const beforeConfig = join(retained, 'feishu-config-before.json')
  if (!existsSync(beforeConfig)) writeFileSync(beforeConfig, original, { flag: 'wx', mode: 0o600 })
  const temporary = `${configPath}.primary-next`
  const owner = statSync(configPath)
  const raw = JSON.parse(original)
  writeFileSync(temporary, JSON.stringify({ ...raw, ...prepared.configuration, tables: { ...raw.tables, ...prepared.configuration.tables } }, null, 2), { mode: 0o600 })
  chownSync(temporary, owner.uid, owner.gid); renameSync(temporary, configPath)
  return { createdFields: prepared.createdFields, createdContactTable: prepared.createdContactTable }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, retained, ...extra] = process.argv.slice(2)
    if (!retained || extra.length || !['database', 'backup-configuration', 'database-ready'].includes(mode)) throw new Error('Invalid primary cutover operation')
    if (mode === 'database-ready') { if (!primary(retained)) throw new Error('Primary database is not initialized'); console.log(JSON.stringify({ initialized: true })) }
    else if (mode === 'backup-configuration') console.log(JSON.stringify(await prepareBackupConfiguration(process.env.FOLIO_FEISHU_CONFIG_PATH ?? '', retained)))
    else {
      const journalPath = process.env.FOLIO_READ_MODEL_JOURNAL ?? ''
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
      const scope = JSON.parse(readFileSync(process.env.FOLIO_PRIMARY_APPROVED_SCOPE ?? '', 'utf8')) as Scope
      console.log(JSON.stringify(await promotePrimaryDatabase({ journalPath, releasePath: process.cwd(), commit: journal.commit, sqlitePath: journal.sqlitePath, sourceIdentity: journal.sourceIdentity }, retained, scope)))
    }
  } catch { console.error('Folio primary preparation failed; retain maintenance, original database and cutover evidence'); process.exitCode = 1 }
}
