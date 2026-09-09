#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, existsSync, fsyncSync, lstatSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  verifyForwardCompatibleSchema,
  verifyForwardCompatibleSqliteSchema,
} from './verify-forward-compatible-schema.mjs'
import { verifyStokaPostgresPlainDumpFile } from './backup-integrity.mjs'

const RETIREMENT_MIGRATIONS = Object.freeze([
  Object.freeze({
    filename: '0051_hard_iron_lad.sql',
    sha256: '61f416dd3935fc97b85d63b852af6a93b4e1c9b0a73533e407531056dd5a61c2',
  }),
  Object.freeze({
    filename: '0052_slimy_sway.sql',
    sha256: '8ab2942d25146e24fc96d5c34c9732d61e0a9214ce322368ea9c701678f3179d',
  }),
])
const PREVIOUS_MIGRATION = '0050_modern_raider.sql'
const PHASES = new Set([
  'maintenance-active', 'stoka-stopped', 'backup-verified', 'migration-started',
  'candidate-healthy', 'traffic-may-open', 'committed', 'database-restored',
  'rolled-back', 'recovery-required',
])

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex')

function migrations(root) {
  const directory = path.join(root, 'backend/apps/stoka/drizzle')
  if (!existsSync(directory)) throw new Error(`Stoka migration directory is missing: ${directory}`)
  return readdirSync(directory)
    .filter((filename) => /^\d+_.+\.sql$/.test(filename))
    .sort()
    .map((filename) => ({ filename, contents: readFileSync(path.join(directory, filename)) }))
}

function readMigrationJournal(root) {
  const filename = path.join(root, 'backend/apps/stoka/drizzle/meta/_journal.json')
  const parsed = JSON.parse(readFileSync(filename, 'utf8'))
  if (!Array.isArray(parsed.entries)) throw new Error('Invalid Stoka migration journal: ' + filename)
  return parsed
}

function assertJournalMatchesMigrations(journal, migrationList, label) {
  if (journal.entries.length !== migrationList.length) {
    throw new Error(label + ' journal and SQL migration counts differ')
  }
  journal.entries.forEach((entry, index) => {
    const expectedTag = migrationList[index].filename.slice(0, -4)
    if (entry.idx !== index || entry.tag !== expectedTag) {
      throw new Error(label + ' journal does not map idx/tag to SQL at entry ' + index)
    }
  })
}

function isExactRetirementTransition(previousRoot, releaseRoot) {
  const previous = migrations(previousRoot)
  const release = migrations(releaseRoot)
  if (previous.at(-1)?.filename !== PREVIOUS_MIGRATION) return false
  if (release.length !== previous.length + RETIREMENT_MIGRATIONS.length) return false
  for (let index = 0; index < previous.length; index += 1) {
    if (release[index]?.filename !== previous[index].filename) return false
    if (!release[index].contents.equals(previous[index].contents)) return false
  }
  if (!RETIREMENT_MIGRATIONS.every((expected, offset) => {
    const actual = release[previous.length + offset]
    return actual?.filename === expected.filename && sha256(actual.contents) === expected.sha256
  })) return false

  const previousJournal = readMigrationJournal(previousRoot)
  const releaseJournal = readMigrationJournal(releaseRoot)
  assertJournalMatchesMigrations(previousJournal, previous, 'Previous Stoka')
  assertJournalMatchesMigrations(releaseJournal, release, 'Release Stoka')
  if (releaseJournal.entries.length !== previousJournal.entries.length + 2) {
    throw new Error('Controlled Stoka retirement journal must add exactly 0051 and 0052')
  }
  for (let index = 0; index < previousJournal.entries.length; index += 1) {
    if (JSON.stringify(previousJournal.entries[index]) !== JSON.stringify(releaseJournal.entries[index])) {
      throw new Error('Controlled Stoka retirement journal rewrote entry ' + index)
    }
  }
  const added = releaseJournal.entries.slice(previousJournal.entries.length)
  const expected = [
    { idx: 51, tag: '0051_hard_iron_lad' },
    { idx: 52, tag: '0052_slimy_sway' },
  ]
  expected.forEach((entry, index) => {
    if (added[index]?.idx !== entry.idx || added[index]?.tag !== entry.tag) {
      throw new Error('Controlled Stoka retirement journal entry must be idx ' + entry.idx + ' tag ' + entry.tag)
    }
  })
  return true
}

