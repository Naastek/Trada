import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  admitStokaRelease, assertRestorableRetirement, createPendingJournal, createSnapshotReceipt, resolvePendingJournal,
  updatePendingJournal, verifySnapshotReceipt,
} from './stoka-retirement-release.mjs'

import { createAppDeploymentBackupManifest } from './create-deploy-backups.mjs'

const repositoryRoot = path.resolve(import.meta.dirname, '../../../..')
const sqliteSources = [
  'backend/apps/platform/server/db/schema.ts',
  'backend/apps/platform/server/db/migrate.ts',
  'backend/apps/formdesk/server/repository.ts',
  'backend/apps/seal/server/repository.ts',
]
async function copyFileIntoRoots(relative, ...roots) {
  const contents = await readFile(path.join(repositoryRoot, relative))
  for (const root of roots) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
    await writeFile(path.join(root, relative), contents)
  }
}

test('admits only the fixed 0050 to 0052 retirement transition and uses ordinary gate afterwards', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-admit-'))
  try {
    const previous = path.join(root, 'previous')
    const release = path.join(root, 'release')
    await Promise.all([
      mkdir(path.join(previous, 'backend/apps/stoka/drizzle/meta'), { recursive: true }),
      mkdir(path.join(release, 'backend/apps/stoka/drizzle/meta'), { recursive: true }),
    ])
    const allMigrations = (await import('node:fs/promises')).readdir(
      path.join(repositoryRoot, 'backend/apps/stoka/drizzle'),
    )
    const through0050 = (await allMigrations).filter((name) => /^\d+_.+\.sql$/.test(name) && name <= '0050_modern_raider.sql').sort()
    for (const filename of through0050) {
      await copyFileIntoRoots('backend/apps/stoka/drizzle/' + filename, previous, release)
    }
    for (const filename of ['0051_hard_iron_lad.sql', '0052_slimy_sway.sql']) {
      await copyFileIntoRoots('backend/apps/stoka/drizzle/' + filename, release)
    }
    await Promise.all(sqliteSources.map((relative) => copyFileIntoRoots(relative, previous, release)))
    const fullJournal = JSON.parse(await readFile(path.join(repositoryRoot, 'backend/apps/stoka/drizzle/meta/_journal.json')))
    await writeFile(
      path.join(previous, 'backend/apps/stoka/drizzle/meta/_journal.json'),
      JSON.stringify({ ...fullJournal, entries: fullJournal.entries.filter(({ idx }) => idx <= 50) }),
    )
    const releaseJournal = {
      ...fullJournal,
      entries: fullJournal.entries.filter(({ idx }) => idx <= 52),
    }
    await writeFile(path.join(release, 'backend/apps/stoka/drizzle/meta/_journal.json'), JSON.stringify(releaseJournal))

    assert.equal(admitStokaRelease(previous, release).mode, 'controlled-retirement')
    releaseJournal.entries.at(-1).tag = '0052_wrong'
    await writeFile(path.join(release, 'backend/apps/stoka/drizzle/meta/_journal.json'), JSON.stringify(releaseJournal))
    assert.throws(() => admitStokaRelease(previous, release), /journal/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  assert.equal(admitStokaRelease(repositoryRoot, repositoryRoot).mode, 'ordinary')
})

test('journal retains safety flags and archives resolved state before clearing pending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-journal-'))
  try {
    const journal = path.join(root, 'pending.json')
    const archive = path.join(root, 'release-journal.json')
    createPendingJournal(journal, {
      releaseId: 'release-1', commit: 'a'.repeat(40), previousRoot: '/previous',
      candidateRoot: '/candidate', rollbackRoot: '/rollback', backupRoot: '/backup',
    })
    updatePendingJournal(journal, 'migration-started')
    updatePendingJournal(journal, 'candidate-healthy')
    updatePendingJournal(journal, 'traffic-may-open')
    const live = JSON.parse(await readFile(journal, 'utf8'))
    assert.equal(live.migrationStarted, true)
    assert.equal(live.trafficMayOpen, true)
    resolvePendingJournal(journal, archive, 'committed')
    await assert.rejects(readFile(journal), /ENOENT/)
    assert.equal(JSON.parse(await readFile(archive, 'utf8')).phase, 'committed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('snapshot receipt covers all sorted tables and detects changed restored data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-receipt-'))
  try {
    const beforeRows = path.join(root, 'before')
    const afterRows = path.join(root, 'after')
    await Promise.all([mkdir(beforeRows), mkdir(afterRows)])
    const names = path.join(root, 'names.txt')
    await writeFile(names, 'inventories\nschema_migrations\n')
    for (const directory of [beforeRows, afterRows]) {
      await writeFile(path.join(directory, '000000.rows'), '{"id":"A"}\n')
      await writeFile(path.join(directory, '000001.rows'), '{"id":50}\n')
    }
    const before = path.join(root, 'before.json')
    const after = path.join(root, 'after.json')
    createSnapshotReceipt({ output: before, releaseId: 'r', namesFile: names, rowsDirectory: beforeRows })
    createSnapshotReceipt({ output: after, releaseId: 'r', namesFile: names, rowsDirectory: afterRows })
    assert.deepEqual(verifySnapshotReceipt(before, after), { verified: true, tableCount: 2 })
    await writeFile(path.join(afterRows, '000000.rows'), '{"id":"changed"}\n')
    createSnapshotReceipt({ output: after, releaseId: 'r', namesFile: names, rowsDirectory: afterRows })
    assert.throws(() => verifySnapshotReceipt(before, after), /does not match/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


async function withAdmissionFixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-negative-'))
  try {
    const previous = path.join(root, 'previous')
    const candidate = path.join(root, 'candidate')
    for (const destination of [previous, candidate]) {
      await mkdir(path.join(destination, 'backend/apps/stoka/drizzle/meta'), { recursive: true })
    }
    const names = (await readdir(path.join(repositoryRoot, 'backend/apps/stoka/drizzle')))
      .filter((name) => /^\d+_.+\.sql$/.test(name)).sort()
    for (const name of names) {
      await copyFileIntoRoots('backend/apps/stoka/drizzle/' + name, candidate)
      if (name <= '0050_modern_raider.sql') await copyFileIntoRoots('backend/apps/stoka/drizzle/' + name, previous)
    }
    await Promise.all(sqliteSources.map((relative) => copyFileIntoRoots(relative, previous, candidate)))
    const journal = JSON.parse(await readFile(path.join(repositoryRoot, 'backend/apps/stoka/drizzle/meta/_journal.json')))
    await writeFile(path.join(previous, 'backend/apps/stoka/drizzle/meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.filter(({ idx }) => idx <= 50) }))
    await writeFile(path.join(candidate, 'backend/apps/stoka/drizzle/meta/_journal.json'), JSON.stringify(journal))
    await run({ previous, candidate })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('controlled admission rejects altered retirement SQL, rewritten history, missing prefix and extra migration', async () => {
  for (const scenario of ['retirement-bytes', 'old-bytes', 'missing-prefix', 'extra-migration']) {
    await withAdmissionFixture(async ({ previous, candidate }) => {
      const sql = (name) => path.join(candidate, 'backend/apps/stoka/drizzle', name)
      if (scenario === 'retirement-bytes') await writeFile(sql('0051_hard_iron_lad.sql'), (await readFile(sql('0051_hard_iron_lad.sql'))) + '\n-- altered\n')
      if (scenario === 'old-bytes') await writeFile(sql('0050_modern_raider.sql'), (await readFile(sql('0050_modern_raider.sql'))) + '\n-- rewritten\n')
      if (scenario === 'missing-prefix') {
        const name = (await readdir(path.join(previous, 'backend/apps/stoka/drizzle'))).find((name) => name.startsWith('0000_'))
        await rm(path.join(previous, 'backend/apps/stoka/drizzle', name))
        await rm(sql(name))
      }
      if (scenario === 'extra-migration') await writeFile(sql('0053_unapproved.sql'), 'CREATE TABLE future_table (id text);')
      assert.throws(() => admitStokaRelease(previous, candidate), undefined, scenario)
    })
  }
})

test('controlled admission still rejects destructive SQLite schema changes', async () => {
  await withAdmissionFixture(async ({ previous, candidate }) => {
    const file = path.join(candidate, 'backend/apps/platform/server/db/schema.ts')
    await writeFile(file, (await readFile(file, 'utf8')).replace(/create table if not exists shared_accounts/i, 'create table if not exists removed_shared_accounts'))
    assert.throws(() => admitStokaRelease(previous, candidate))
  })
})

const journalInput = {
  releaseId: 'release-1', commit: 'a'.repeat(40), previousRoot: '/previous',
  candidateRoot: '/candidate', rollbackRoot: '/rollback', backupRoot: '/backup',
}

test('journal forbids old-state resolution until restore and forbids every database rollback after traffic', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-boundary-'))
  try {
    const journal = path.join(root, 'pending.json')
    const archive = path.join(root, 'resolved.json')
    createPendingJournal(journal, journalInput)
    updatePendingJournal(journal, 'migration-started')
    assert.throws(() => resolvePendingJournal(journal, archive, 'rolled-back'), /restore/i)
    updatePendingJournal(journal, 'candidate-healthy')
    updatePendingJournal(journal, 'traffic-may-open')
    assert.throws(() => updatePendingJournal(journal, 'database-restored'), /Traffic/i)
    assert.throws(() => resolvePendingJournal(journal, archive, 'rolled-back'))
    const current = JSON.parse(await readFile(journal, 'utf8'))
    assert.equal(current.trafficMayOpen, true)
    assert.equal(current.databaseRestored, false)
    assert.equal(current.phase, 'traffic-may-open')
    await assert.rejects(readFile(archive), /ENOENT/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('journal rejects malformed safety state and inspect accepts the documented positional path without mutation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-inspect-'))
  try {
    const journal = path.join(root, 'pending.json')
    createPendingJournal(journal, journalInput)
    const before = await readFile(journal, 'utf8')
    const inspect = spawnSync(process.execPath, [path.join(repositoryRoot, 'trada/tooling/scripts/ops/stoka-retirement-release.mjs'), 'inspect', journal], { encoding: 'utf8' })
    assert.equal(inspect.status, 0, inspect.stderr)
    assert.equal(JSON.parse(inspect.stdout).commit, journalInput.commit)
    assert.equal(await readFile(journal, 'utf8'), before)
    await writeFile(journal, JSON.stringify({ schemaVersion: 1, phase: 'migration-started' }))
    assert.throws(() => updatePendingJournal(journal, 'database-restored'), /journal|schema|state|invalid/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('snapshot verification rejects matching malformed receipts rather than accepting missing evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-invalid-receipt-'))
  try {
    const before = path.join(root, 'before.json')
    const after = path.join(root, 'after.json')
    for (const file of [before, after]) await writeFile(file, '{}', { mode: 0o600 })
    assert.throws(() => verifySnapshotReceipt(before, after), /invalid schema/)
  } finally { await rm(root, { recursive: true, force: true }) }
})


test('restore authorization verifies the durable traffic boundary, release binding and original dump checksum', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stoka-retirement-restore-gate-'))
  try {
    const backupRoot = path.join(root, 'backup')
    await mkdir(backupRoot)
    const dumpPath = path.join(backupRoot, 'stoka.sql')
    const tables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
    const dump = [
      '-- PostgreSQL database dump', '-- Dumped from database version 16.4', '-- Dumped by pg_dump version 16.4',
      ...tables.map((table) => `CREATE TABLE public.${table} (\n  id text NOT NULL\n);`),
      ...tables.flatMap((table) => [`COPY public.${table} (id) FROM stdin;`, table === 'users' ? 'synthetic-user' : '', '\\.'].filter(Boolean)),
      '-- ' + 'verified synthetic restore evidence '.repeat(80), '-- PostgreSQL database dump complete', '',
    ].join('\n')
    await writeFile(dumpPath, dump, { mode: 0o600 })
    createAppDeploymentBackupManifest(backupRoot, 'stoka-controlled-retirement:release-1', ['stoka'])
    const journalFile = path.join(root, 'pending.json')
    const input = { ...journalInput, backupRoot, journalFile }
    createPendingJournal(journalFile, input)
    assert.throws(() => assertRestorableRetirement(input), /permit database restore/)
    updatePendingJournal(journalFile, 'migration-started')
    assert.equal(assertRestorableRetirement(input).restorable, true)
    assert.throws(() => assertRestorableRetirement({ ...input, commit: 'b'.repeat(40) }), /does not match/)
    await writeFile(dumpPath, dump + '-- altered backup after verification\n')
    assert.throws(() => assertRestorableRetirement(input), /manifest does not match/)
    await writeFile(dumpPath, dump)
    updatePendingJournal(journalFile, 'traffic-may-open')
    assert.throws(() => assertRestorableRetirement(input), /permit database restore/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
