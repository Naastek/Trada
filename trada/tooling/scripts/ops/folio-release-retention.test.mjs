import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { recordCommittedRelease, planReleaseRetention } from './folio-release-retention.mjs'
import { prepare, prepareNext, advance, assertStart, readJournal } from './folio-read-model-cutover.mjs'

const helper = fileURLToPath(new URL('./folio-release-retention.mjs', import.meta.url))
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trada-source-retention-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const releases = path.join(root, 'releases'), journal = path.join(root, 'journal.json')
  fs.mkdirSync(releases)
  let n = 0, previous, binding
  const create = () => {
    const commit = (++n).toString(16).padStart(40, '0'), releasePath = path.join(releases, `release-${n}`)
    fs.mkdirSync(releasePath)
    fs.writeFileSync(path.join(releasePath, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
    fs.writeFileSync(path.join(releasePath, '.trada-retained-backend-roots'), previous ? previous + '\n' : '')
    fs.writeFileSync(path.join(releasePath, '.trada-backends.json'), JSON.stringify({ schemaVersion: 1, backends: { folio: { root: releasePath } } }))
    return { commit, releasePath }
  }
  const activate = ({ receipt = true } = {}) => {
    const release = create(), old = binding
    binding = { ...release, previousRelease: previous ?? release.releasePath, sqlitePath: path.join(root, 'database.sqlite'),
      sourceIdentity: 'a'.repeat(64), backupDigest: 'b'.repeat(64) }
    if (old) prepareNext(journal, binding, old.commit)
    else prepare(journal, binding)
    advance(journal, 'prepared', 'initializing'); advance(journal, 'initializing', 'validating'); advance(journal, 'validating', 'active')
    const current = path.join(root, 'current')
    if (fs.existsSync(current)) fs.unlinkSync(current)
    fs.symlinkSync(binding.releasePath, current)
    previous = binding.releasePath
    if (receipt) recordCommittedRelease(root, journal, binding.commit)
    return binding
  }
  return { root, releases, journal, activate, create, plan: () => planReleaseRetention(root, journal, binding.commit) }
}

test('six real upgrade/retirement cycles keep two sources without changing fences or backups', t => {
  const f = fixture(t)
  const original = path.join(f.root, 'primary-original'), backup = path.join(f.root, 'quiesced-manifest')
  fs.writeFileSync(original, 'original database evidence'); fs.writeFileSync(backup, 'backup evidence')
  for (let i = 0; i < 6; i++) {
    const b = f.activate()
    const before = fs.readFileSync(f.journal)
    const plan = f.plan()
    assert.equal(plan.roots.length, i < 2 ? 0 : 1)
    for (const root of plan.roots) fs.rmSync(root, { recursive: true })
    assert.equal(fs.readdirSync(f.releases).length, Math.min(i + 1, 2))
    assert.deepEqual(fs.readFileSync(f.journal), before)
    assertStart(f.journal, { ...b, mode: 'read-model' })
    assert.throws(() => assertStart(f.journal, { ...b, mode: 'legacy' }), /fenced/)
  }
  assert.equal(readJournal(f.journal).previousBindings.length, 5)
  assert.equal(fs.readFileSync(original, 'utf8'), 'original database evidence')
  assert.equal(fs.readFileSync(backup, 'utf8'), 'backup evidence')
})

test('historical active entries without commit receipts are review candidates, never automatic deletion', t => {
  const f = fixture(t), old = f.activate({ receipt: false })
  f.activate(); f.activate()
  assert.deepEqual(f.plan().roots, [])
  assert.deepEqual(f.plan().review, [{ root: old.releasePath, reason: 'no-committed-receipt' }])
})

test('failed candidate and its recorded predecessor remain protected; missing dependency inventory rejects the plan', t => {
  const f = fixture(t), first = f.activate(), failed = f.activate()
  f.activate(); f.activate()
  const j = readJournal(f.journal)
  j.previousBindings.find(b => b.releasePath === failed.releasePath).phase = 'recovery-required'
  fs.writeFileSync(f.journal, JSON.stringify(j))
  assert.deepEqual(f.plan().roots, [])
  assert.ok(f.plan().protected.some(x => x.root === first.releasePath && x.reason === 'unclosed-failure'))
  fs.unlinkSync(path.join(failed.releasePath, '.trada-retained-backend-roots'))
  assert.throws(f.plan, /dependency inventory missing/)
})

test('live backend references prevent retirement of an otherwise obsolete successful root', t => {
  const f = fixture(t), old = f.activate()
  f.activate(); const current = f.activate()
  assert.deepEqual(f.plan().roots, [old.releasePath])
  fs.writeFileSync(path.join(current.releasePath, '.trada-backends.json'), JSON.stringify({ schemaVersion: 1, backends: { folio: { root: old.releasePath } } }))
  assert.deepEqual(f.plan().roots, [])
})

test('current mismatch, pending recovery, symlinks and malformed receipts fail before listing any deletions', t => {
  const f = fixture(t), first = f.activate()
  f.activate(); const current = f.activate()
  assert.throws(() => planReleaseRetention(f.root, f.journal, first.commit), /committed current/)
  const pending = path.join(f.root, 'app-pending')
  fs.writeFileSync(pending, 'pending')
  assert.throws(f.plan, /pending recovery/); fs.unlinkSync(pending)
  const receipt = path.join(first.releasePath, '.trada-committed.json'), original = fs.readFileSync(receipt)
  fs.writeFileSync(receipt, '{}'); assert.throws(f.plan, /invalid committed receipt/)
  fs.unlinkSync(receipt); fs.symlinkSync(path.join(current.releasePath, '.trada-committed.json'), receipt)
  assert.throws(f.plan, /unsafe metadata/)
  fs.unlinkSync(receipt); fs.writeFileSync(receipt, original)
  fs.symlinkSync(first.releasePath, path.join(f.releases, 'alias'))
  assert.throws(f.plan, /unsafe directory/)
})

test('record refuses pre-commit active state and never overwrites an existing different receipt', t => {
  const f = fixture(t), first = f.activate(), next = f.create()
  prepareNext(f.journal, { ...first, ...next, previousRelease: first.releasePath }, first.commit)
  advance(f.journal, 'prepared', 'initializing'); advance(f.journal, 'initializing', 'validating'); advance(f.journal, 'validating', 'active')
  assert.throws(() => recordCommittedRelease(f.root, f.journal, next.commit), /committed current/)
  fs.unlinkSync(path.join(f.root, 'current')); fs.symlinkSync(next.releasePath, path.join(f.root, 'current'))
  const receipt = recordCommittedRelease(f.root, f.journal, next.commit)
  assert.deepEqual(recordCommittedRelease(f.root, f.journal, next.commit), receipt)
  fs.writeFileSync(path.join(next.releasePath, '.trada-committed.json'), '{}')
  assert.throws(() => recordCommittedRelease(f.root, f.journal, next.commit), /receipt changed/)
})

test('read-only CLI emits a reviewable plan and never removes source directories', t => {
  const f = fixture(t), old = f.activate()
  f.activate(); const current = f.activate()
  const result = spawnSync(process.execPath, [helper, 'plan', f.root, f.journal, current.commit], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).roots, [old.releasePath])
  assert.equal(fs.readdirSync(f.releases).length, 3)
})