export function admitStokaRelease(previousRoot, releaseRoot) {
  if (isExactRetirementTransition(previousRoot, releaseRoot)) {
    return {
      mode: 'controlled-retirement',
      previousMigration: PREVIOUS_MIGRATION,
      retirementMigrations: RETIREMENT_MIGRATIONS,
      sqlite: verifyForwardCompatibleSqliteSchema(previousRoot, releaseRoot),
    }
  }
  return { mode: 'ordinary', schema: verifyForwardCompatibleSchema(previousRoot, releaseRoot) }
}

function assertRealDirectory(directory) {
  const identity = lstatSync(directory)
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error(`State directory must be a real directory: ${directory}`)
  }
}

function fsyncDirectory(directory) {
  assertRealDirectory(directory)
  const descriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(descriptor) } finally { closeSync(descriptor) }
}

function writeJsonAtomic(filename, value) {
  const directory = path.dirname(filename)
  assertRealDirectory(directory)
  if (existsSync(filename) && lstatSync(filename).isSymbolicLink()) {
    throw new Error(`Refusing symbolic-link state file: ${filename}`)
  }
  const temporary = path.join(directory, `.${path.basename(filename)}.${process.pid}.${randomUUID()}.tmp`)
  const previousUmask = process.umask(0o077)
  let descriptor
  try {
    descriptor = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    )
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, filename)
    fsyncDirectory(directory)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    rmSync(temporary, { force: true })
    process.umask(previousUmask)
  }
}

function readJsonFile(filename, label) {
  const identity = lstatSync(filename)
  if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1) {
    throw new Error(`${label} must be a private regular file with one link: ${filename}`)
  }
  if ((identity.mode & 0o077) !== 0) throw new Error(`${label} must not be accessible by group or other users`)
  return JSON.parse(readFileSync(filename, 'utf8'))
}

function parseOptions(args) {
  const options = {}
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]
    const value = args[index + 1]
    if (!key?.startsWith('--') || value === undefined) throw new Error(`Invalid option list near: ${key ?? ''}`)
    if (Object.hasOwn(options, key)) throw new Error(`Duplicate option: ${key}`)
    options[key] = value
  }
  return options
}
function required(options, key) {
  const value = options[key]
  if (!value) throw new Error(`Missing required option: ${key}`)
  return value
}

