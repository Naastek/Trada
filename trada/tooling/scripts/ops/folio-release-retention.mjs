#!/usr/bin/env node
// Source artifacts only. Database backups, fences and recovery evidence have
// separate owners. The controller calls this while holding its deployment lock.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJournal, releaseIdentity } from './folio-read-model-cutover.mjs'
import { validateInventory } from './frontend-release-plan.mjs'
import { retainedToolingRoots } from './tooling-release-state.mjs'

const receiptName = '.trada-committed.json'
const present = file => { try { fs.lstatSync(file); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
const check = (value, message) => { if (!value) throw new Error(`Release retention: ${message}`) }
function directory(root) {
  check(path.isAbsolute(root) && fs.lstatSync(root).isDirectory() && fs.realpathSync(root) === root, 'unsafe directory')
}
function json(file) {
  const stat = fs.lstatSync(file)
  check(stat.isFile() && stat.nlink === 1 && fs.realpathSync(file) === file, 'unsafe metadata')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
function context(deployRoot, journalFile, commit, { allowHistoricalJournal = false } = {}) {
  directory(deployRoot)
  const releases = path.join(deployRoot, 'releases')
  directory(releases)
  for (const name of ['app-pending', 'frontend-pending', 'stoka-retirement-pending.json', 'folio-v2-pending.json']) {
    check(!present(path.join(deployRoot, name)), 'pending recovery must be reconciled')
  }
  const current = fs.realpathSync(path.join(deployRoot, 'current'))
  check(path.dirname(current) === releases && /^[A-Za-z0-9._-]+$/.test(path.basename(current)), 'current is outside releases')
  directory(current)
  const journal = readJournal(journalFile)
  check(journal.phase === 'active', 'journal is not active')
  if (!allowHistoricalJournal) {
    check(journal.releasePath === current && journal.commit === commit,
      'journal does not match committed current')
  }
  check(releaseIdentity(current).commit === commit, 'current source identity differs')
  return { releases, current, journal }
}

export function recordCommittedRelease(deployRoot, journalFile, commit) {
  const { current, journal } = context(deployRoot, journalFile, commit)
  const receipt = { schemaVersion: 1, root: current, commit, previousRelease: journal.previousRelease }
  const file = path.join(current, receiptName)
  if (present(file)) {
    check(JSON.stringify(json(file)) === JSON.stringify(receipt), 'committed receipt changed')
    return receipt
  }
  // A receipt is written only AFTER the controller commits current and verifies
  // all runtime identities. An old active journal entry alone is not a receipt.
  const fd = fs.openSync(file, 'wx', 0o600)
  try { fs.writeFileSync(fd, JSON.stringify(receipt) + '\n'); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  const parent = fs.openSync(current, 'r')
  try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
  return receipt
}

export function planReleaseRetention(deployRoot, journalFile, commit, { allowHistoricalJournal = false } = {}) {
  const { current, releases, journal } = context(deployRoot, journalFile, commit, { allowHistoricalJournal })
  const protectedRoots = new Map()
  const retain = (root, reason) => {
    check(typeof root === 'string' && path.isAbsolute(root) && path.normalize(root) === root, 'invalid retained root')
    if (path.dirname(root) === releases) {
      directory(root)
      protectedRoots.set(root, reason)
    }
  }
  retain(current, 'current')
  if (!allowHistoricalJournal || present(journal.previousRelease)) {
    retain(journal.previousRelease, 'previous')
  }
  const retainDependencies = (root, reason, seen = new Set()) => {
    if (seen.has(root)) return
    seen.add(root)
    retain(root, reason)
    const file = path.join(root, '.trada-retained-backend-roots')
    check(present(file), 'recovery dependency inventory missing')
    check(fs.lstatSync(file).isFile() && fs.realpathSync(file) === file, 'unsafe dependency inventory')
    for (const dependency of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      retain(dependency, reason)
      // A failed recovery can refer to another failed candidate. Only recurse
      // into failed roots; ordinary predecessors do not pin their entire history.
      if (failedRoots.has(dependency)) retainDependencies(dependency, reason, seen)
    }
  }
  const failedRoots = new Set()
  check(journal.previousBindings === undefined || Array.isArray(journal.previousBindings), 'invalid history')
  for (const binding of journal.previousBindings ?? []) {
    check(binding && /^[a-f0-9]{40}$/.test(binding.commit) && typeof binding.releasePath === 'string', 'invalid history binding')
    if (binding.phase !== undefined) {
      check(binding.phase === 'recovery-required', 'unknown historical phase')
      failedRoots.add(binding.releasePath)
    }
  }
  for (const root of failedRoots) retainDependencies(root, 'unclosed-failure')
  const retainedFile = path.join(current, '.trada-retained-backend-roots')
  check(present(retainedFile), 'current dependency inventory missing')
  check(fs.lstatSync(retainedFile).isFile() && fs.realpathSync(retainedFile) === retainedFile, 'unsafe dependency inventory')
  for (const root of fs.readFileSync(retainedFile, 'utf8').split('\n').filter(Boolean)) retain(root, 'backend-predecessor')
  const baseline = json(path.join(current, '.trada-backends.json'))
  check(baseline.schemaVersion === 1 && baseline.backends && Object.keys(baseline.backends).length > 0, 'backend inventory missing')
  for (const backend of Object.values(baseline.backends)) retain(backend.root, 'backend')
  const overlayFile = path.join(deployRoot, 'frontend-source.json')
  if (present(overlayFile)) {
    const overlay = json(overlayFile)
    check([1, 2].includes(overlay.schemaVersion) && overlay.runtimeCommit === commit
      && overlay.runtimeRelease === path.basename(current), 'overlay runtime anchor differs')
    validateInventory(overlay.inventory)
    check(overlay.frontends && typeof overlay.frontends === 'object' && !Array.isArray(overlay.frontends), 'invalid frontend overlay')
    for (const entries of [overlay.backends ?? {}, overlay.backendRollbacks ?? {}]) {
      check(entries && typeof entries === 'object' && !Array.isArray(entries), 'invalid backend overlay')
      for (const entry of Object.values(entries)) {
        check(entry && typeof entry.root === 'string' && path.dirname(entry.root) === releases, 'overlay root outside releases')
        retain(entry.root, 'overlay-backend-or-rollback')
      }
    }
    // 前端只记录提交号；纯前端热发提交后会清理临时 release 目录，若仍存在同提交目录则保守保留。
    for (const entry of Object.values(overlay.frontends)) {
      check(entry && /^[a-f0-9]{40}$/.test(entry.commit), 'invalid frontend overlay commit')
      for (const name of fs.readdirSync(releases)) {
        const root = path.join(releases, name)
        if (releaseIdentity(root).commit === entry.commit) {
          retain(root, 'overlay-frontend')
        }
      }
    }
  }
  for (const root of retainedToolingRoots(path.join(deployRoot, 'tooling-source.json'), current)) retain(root, 'tooling')

  const roots = [], review = []
  for (const name of fs.readdirSync(releases).sort()) {
    check(/^[A-Za-z0-9._-]+$/.test(name), 'unsafe release name')
    const root = path.join(releases, name)
    directory(root)
    if (protectedRoots.has(root)) continue
    const file = path.join(root, receiptName)
    if (!present(file)) { review.push({ root, reason: 'no-committed-receipt' }); continue }
    const receipt = json(file)
    json(path.join(root, '.trada-release.json'))
    check(receipt.schemaVersion === 1 && receipt.root === root && /^[a-f0-9]{40}$/.test(receipt.commit)
      && releaseIdentity(root).commit === receipt.commit, 'invalid committed receipt')
    roots.push(root)
  }
  return { schemaVersion: 1, commit, current, roots,
    protected: [...protectedRoots].map(([root, reason]) => ({ root, reason })), review }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, deployRoot, journalFile, commit, ...extra] = process.argv.slice(2)
    const allowHistoricalJournal = command === 'plan' && extra.length === 1 && extra[0] === '--allow-historical-journal'
    check((!extra.length || allowHistoricalJournal) && ['record', 'plan'].includes(command) && /^[a-f0-9]{40}$/.test(commit), 'invalid command')
    const result = command === 'record'
      ? recordCommittedRelease(deployRoot, journalFile, commit)
      : planReleaseRetention(deployRoot, journalFile, commit, { allowHistoricalJournal })
    console.log(JSON.stringify(result))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