test('App/frontend overlay protects its sources and rollback without blocking unrelated retirement', t => {
  const f = fixture(t), retired = f.activate(), frontend = f.activate(), backend = f.activate()
  f.activate(); const current = f.activate()
  const overlay = { schemaVersion: 2, runtimeCommit: current.commit, runtimeRelease: path.basename(current.releasePath),
    inventory: { schemaVersion: 1, commit: backend.commit, files: { 'package.json': '100644:' + 'a'.repeat(40) }, nginxHash: 'sha256:' + 'b'.repeat(64) },
    frontends: { formdesk: { commit: frontend.commit } }, backends: { formdesk: { root: backend.releasePath } },
    backendRollbacks: { formdesk: { root: frontend.releasePath } } }
  const file = path.join(f.root, 'frontend-source.json')
  fs.writeFileSync(file, JSON.stringify(overlay))
  assert.deepEqual(f.plan().roots, [retired.releasePath])
  overlay.backends.formdesk.root = f.root
  fs.writeFileSync(file, JSON.stringify(overlay))
  assert.throws(f.plan, /outside releases/)
  overlay.backends.formdesk.root = backend.releasePath
  overlay.runtimeCommit = retired.commit
  fs.writeFileSync(file, JSON.stringify(overlay))
  assert.throws(f.plan, /anchor differs/)
})