export function createPendingJournal(filename, input) {
  if (existsSync(filename)) throw new Error(`Stoka retirement already requires recovery: ${filename}`)
  const timestamp = new Date().toISOString()
  const journal = {
    schemaVersion: 1,
    releaseId: input.releaseId,
    commit: input.commit,
    previousRoot: input.previousRoot,
    candidateRoot: input.candidateRoot,
    rollbackRoot: input.rollbackRoot,
    backupRoot: input.backupRoot,
    phase: 'maintenance-active',
    trafficMayOpen: false,
    migrationStarted: false,
    databaseRestored: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  for (const key of ['releaseId', 'commit', 'previousRoot', 'candidateRoot', 'rollbackRoot', 'backupRoot']) {
    if (!journal[key]) throw new Error(`Pending journal requires ${key}`)
  }
  writeJsonAtomic(filename, journal)
  return journal
}

function readPendingJournal(filename) {
  const journal = readJsonFile(filename, 'Stoka retirement journal')
  const stringFields = ['releaseId', 'commit', 'previousRoot', 'candidateRoot', 'rollbackRoot', 'backupRoot', 'phase', 'createdAt', 'updatedAt']
  if (
    journal?.schemaVersion !== 1 ||
    stringFields.some((key) => typeof journal[key] !== 'string' || !journal[key]) ||
    !PHASES.has(journal.phase) ||
    typeof journal.trafficMayOpen !== 'boolean' ||
    typeof journal.migrationStarted !== 'boolean' ||
    typeof journal.databaseRestored !== 'boolean'
  ) throw new Error('Stoka retirement journal has an invalid schema')
  return journal
}

export function expectedMigrationLedger(root) {
  const migrationList = migrations(root)
  const journal = readMigrationJournal(root)
  assertJournalMatchesMigrations(journal, migrationList, 'Expected Stoka')
  return migrationList.map(({ filename }) => filename)
}

export function updatePendingJournal(filename, phase) {
  if (!PHASES.has(phase)) throw new Error(`Unsupported Stoka retirement phase: ${phase}`)
  const journal = readPendingJournal(filename)
  if (journal.trafficMayOpen && ['database-restored', 'rolled-back'].includes(phase)) {
    throw new Error('Traffic may have opened; database or old-release rollback is forbidden')
  }
  journal.phase = phase
  if (phase === 'migration-started') journal.migrationStarted = true
  if (phase === 'traffic-may-open') journal.trafficMayOpen = true
  if (phase === 'database-restored') journal.databaseRestored = true
  journal.updatedAt = new Date().toISOString()
  writeJsonAtomic(filename, journal)
  return journal
}

export function resolvePendingJournal(filename, archive, phase) {
  if (!['committed', 'rolled-back'].includes(phase)) throw new Error(`Invalid resolved phase: ${phase}`)
  const before = readPendingJournal(filename)
  if (phase === 'rolled-back' && before.migrationStarted && !before.databaseRestored) {
    throw new Error('Cannot resolve a migrated Stoka retirement without a verified database restore')
  }
  const journal = updatePendingJournal(filename, phase)
  if (existsSync(archive)) throw new Error(`Stoka retirement journal archive already exists: ${archive}`)
  writeJsonAtomic(archive, journal)
  unlinkSync(filename)
  fsyncDirectory(path.dirname(filename))
  return journal
}

export function assertRestorableRetirement({
  journalFile, releaseId, commit, previousRoot, candidateRoot, rollbackRoot, backupRoot,
}) {
  const journal = readPendingJournal(journalFile)
  const expected = { releaseId, commit, previousRoot, candidateRoot, rollbackRoot, backupRoot }
  for (const [key, value] of Object.entries(expected)) {
    if (journal[key] !== value) throw new Error(`Stoka retirement journal ${key} does not match the active release`)
  }
  if (!journal.migrationStarted || journal.trafficMayOpen || journal.databaseRestored) {
    throw new Error('Stoka retirement journal does not permit database restore')
  }
  const dumpPath = path.join(backupRoot, 'stoka.sql')
  const verifiedDump = verifyStokaPostgresPlainDumpFile(dumpPath)
  const manifest = readJsonFile(path.join(backupRoot, 'backup-manifest.json'), 'Stoka retirement backup manifest')
  const artifact = manifest?.artifacts?.stoka
  if (
    manifest.schemaVersion !== 2 ||
    manifest.operation !== `stoka-controlled-retirement:${releaseId}` ||
    artifact?.filename !== 'stoka.sql' ||
    artifact.sha256 !== verifiedDump.sha256 ||
    artifact.sizeBytes !== verifiedDump.sizeBytes
  ) throw new Error('Stoka retirement backup manifest does not match the verified dump')
  return { restorable: true, dumpSha256: verifiedDump.sha256, dumpSizeBytes: verifiedDump.sizeBytes }
}

function countRows(contents) {
  if (contents.length === 0) return 0
  let count = 0
  for (const byte of contents) if (byte === 10) count += 1
  if (contents.at(-1) !== 10) count += 1
  return count
}

export function createSnapshotReceipt({ output, releaseId, namesFile, rowsDirectory }) {
  const names = readFileSync(namesFile, 'utf8').split('\n').filter(Boolean)
  if (names.length === 0) throw new Error('Stoka snapshot receipt requires at least one public table')
  if (new Set(names).size !== names.length || [...names].sort().some((name, index) => name !== names[index])) {
    throw new Error('Stoka snapshot table names must be unique and sorted')
  }
  const tables = names.map((name, index) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unsupported Stoka table identifier: ${name}`)
    const filename = path.join(rowsDirectory, `${String(index).padStart(6, '0')}.rows`)
    const identity = lstatSync(filename)
    if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1) {
      throw new Error(`Stoka snapshot rows must be a regular one-link file: ${filename}`)
    }
    const contents = readFileSync(filename)
    return { name, rowCount: countRows(contents), sha256: sha256(contents), sizeBytes: contents.length }
  })
  const receipt = {
    schemaVersion: 1,
    database: 'stoka',
    releaseId,
    ordering: 'table-name-and-to-jsonb-row-text-ascending-v1',
    tables,
    createdAt: new Date().toISOString(),
  }
  writeJsonAtomic(output, receipt)
  return receipt
}

function validateSnapshotReceipt(receipt, label) {
  if (
    receipt?.schemaVersion !== 1 ||
    receipt.database !== 'stoka' ||
    receipt.ordering !== 'table-name-and-to-jsonb-row-text-ascending-v1' ||
    !Array.isArray(receipt.tables) ||
    receipt.tables.length === 0
  ) throw new Error(`${label} has an invalid schema`)
  let previousName = ''
  for (const table of receipt.tables) {
    if (
      !table || !/^[a-z_][a-z0-9_]*$/.test(table.name) || table.name <= previousName ||
      !Number.isSafeInteger(table.rowCount) || table.rowCount < 0 ||
      !Number.isSafeInteger(table.sizeBytes) || table.sizeBytes < 0 ||
      !/^[0-9a-f]{64}$/.test(table.sha256)
    ) throw new Error(`${label} has an invalid table entry`)
    previousName = table.name
  }
}

export function verifySnapshotReceipt(expectedFile, actualFile) {
  const expected = readJsonFile(expectedFile, 'Expected Stoka snapshot receipt')
  const actual = readJsonFile(actualFile, 'Actual Stoka snapshot receipt')
  validateSnapshotReceipt(expected, 'Expected Stoka snapshot receipt')
  validateSnapshotReceipt(actual, 'Actual Stoka snapshot receipt')
  const comparable = (receipt) => ({
    database: receipt.database,
    ordering: receipt.ordering,
    tables: receipt.tables,
  })
  if (JSON.stringify(comparable(expected)) !== JSON.stringify(comparable(actual))) {
    throw new Error('Restored Stoka snapshot does not match the pre-migration receipt')
  }
  return { verified: true, tableCount: expected.tables.length }
}

function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'admit' || command === 'mode') {
    if (args.length !== 2) throw new Error('Usage: stoka-retirement-release.mjs ' + command + ' <previous-root> <release-root>')
    const result = admitStokaRelease(args[0], args[1])
    console.log(command === 'mode' ? result.mode : JSON.stringify(result))
    return
  }
  if (command === 'inspect') {
    if (args.length !== 1) throw new Error('Usage: stoka-retirement-release.mjs inspect <journal>')
    console.log(JSON.stringify(readPendingJournal(args[0]), null, 2))
    return
  }
  if (command === 'expected-ledger') {
    if (args.length !== 1) throw new Error('Usage: stoka-retirement-release.mjs expected-ledger <root>')
    console.log(expectedMigrationLedger(args[0]).join('\n'))
    return
  }
  const options = parseOptions(args)
  if (command === 'pending-create') {
    console.log(JSON.stringify(createPendingJournal(required(options, '--journal'), {
      releaseId: required(options, '--release-id'),
      commit: required(options, '--commit'),
      previousRoot: required(options, '--previous-root'),
      candidateRoot: required(options, '--candidate-root'),
      rollbackRoot: required(options, '--rollback-root'),
      backupRoot: required(options, '--backup-root'),
    })))
    return
  }
  if (command === 'pending-update') {
    console.log(JSON.stringify(updatePendingJournal(required(options, '--journal'), required(options, '--phase'))))
    return
  }
  if (command === 'pending-resolve') {
    console.log(JSON.stringify(resolvePendingJournal(
      required(options, '--journal'), required(options, '--archive'), required(options, '--phase'),
    )))
    return
  }
  if (command === 'assert-restorable') {
    console.log(JSON.stringify(assertRestorableRetirement({
      journalFile: required(options, '--journal'),
      releaseId: required(options, '--release-id'),
      commit: required(options, '--commit'),
      previousRoot: required(options, '--previous-root'),
      candidateRoot: required(options, '--candidate-root'),
      rollbackRoot: required(options, '--rollback-root'),
      backupRoot: required(options, '--backup-root'),
    })))
    return
  }
  if (command === 'snapshot-receipt') {
    console.log(JSON.stringify(createSnapshotReceipt({
      output: required(options, '--output'),
      releaseId: required(options, '--release-id'),
      namesFile: required(options, '--names-file'),
      rowsDirectory: required(options, '--rows-directory'),
    })))
    return
  }
  if (command === 'snapshot-verify') {
    console.log(JSON.stringify(verifySnapshotReceipt(
      required(options, '--expected'), required(options, '--actual'),
    )))
    return
  }
  throw new Error('Usage: stoka-retirement-release.mjs <admit|mode|inspect|expected-ledger|pending-create|pending-update|pending-resolve|assert-restorable|snapshot-receipt|snapshot-verify> ...')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