test('frontend-only overlay whose transient release directory was cleaned up still plans cleanly', t => {
  const f = fixture(t), retired = f.activate()
  f.activate(); const current = f.activate()
  const frontendOnlyCommit = 'e'.repeat(40)
  const overlay = {
    schemaVersion: 2,
    runtimeCommit: current.commit,
    runtimeRelease: path.basename(current.releasePath),
    inventory: { schemaVersion: 1, commit: frontendOnlyCommit, files: { 'package.json': '100644:' + 'a'.repeat(40) }, nginxHash: 'sha256:' + 'b'.repeat(64) },
    frontends: { formdesk: { commit: frontendOnlyCommit } },
    backends: {},
    backendRollbacks: {},
  }
  fs.writeFileSync(path.join(f.root, 'frontend-source.json'), JSON.stringify(overlay))
  assert.deepEqual(f.plan().roots, [retired.releasePath])
})

test('historical active journal mode anchors to current after Core PG full releases even when legacy journal releases were retired', t => {
  const f = fixture(t)
  const legacyPrev = f.activate()
  const legacyCurrent = f.activate()
  const newPrev = f.create()
  fs.writeFileSync(path.join(newPrev.releasePath, '.trada-retained-backend-roots'), '')
  const newCurrent = f.create()
  fs.writeFileSync(path.join(newCurrent.releasePath, '.trada-retained-backend-roots'), `${newPrev.releasePath}\n`)
  fs.unlinkSync(path.join(f.root, 'current'))
  fs.symlinkSync(newCurrent.releasePath, path.join(f.root, 'current'))
  // Simulate cleanup_success_artifacts having already retired the old journal's releases.
  fs.rmSync(legacyPrev.releasePath, { recursive: true })
  fs.rmSync(legacyCurrent.releasePath, { recursive: true })

  // Strict mode still rejects drift.
  assert.throws(() => planReleaseRetention(f.root, f.journal, newCurrent.commit), /committed current/)
  // Historical active journal mode succeeds via both API and CLI.
  const result = spawnSync(process.execPath, [helper, 'plan', f.root, f.journal, newCurrent.commit, '--allow-historical-journal'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(result.stdout)
  assert.equal(plan.current, newCurrent.releasePath)
  assert.equal(plan.commit, newCurrent.commit)
  const protectedSet = new Set(plan.protected.map(row => row.root))
  assert.ok(protectedSet.has(newCurrent.releasePath))
  assert.ok(protectedSet.has(newPrev.releasePath))
  // Still rejects wrong commit or non-active journal phase.
  assert.throws(() => planReleaseRetention(f.root, f.journal, legacyCurrent.commit, { allowHistoricalJournal: true }), /current source identity differs/)
  const j = readJournal(f.journal)
  j.phase = 'recovery-required'
  j.history.push({ phase: 'recovery-required', at: new Date().toISOString() })
  fs.writeFileSync(f.journal, JSON.stringify(j))
  assert.throws(() => planReleaseRetention(f.root, f.journal, newCurrent.commit, { allowHistoricalJournal: true }), /journal is not active/)
})
